// Local Admin Settings review. No project client, hosted URL, email, real credentials or network fallback.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { alertFixture, uid } from '../alert-fixture.mjs';
import { sqlFile } from '../release-fixture.mjs';
const review = process.argv.includes('--review');
const exe = process.env.LEGALHUB_TEST_CHROME || (process.platform === 'win32' &&
  [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean)
    .flatMap((d) => ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'].map((p) => path.join(d, p)))
    .find((p) => fs.existsSync(p)));
if (!exe) throw Error('Set LEGALHUB_TEST_CHROME to an installed Chromium, Chrome or Edge executable.');
const root = fileURLToPath(new URL('../../../public/', import.meta.url));
const origin = 'https://fixture.invalid', url = origin + '/public/pages/admin-settings.html';
const f = await alertFixture();
const browser = await chromium.launch({ executablePath: exe, headless: !review, args: [
  '--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND',
  '--disable-dev-shm-usage', ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
] });
const errors = [], foreign = [];
const localRPCs = new Map([
  ['get_academic_calendar', []], ['lh_admin_capabilities', []],
  ['lh_my_upload_email', ['p_actor']], ['lh_set_my_upload_email', ['p_actor','p_enabled','p_expected_revision']],
]);
let serial = Promise.resolve();
function isolated(fn) { const job = serial.then(fn); serial = job.catch(() => {}); return job; }
async function session(n, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
  const s = { who: n, loseReply: false, hold: null, entered: null, reads: 0 };
  await ctx.exposeBinding('fixtureUser', () => s.who ? { id: uid(s.who), email_confirmed_at:'2026-01-01T00:00:00Z' } : null);
  await ctx.exposeBinding('fixtureRpc', async (_, name, args = {}) => {
    if (!localRPCs.has(name)) throw Error('Not a personal settings operation');
    const who = s.who, keys = localRPCs.get(name);
    const result = await isolated(async () => {
      await f.as(who, who ? 'authenticated' : 'anon');
      if (name === 'lh_my_upload_email') ++s.reads;
      try { return { data: await f.scalar(`select public.${name}(${keys.map((_, i) => '$' + (i+1)).join(',')})`, keys.map((k) => args[k])), error: null }; }
      catch (e) { return { data: null, error: { code: e.code } }; }
    });
    if (name === 'lh_set_my_upload_email' && !result.error) {
      if (s.hold) { s.entered(); await s.hold; return { ...result, lateFixtureReply: true }; }
      if (s.loseReply) { s.loseReply = false; return { error: { code: 'fixture-lost-reply' } }; }
    }
    return result;
  });
  await ctx.addInitScript(({ review, n }) => {
    const events=new Set();
    if(location.origin==='https://fixture.invalid') localStorage.setItem('legalhub_login_time',String(Date.now()));
    window.supabaseClient = {
      auth: { getUser: async () => ({ data: { user: await window.fixtureUser() } }),
        getSession: async()=>{const user=await window.fixtureUser(); return {data:{session:user ? {user} : null}};},
        onAuthStateChange(cb) { events.add(cb); } },
      rpc: async (name, args) => {
        const result = await window.fixtureRpc(name, args);
        if (result.lateFixtureReply) setTimeout(() => { window.fixtureSettled = true; }, 0);
        return result;
      },
    };
    window.fixtureSessionEvent = (event, user) => { for (const cb of events) cb(event,user ? {user} : null); };
    if (review) document.addEventListener('DOMContentLoaded', () => {
      document.title = 'Local review · Admin ' + n;
      const notice = document.createElement('p');
      notice.textContent = `Local review · Admin ${n}. Only the email switch is active. No real mail is sent.`;
      notice.style.cssText = 'padding:.6rem 1rem;background:#18232f;color:white;text-align:center';
      document.body.prepend(notice);
      const lock=()=>document.querySelectorAll('.console-tools,.history-shortcut').forEach(el=>{ el.inert=true; });
      lock(); new MutationObserver(lock).observe(document.body,{childList:true,subtree:true}); // This separate practice window only reviews the personal switch.
    });
  }, { review, n });
  await ctx.route('**/*', async (route) => {
    const req = route.request(), u = new URL(req.url());
    const js = (body) => route.fulfill({ contentType: 'application/javascript', body });
    if (req.method() === 'GET') {
      if (u.href === 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2') return js('');
      if (u.origin === origin && u.pathname.startsWith('/public/')) {
        const rel = u.pathname.slice('/public/'.length);
        if (rel === 'scripts/auth/supabase-client.js') return js('');
        if (rel === 'index.html') return route.fulfill({contentType:'text/html',body:'<title>LegalHub</title><h1>Home</h1>'});
        if (rel === 'scripts/auth/auth-guard.js') return js("document.addEventListener('DOMContentLoaded',()=>document.body.style.visibility='visible')");
        if (/^(?:pages\/admin-settings\.html|styles\/(?:admin-settings|feedback)\.css|scripts\/(?:flash-receipt|auth\/(?:role-view|private-page|session-policy))\.m?js|scripts\/academic\/[\w-]+\.m?js|assets\/images\/[\w-]+\.svg)$/.test(rel)) {
          const mime = { html: 'text/html', css: 'text/css', svg: 'image/svg+xml' }[rel.split('.').pop()] || 'application/javascript';
          return route.fulfill({ contentType: mime, body: fs.readFileSync(path.join(root, rel)) });
        }
      }
    }
    foreign.push(u.origin + u.pathname);
    return route.abort();
  });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  if (!review) await p.clock.install(); // Advance receipt time without delaying the manual review.
  await p.goto(url);
  const sw = p.getByRole('switch', { name: 'Email me about new uploads' });
  const check = (on) => p.getByRole('switch', { name: 'Email me about new uploads', checked: on, disabled: false }).waitFor();
  return Object.assign(s, { p, sw, check });
}
try {
  await f.db.exec(await sqlFile('013-personal-upload-email.sql'));
  const a = await session(1, 1100), b = await session(2, 390);
  if (review) {
    // Both windows can reload independently. Only a natural end to the demo, not a real account change.
    await b.p.bringToFront(); await b.check(true);
    console.log('LOCAL REVIEW READY: Admin 1 and Admin 2 in separate windows. Try the switch, reload, then compare. Close the browser to discard the fixture.');
    await new Promise((resolve) => { browser.once('disconnected', resolve); process.once('SIGINT', resolve); });
  } else {
    await b.check(true);
    const tip = 'Switch on to receive and off to stop receiving email notifications on new uploads.';
    const hint = b.p.getByText(tip, { exact: true });
    assert.equal(await hint.count(), 1);
    assert(await hint.isVisible());
    assert(await b.sw.evaluate((el, text) => (el.getAttribute('aria-describedby') || '').split(/\s+/)
      .some(id => document.getElementById(id)?.textContent.trim() === text), tip));
    const status = b.p.locator('#upload-email-status');
    assert((await b.sw.boundingBox()).height >= 44);
    await b.sw.focus(); await b.sw.press('Space'); await b.check(false);
    assert.equal(await b.sw.evaluate((e) => e === document.activeElement), true);
    assert.match(await status.innerText(), /^Saved\./);
    await b.p.clock.fastForward(7000);
    assert.equal(await status.textContent(), '', 'only the saved receipt should expire');
    assert.equal(await b.p.locator('#upload-email-state').innerText(), 'Off');
    assert(await hint.isVisible());
    assert.equal(await b.sw.evaluate((e) => e === document.activeElement), true);
    await b.p.reload(); await b.check(false);
    assert(await b.p.locator('#panel-roles').isHidden(), 'ordinary admin has the switch without role-management rights');
    assert(await b.p.locator('#my-upload-email').evaluate((e) => e.scrollWidth <= e.clientWidth));
    await a.check(true);
    await a.sw.click(); await a.check(false);
    await a.p.clock.fastForward(4500);
    await a.sw.click(); await a.check(true);
    await a.p.clock.fastForward(3000); // Past the first save's deadline, not the second's.
    assert.match(await a.p.locator('#upload-email-status').innerText(), /Saved.*get alerts/);
    await a.p.clock.fastForward(4000);
    assert.equal(await a.p.locator('#upload-email-status').textContent(), '');
    await a.check(true);
    console.log('PASS saved feedback expires without changing the value, focus or tip; a second save gets its own seven seconds.');
    console.log('PASS 390px keyboard switch and reload, independent 1100px admin; a role manager is not required.');

    await isolated(async () => { await f.as(2); await f.scalar('select public.lh_set_my_upload_email($1,true,1)', [uid(2)]); });
    const retry = b.p.getByRole('button', { name: 'Reload setting' });
    await b.sw.click(); await retry.waitFor();
    assert.match(await b.p.locator('#upload-email-status').innerText(), /changed elsewhere/);assert.equal(await status.locator('[data-lh-tone=warning]').evaluate(e=>getComputedStyle(e).color),'rgb(121, 87, 21)');
    await retry.click(); await b.check(true);
    b.loseReply = true;
    await b.sw.click(); await retry.waitFor();
    await b.p.clock.fastForward(14000);
    assert.match(await status.innerText(), /Save not confirmed/);assert.equal(await status.locator('[data-lh-tone=error]').evaluate(e=>getComputedStyle(e).color),'rgb(150, 63, 80)');
    assert(await retry.isVisible());
    assert.equal(await b.sw.count(), 0);
    await retry.click(); await b.check(false);
    console.log('PASS stale and ambiguous saves show Reload, not success; reread returns the persisted setting.');

    await b.sw.click(); await b.check(true);
    let release;
    b.hold = new Promise((r) => { release = r; });
    const entered = new Promise((r) => { b.entered = r; });
    await b.sw.click(); await entered;
    await b.p.clock.fastForward(7000); // A delayed write is not a receipt.
    assert.equal(await status.innerText(), 'Saving your setting…');assert.equal(await status.locator('[data-lh-tone]').count(),0);
    b.who = 0; await b.p.evaluate(() => window.fixtureSessionEvent('SIGNED_OUT', null));
    release();
    await b.p.waitForURL('**/public/index.html'); assert.equal(await b.sw.count(),0);
    // The old write completed for its original actor, not the independent admin on the other page.
    await a.p.reload(); await a.check(true);
    const member = await session(3, 320);
    await member.p.waitForURL('**/public/index.html');
    assert.equal(await member.sw.count(), 0); assert.equal(member.reads, 0);
    assert.deepEqual(errors, []); assert.deepEqual(foreign, []);
    console.log('PASS sign-out during a late save goes Home; other admin unaffected. Direct member visit goes Home with no switch or settings read.');
  }
} finally {
  await browser.close(); await f.db.close();
}
