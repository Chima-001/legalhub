// Real Settings → Activity pages and disposable PostgreSQL. No live SDK session, network fallback or writes from the browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { alertFixture, uid } from '../alert-fixture.mjs';
import { sqlFile } from '../release-fixture.mjs';
import { checkAdminFooter } from './admin-footer.mjs';
const review = process.argv.includes('--review'),
  output = process.env.LEGALHUB_ACTIVITY_IMAGES;
const exe =
  process.env.LEGALHUB_TEST_CHROME ||
  (process.platform === 'win32' &&
    [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
      .filter(Boolean)
      .flatMap((d) =>
        ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'].map((n) =>
          path.join(d, n),
        ),
      )
      .find((n) => fs.existsSync(n)));
if (!exe) throw Error('Set LEGALHUB_TEST_CHROME to an installed Chromium, Chrome or Edge executable.');
const root = fileURLToPath(new URL('../../../public/', import.meta.url)),
  site = 'https://fixture.invalid/public/';
const f = await alertFixture();
const allowed = new Map([
  ['lh_admin_activity', ['p_category', 'p_before_at', 'p_before_id', 'p_limit']],
  ['get_academic_calendar', []],
  ['lh_admin_capabilities', []],
  ['lh_my_upload_email', ['p_actor']],
  ['lh_curricula', ['p_actor']],
]);
const failures = [],
  foreign = [];
let serial = Promise.resolve(),
  browser;
function isolated(fn) {
  const job = serial.then(fn);
  serial = job.catch(() => {});
  return job;
}
async function seed(onActivated) {
  await f.db.exec(await sqlFile('013-personal-upload-email.sql'));
  for (const [n, name, email] of [
    [1, 'Amina Bello', 'a.bello@example.test'],
    [2, 'Tunde Okafor', 't.okafor@example.test'],
  ]) {
    await f.query('update auth.users set email=$1 where id=$2', [email, uid(n)]);
    await f.query('update public.users set username=$1 where id=$2', [name, uid(n)]);
  }
  await f.as(1);
  const beforeId = await f.scalar(
    "select public.lh_write_curriculum($1,'add',null,0,'Preparatory programme','','i add Preparatory programme')",
    [uid(1)],
  );
  await f.as(0);
  await f.db.exec(await sqlFile('014-admin-activity.sql'));
  if (onActivated) await onActivated(); // Genuine empty feed with an earlier internal record still in place.
  await f.as(1);
  await f.scalar(
    "select public.lh_write_curriculum($1,'edit',$2,1,'Foundation programme','','i edit Preparatory programme')",
    [uid(1), beforeId],
  );
  await f.as(0);
  for (let i = 1; i <= 40; i++)
    await f.add(i, i === 22 ? 'Civil Procedure · Revision notes' : `Legal Method · Seminar ${i}`);
  await f.as(2);
  await f.query("update public.materials set status='approved' where status='pending' and id<>$1", [
    uid(122),
  ]);
  await f.as(1);
  const cur = await f.scalar(
    "select public.lh_write_curriculum($1,'add',null,0,'Faculty core','','i add Faculty core')",
    [uid(1)],
  );
  await f.scalar(
    "select public.save_academic_calendar(2026,1,'2026-11-01','2027-02-01','2027-02-15',0,'i publish 2026/2027 first semester')",
  );
  await f.as(2);
  await f.scalar(
    "select public.lh_write_course($1,'add',null,0,'300L','first',$2,1,'Law of Evidence','','i add Law of Evidence')",
    [uid(2), cur],
  );
  await f.as(1);
  await f.scalar(
    "select public.save_academic_calendar(2026,1,'2026-11-01','2027-02-01','2027-02-17',1,'i update 2026/2027 first semester')",
  );
  await f.as(2);
  await f.query("update public.materials set status='approved' where id=$1", [uid(122)]);
  // Give only these synthetic records a fixed time for predictable WAT/cursor and visual checks.
  await f.as(0);
  await f.db
    .exec(`with seq as (select id,row_number() over(order by at desc,id desc)-1 as n from legalhub_console.changes where details_recorded)
    update legalhub_console.changes c set at=timestamptz '2026-11-12T23:04:00.123456Z'-(case seq.n when 20 then 19 when 40 then 39 else seq.n end)*interval '17 minutes' from seq where seq.id=c.id`);
}
async function session(
  who,
  width,
  entry = 'admin-settings',
  hold = null,
  age = 0,
  suffix = '.html',
  options = {},
) {
  const ctx = await browser.newContext({
    viewport: { width, height: 880 },
    hasTouch: !!options.touch,
    serviceWorkers: 'block',
  });
  if (options.legacy)
    await ctx.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
  const s = {
    who,
    hold,
    override: null,
    reads: [],
    decisions: [],
    queries: [],
    requests: [],
    visits: [],
    caps: [],
  };
  await ctx.exposeBinding('fixtureIdentity', () =>
    s.who ? { id: uid(s.who), email_confirmed_at: '2026-01-01T00:00:00Z' } : null,
  );
  await ctx.exposeBinding('fixtureRead', async (_, name, args = {}) => {
    const keys = allowed.get(name);
    if (!keys) throw Error('Not a read-only review operation');
    const n = s.who;
    s.queries.push(name);
    if (name === 'lh_admin_activity') s.reads.push({ ...args });
    const result = await isolated(async () => {
      await f.as(n, n ? 'authenticated' : 'anon');
      try {
        return {
          data: await f.scalar(
            `select public.${name}(${keys.map((_, i) => '$' + (i + 1)).join(',')})`,
            keys.map((k) => args[k] ?? null),
          ),
          error: null,
        };
      } catch (e) {
        return { data: null, error: { code: e.code } };
      }
    });
    if (name === 'lh_admin_capabilities') s.caps.push(result.data?.admin);
    if (s.hold?.name === name && name !== 'lh_admin_activity') {
      const hold = s.hold;
      s.hold = null;
      hold.enter();
      await hold.release;
    }
    if (name === 'lh_admin_activity') {
      s.decisions.push({ code: result.error?.code || null, rows: result.data?.rows?.length || 0 });
      if (s.hold) {
        const gate = s.hold;
        s.hold = null;
        gate.enter();
        await gate.release;
        return { ...result, lateFixture: gate.tag };
      }
      if (s.override) {
        const value = s.override;
        s.override = null;
        return value;
      }
    }
    return result;
  });
  await ctx.addInitScript(
    ({ review, age }) => {
      const events = new Set();
      // One real Promise can still be in flight while the test clock jumps a whole minute.
      // Observe (not bypass) both the private role check and the feed read before the next jump.
      let pendingRPCs = 0;
      const receive = async (operation) => {
        ++pendingRPCs;
        try { return await operation(); } finally { --pendingRPCs; }
      };
      window.fixtureTransportIdle = () => pendingRPCs === 0;
      if (location.origin === 'https://fixture.invalid' && !localStorage.getItem('legalhub_login_time'))
        localStorage.setItem('legalhub_login_time', String(Date.now() - age));
      window.supabaseClient = {
        auth: {
          getUser: async () => ({ data: { user: await receive(() => window.fixtureIdentity()) } }),
          getSession: async () => {
            const user = await receive(() => window.fixtureIdentity());
            const mark = window.fixtureSessionMark;
            if (mark) {
              delete window.fixtureSessionMark;
              setTimeout(() => {
                window.fixtureSessionDone = mark;
              }, 0);
            }
            return { data: { session: user ? { user } : null } };
          },
          signOut: async () => ({ error: null }),
          onAuthStateChange: (cb) => {
            events.add(cb);
          },
        },
        rpc: (name, args) => {
          const p = receive(() => window.fixtureRead(name, args)).then((result) => {
            if (result.lateFixture)
              setTimeout(() => (window.fixtureLateReplies ??= []).push(result.lateFixture), 0);
            return result;
          });
          // Deliberately deliver even a late result: the script must independently guard its account/epoch.
          p.abortSignal = () => p;
          return p;
        },
      };
      window.fixtureAuthEvent = (event, id) => {
        if(event==='SIGNED_IN' && id)window.LHSession?.begin(id);else if(event==='SIGNED_OUT')window.LHSession?.end();
        for (const cb of events) cb(event, id ? { user: { id } } : null);
      };
      if (review)
        document.addEventListener('DOMContentLoaded', () => {
          const mark = document.createElement('p');
          mark.textContent = 'Local review · Fictional accounts and records. No live connection.';
          mark.style.cssText =
            'background:#1e333a;color:white;text-align:center;padding:.35rem;font:14px system-ui';
          document.body.prepend(mark);
          const lock = () =>
            document.querySelectorAll('#my-upload-email,.console-tools details').forEach((el) => {
              el.inert = true;
            });
          lock();
          new MutationObserver(lock).observe(document.body, { childList: true, subtree: true });
        });
    },
    { review, age },
  );
  await ctx.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    const js = (body) => route.fulfill({ contentType: 'application/javascript', body });
    if (req.method() === 'GET') {
      if (options.outside && u.origin === 'https://earlier.invalid' && u.pathname === '/notes')
        return route.fulfill({
          contentType: 'text/html',
          body: '<title>Reading notes</title><h1>Reading notes</h1><p id=part-4>Chapter four</p>',
        });
      if (u.href === 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2') return js('');
      if (u.origin === 'https://fixture.invalid' && u.pathname.startsWith('/public/')) {
        const rel = u.pathname
          .slice('/public/'.length)
          .replace(/^(pages\/admin-(?:activity|settings))\/?$/, '$1.html');
        s.requests.push(rel);
        if (req.isNavigationRequest()) s.visits.push(u.pathname + u.search);
        if (rel === 'scripts/auth/supabase-client.js') return js(''); // no real project client or credentials
        if(rel==='pwa/shelf.js')return js('');
        if (rel === 'pages/login.html')
          return route.fulfill({
            contentType: 'text/html',
            body: '<title>Fixture sign-in</title><p>Fixture sign-in required</p>',
          });
        if (rel === 'index.html')
          return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, rel)) });
        if (rel === 'scripts/avatar.js') return js('window.loadHeaderAvatar=()=>{};');
        if (rel === 'pwa/register.js') return js(''); // no worker installation in this fixture
        if (rel === 'styles/home.css')
          return route.fulfill({
            contentType: 'text/css',
            body: fs.readFileSync(path.join(root, rel), 'utf8').replace(/^@import[^;]+;[^\n]*\n/, ''),
          });
        if (rel.startsWith('assets/images/') && /\.(?:webp|jpg)$/.test(rel)) {
          const base = path.join(root, 'assets/images', path.basename(decodeURIComponent(rel)));
          return route.fulfill({
            contentType: rel.endsWith('.webp') ? 'image/webp' : 'image/jpeg',
            body: fs.readFileSync(base),
          });
        }
        if (
          /^(?:pages\/admin-(?:settings|activity)\.html|styles\/(?:admin-(?:settings|activity)|feedback)\.css|scripts\/(?:flash-receipt|auth\/(?:auth-guard|role-view|private-page|session-policy))\.m?js|scripts\/academic\/[\w-]+\.m?js|assets\/images\/[\w-]+\.svg)$/.test(
            rel,
          )
        ) {
          const mime =
            { html: 'text/html', css: 'text/css', svg: 'image/svg+xml' }[path.extname(rel).slice(1)] ||
            'application/javascript';
          return route.fulfill({ contentType: mime, body: fs.readFileSync(path.join(root, rel)) });
        }
      }
    }
    foreign.push(u.origin + u.pathname);
    return route.abort();
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => failures.push(e.message));
  if (!review) await p.clock.install();
  // Playwright creates an explicit about:blank document. Replace that harness-only entry so the
  // first requested URL is actually the first page in this tab (as with a link opened in a new tab).
  const first = options.start || site + 'pages/' + entry + suffix;
  await Promise.all([
    p.waitForURL(first, { waitUntil: 'commit' }),
    p.evaluate((url) => location.replace(url), first),
  ]);
  return Object.assign(s, { ctx, p });
}
async function checkBack(page) {
  const link = page.getByRole('button', { name: 'Back', exact: true });
  await link.waitFor();
  assert.equal((await link.innerText()).trim(), 'Back');
  await page.evaluate(() => scrollTo(0, 0));
  const pos = await link.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return {
      visible: b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth,
      target: b.width >= 44 && b.height >= 44,
      clickable: el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)),
    };
  });
  assert(pos.visible && pos.target && pos.clickable, 'Back is a full tap target above the fold');
  return link;
}
async function firstVisit() {
  const v = await session(2, 390, 'admin-settings', null, 0, '.html?panel=tools#settings-workspace', {
      touch: true,
    }),
    { p } = v;
  try {
    const from = p.url();
    const entry = p.getByRole('link', { name: 'Activity history', exact: true });
    await entry.waitFor();
    v.override = { data: null, error: { code: 'PGRST202' } };
    await entry.click();
    await p.locator('#history-message').filter({ hasText: 'not enabled' }).waitFor();
    assert.equal(await p.locator('#history-list li').count(), 0);
    for (const w of [320, 390, 1120]) {
      await p.setViewportSize({ width: w, height: 844 });
      await checkBack(p);
      if (output && w === 390) {
        fs.mkdirSync(output, { recursive: true });
        await p.screenshot({ path: path.join(output, 'Activity-Back-unavailable-390.png') });
      }
    }
    await (await checkBack(p)).press('Enter');
    await p.waitForURL(from);
    await entry.click();
    await p.locator('#history-summary').filter({ hasText: 'No activity recorded yet.' }).waitFor();
    assert.equal(await p.locator('#history-list li').count(), 0);
    assert(await p.locator('#history-more').isHidden());
    await p.setViewportSize({ width: 390, height: 844 });
    await checkBack(p);
    if (output) await p.screenshot({ path: path.join(output, 'Activity-Back-empty-390.png') });
    await (await checkBack(p)).tap();
    await p.waitForURL(from);
    await entry.waitFor();
    console.log(
      'PASS real empty feed on first activation despite an earlier internal entry; verified admin returns to Settings by keyboard/touch from missing-service and empty states; Back visible at 320/390/1120 px.',
    );
  } finally {
    await v.ctx.close();
  }
}
// A top-level typed navigation has no referring document. Retain history.state as proof that Back
// traversed the real entry, rather than constructing a new visit to a similar address.
async function pastedBack() {
  const address = site + 'pages/admin-activity.html';
  for (const [start, legacy, touch, outside] of [
    [site + 'index.html?desk=second#levels', false, true, false],
    [site + 'index.html?desk=first#levels', true, false, false],
    ['https://earlier.invalid/notes?chapter=four#part-4', false, true, true],
  ]) {
    const v = await session(2, touch ? 390 : 1120, 'admin-settings', null, 0, '.html', {
      start,
      legacy,
      touch,
      outside,
    });
    try {
      await v.p.waitForLoadState('load');
      await v.p.evaluate(() => history.replaceState({ reading: 37 }, ''));
      const cdp = await v.ctx.newCDPSession(v.p);
      const nav = await cdp.send('Page.navigate', {
        url: address + '?returnTo=ignored',
        transitionType: 'typed',
      });
      assert(!nav.errorText);
      const back = await checkBack(v.p);
      assert.equal(await v.p.evaluate(() => document.referrer), '');
      // An earlier different-origin page is intentionally not a target exposed to site JavaScript.
      if (outside) assert.equal(await v.p.evaluate(() => navigation.canGoBack), false);
      if (legacy) assert.equal(await v.p.evaluate(() => typeof navigation), 'undefined');
      if (touch) await back.tap();
      else await back.press('Space');
      await v.p.waitForURL(start);
      assert.deepEqual(await v.p.evaluate(() => history.state), { reading: 37 });
      await cdp.detach();
    } finally {
      await v.ctx.close();
    }
  }
  const direct = await session(2, 390, 'admin-activity', null, 0, '/?returnTo=ignored#view');
  try {
    await checkBack(direct.p);
    assert.equal(await direct.p.evaluate(() => history.length), 1);
    const first = direct.p.url();
    await direct.p.goto(site + 'index.html');
    await direct.p.goBack();
    assert.equal(direct.p.url(), first);
    assert(await direct.p.evaluate(() => history.length > 1 && !navigation.canGoBack));
    await (await checkBack(direct.p)).press('Enter');
    await direct.p.waitForURL(site + 'pages/admin-settings.html');
  } finally {
    await direct.ctx.close();
  }
  console.log(
    'PASS typed/pasted History URL: blank referrer, real prior Home (query, fragment and entry state) and cross-origin page restored. Native touch and keyboard; without Navigation API; first entry with forward-only history falls back to Settings. No return URL accepted.',
  );
}
async function main() {
  browser = await chromium.launch({
    executablePath: exe,
    headless: !review,
    args: [
      '--disable-background-networking',
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-dev-shm-usage',
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ],
  });
  await seed(review ? undefined : firstVisit);
  if (!review) await pastedBack();
  const s = await session(2, 1120),
    { ctx, p } = s,
    entry = p.getByRole('link', { name: /Activity history/ }),
    rows = p.locator('#history-list > li'),
    more = p.getByRole('button', { name: 'Load more', exact: true }),
    filter = p.getByLabel('Activity type'),
    msg = p.locator('#history-message'),
    retry = p.locator('#history-retry');
  await entry.waitFor();
  assert.equal(
    await p.locator('.console-tools a[href="admin-activity.html"]').count(),
    0,
    'History is a top-right utility, not another tools tile',
  );
  assert.equal(await entry.count(), 1);
  assert(await p.locator('#panel-roles').isHidden());
  if (review) {
    console.log(
      'LOCAL ACTIVITY REVIEW READY. Choose the upper-right Activity history link in Settings. Scroll down and choose Load more: 20 → 40 → 45 entries in one list. Close the browser to discard the fixture.',
    );
    await new Promise((resolve) => {
      browser.once('disconnected', resolve);
      p.once('close', resolve);
      process.once('SIGINT', resolve);
    });
    return;
  }
  const footerMarkup = (page) =>
    page
      .locator('footer.admin-footer')
      .evaluate((el) => el.outerHTML.replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim());
  const settingsFooter = await footerMarkup(p);
  for (const width of [320, 390, 540, 768, 1120, 1440]) {
    await p.setViewportSize({ width, height: width > 800 ? 920 : 844 });
    const pos = await entry.evaluate((a) => {
      const workspace = a.closest('#settings-workspace'),
        header = a.closest('.workspace-topline');
      if (!workspace || !header || !header.contains(workspace.querySelector('.eyebrow'))) return null;
      const link = a.getBoundingClientRect(),
        line = header.getBoundingClientRect(),
        crumb = header.querySelector('.eyebrow').getBoundingClientRect();
      return {
        height: link.height,
        atRight: Math.abs(link.right - workspace.getBoundingClientRect().right) < 2,
        sameRow:
          link.left >= crumb.right + 4 &&
          Math.abs((link.top + link.bottom - crumb.top - crumb.bottom) / 2) < 2,
        above: line.bottom <= workspace.querySelector('h1').getBoundingClientRect().top + 1,
        fits: document.documentElement.scrollWidth <= innerWidth,
      };
    });
    assert(
      pos && pos.height >= 44 && pos.atRight && pos.sameRow && pos.above && pos.fits,
      `Top-right utility without collisions at ${width}px`,
    );
    if (output && [390, 1120].includes(width)) {
      fs.mkdirSync(output, { recursive: true });
      await p.screenshot({ path: path.join(output, `Settings-shortcut-${width}.png`) });
    }
  }
  await checkAdminFooter(p, 'Settings', output);
  await p.setViewportSize({ width: 1120, height: 920 });
  await p.evaluate(() => scrollTo(0, 0));
  console.log(
    'PASS one keyboard-accessible Activity history link at the far right of the verified workspace header, above the title, outside all cards and tabs.',
  );
  await entry.focus();
  await entry.press('Enter');
  await p.waitForURL('**/admin-activity.html');
  const count = (n) =>
    p.waitForFunction(
      (n) =>
        document.querySelectorAll('#history-list > li').length === n &&
        !document.querySelector('#register').hidden,
      n,
    );
  const summary = (text) => p.locator('#history-summary').filter({ hasText: text }).waitFor();
  const gate = (text) => msg.filter({ hasText: text }).waitFor();
  async function clear(backAvailable = false) {
    assert.equal(await rows.count(), 0);
    for (const id of ['register', 'history-about', 'history-heading'])
      assert(await p.locator('#' + id).isHidden());
    assert.equal(await p.locator('#activity-back').isVisible(), backAvailable);
    assert(!/Activity history/.test(await p.title()));
    assert.equal(await p.locator('#history-tail-note').textContent(), '');
    assert(!(await p.locator('body').textContent()).includes('@example.test'));
  }
  await count(20);
  await p.locator('#register').waitFor();
  assert.equal(await footerMarkup(p), settingsFooter, 'identical semantic footer markup on both pages');
  await checkAdminFooter(p, 'Activity', output);
  await p.evaluate(() => scrollTo(0, 0));
  const first = await rows.first().innerText();
  assert.match(first, /Approved a material/);
  assert.match(first, /Civil Procedure/);
  assert.match(first, /Tunde Okafor/);
  assert.match(first, /t\.okafor@example.test/);
  assert.match(first, /13 Nov 2026, 00:04/);
  for (const [i, title] of [
    [1, 'Updated the calendar'],
    [2, 'Added a course'],
  ])
    assert.match(await rows.nth(i).innerText(), new RegExp(title));
  for (const width of [1120, 390, 320]) {
    await p.setViewportSize({ width, height: width === 1120 ? 920 : 844 });
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert((await filter.boundingBox()).height >= 44);
    if (output && width !== 320) {
      fs.mkdirSync(output, { recursive: true });
      await p.screenshot({
        path: path.join(output, width === 1120 ? 'Activity-desktop.png' : 'Activity-phone.png'),
      });
    }
  }
  // Compare the UI to the disposable database, never to a hosted API. Two timestamp ties span batch boundaries.
  const expected = await isolated(async () => {
    await f.as(2);
    return (await f.scalar('select public.lh_admin_activity(null,null,null,50)')).rows;
  });
  assert.deepEqual(
    s.reads.filter((r) => r.p_limit !== 1),
    [{ p_category: null, p_before_at: null, p_before_id: null, p_limit: 20 }],
  ); // No full-history fetch behind the first 20.
  assert.equal(expected.length, 45);
  assert.equal(expected[19].at, expected[20].at);
  assert.equal(expected[39].at, expected[40].at);
  assert.equal(await p.getByRole('button', { name: /Older|Newer/ }).count(), 0);
  assert(await more.isVisible(), 'One Load more button below the list; no paging controls');
  const assertOrder = async (n) => {
    assert.deepEqual(
      await rows.evaluateAll((nodes) =>
        nodes.map((el) => [
          el.querySelector('time').dateTime,
          el.querySelector('.reg-subject p').textContent,
        ]),
      ),
      expected.slice(0, n).map((r) => [r.at, r.item || 'Item name not recorded']),
    );
  };
  await assertOrder(20);
  let delayed = 0;
  function delayNext() {
    const tag = ++delayed;
    let enter, release;
    const entered = new Promise((r) => {
      enter = r;
    });
    s.hold = {
      tag,
      enter,
      release: new Promise((r) => {
        release = r;
      }),
    };
    return {
      entered,
      release,
      settled: () => p.waitForFunction((n) => window.fixtureLateReplies?.includes(n), tag),
    };
  }
  const appends = () => s.reads.filter((r) => r.p_before_id !== null);
  const firstBlock = await p.evaluateHandle(() =>
    Array.from(document.querySelector('#history-list').children),
  );
  await p.setViewportSize({ width: 390, height: 844 });
  await more.scrollIntoViewIfNeeded();
  assert((await more.boundingBox()).height >= 44);
  assert.equal(appends().length, 0, 'Scrolling alone must not request older records');
  if (output) await p.screenshot({ path: path.join(output, 'Activity-load-more-phone.png') });
  await more.focus();
  const y = await p.evaluate(() => scrollY),
    slow = delayNext();
  await more.press('Enter');
  await slow.entered;
  try {
    await count(20);
    assert.equal(await p.locator('#history-more').getAttribute('aria-disabled'), 'true');
    await p.locator('#history-more').evaluate((el) => {
      el.click();
      el.click();
    });
    assert.equal(appends().length, 1);
  } finally {
    slow.release();
  }
  await count(40);
  await assertOrder(40);
  await summary('Showing 40 entries');
  assert(
    await p.evaluate(
      (nodes) => nodes.every((el, i) => el === document.querySelector('#history-list').children[i]),
      firstBlock,
    ),
  );
  await firstBlock.dispose();
  assert(await rows.nth(20).evaluate((el) => el === document.activeElement));
  assert(Math.abs((await p.evaluate(() => scrollY)) - y) < 4, 'Appending must not jump past the new entries');
  assert.deepEqual(appends()[0], {
    p_category: null,
    p_before_at: expected[19].at,
    p_before_id: expected[19].id,
    p_limit: 20,
  });
  // A newer committed event should not slide the cursor or disturb the expanded list. Refresh will show it.
  await isolated(async () => {
    await f.as(1);
    const id = await f.scalar(
      "select public.lh_write_curriculum($1,'add',null,0,'New while reading','','i add New while reading')",
      [uid(1)],
    );
    await f.as(0);
    await f.query(
      "update legalhub_console.changes set at='2026-11-13T00:00:00Z' where subject_id=$1 and action='curriculum.add'",
      [id],
    );
  });
  // A successful quiet role check does not rebuild, prepend to or collapse the expanded list.
  await p.evaluate(() => {
    window.fixtureSessionMark = 'expanded-access-check';
  });
  const verified = delayNext();
  await p.clock.fastForward(60001);
  await verified.entered;
  verified.release();
  await verified.settled();
  await p.waitForFunction(() => window.fixtureSessionDone === 'expanded-access-check' && window.fixtureTransportIdle());
  await count(40);
  await assertOrder(40);
  assert.equal(s.reads.at(-1).p_limit, 1);
  // The next access check must not swallow a deliberate Load more click, even with a delayed reply.
  const probe = delayNext();
  await p.clock.fastForward(60001);
  await probe.entered;
  assert.equal(s.reads.at(-1).p_limit, 1);
  assert.equal(await rows.count(), 40);
  await more.click();
  await count(45);
  probe.release();
  await probe.settled();
  await assertOrder(45);
  await summary('Showing 45 entries');
  assert.equal(appends().length, 2);
  assert.deepEqual(appends()[1], {
    p_category: null,
    p_before_at: expected[39].at,
    p_before_id: expected[39].id,
    p_limit: 20,
  });
  assert(await more.isHidden());
  assert.match(await p.locator('#history-tail-note').innerText(), /No older entries/);
  assert(expected.every((r) => r.snapshot === true));
  assert(await p.getByText('Foundation programme', { exact: true }).isVisible());
  assert.equal(await p.getByText('Preparatory programme', { exact: true }).count(), 0);
  const readsBefore = s.reads.length;
  await p.locator('#history-more').evaluate((el) => el.click());
  assert.equal(s.reads.length, readsBefore);
  await p.locator('#history-refresh').click();
  await count(20);
  assert.match(await rows.first().innerText(), /New while reading/);

  // An old filter's delayed append must not contaminate the replacement list.
  const outdated = delayNext();
  await more.click();
  await outdated.entered;
  await filter.selectOption('calendar');
  await count(2);
  outdated.release();
  await outdated.settled();
  assert.equal(await rows.count(), 2);
  assert(await more.isHidden());
  assert.match(await rows.first().innerText(), /revision 2/);
  assert.match(await rows.first().innerText(), /a\.bello@example.test/);
  await filter.selectOption('material');
  await count(20);
  await more.click();
  await count(40);
  assert(await more.isHidden());
  assert.equal(appends().at(-1).p_category, 'material');
  await filter.selectOption('upload_email');
  await summary('No entries for this activity type.');
  assert.equal(await rows.count(), 0);
  await filter.selectOption('course');
  await count(1);
  assert.match(await rows.first().innerText(), /Law of Evidence/);
  const clientKeys = await p.evaluate(async () => ({
    local: Object.keys(localStorage).sort(),
    session: Object.keys(sessionStorage),
    cache: await caches.keys(),
    url: location.search,
  }));
  assert.deepEqual(clientKeys, { local: ['legalhub:session:v2:/public/:current','legalhub_login_time'], session: [], cache: [], url: '' });
  console.log(
    'PASS Settings → Activity, WAT time, trusted actor and target, one list grows 20 → 40 → 45 on click with stable DOM, scroll and keyboard focus; precise tied cursors, no duplicate clicks or requests at end.',
  );

  console.log(
    'PASS filtered 20 → 40 then end, 2 and 0 results, refresh restarts at newest 20, delayed old-filter reply discarded; 320/390/1120 px layout.',
  );
  s.override = { data: null, error: { code: 'PGRST202' } };
  await p.locator('#history-refresh').click();
  await gate('not enabled');
  await clear(true);
  await retry.click();
  await count(20);
  s.override = { data: { viewer: uid(1), more: false, rows: [] }, error: null };
  await p.locator('#history-refresh').click();
  await gate('account changed');
  await clear();
  await retry.click();
  await count(20);
  await more.click();
  await count(40);
  await ctx.setOffline(true);
  await p.locator('#private-offline').waitFor();
  await clear();
  await ctx.setOffline(false);
  await count(20);
  await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await clear();
  await p.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await count(20);
  // Model a persisted page transition: clear before the snapshot and re-read, never restore old rows.
  await p.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await clear();
  const start = s.reads.length;
  await p.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await count(20);
  assert(s.reads.length > start);
  await more.click();
  await count(40);
  await isolated(async () => {
    await f.as(0);
    await f.query('update public.users set is_admin=false where id=$1', [uid(2)]);
  });
  await p.clock.fastForward(60001);
  const home = site + 'index.html';
  await p.waitForURL(home);
  assert.equal(await p.locator('#history-list > li').count(), 0);
  assert(await p.locator('#calendar-settings-nav').isHidden());
  console.log(
    'PASS history RPC and quiet rechecks, viewer mismatch, missing migration, offline/reconnect, hidden/restored page and revocation → Home. No shared records in URL, local/session storage or Cache Storage.',
  );
  const holdRole = () => {
    let enter, release;
    const entered = new Promise((r) => {
      enter = r;
    });
    const hold = {
      name: 'lh_admin_capabilities',
      enter,
      release: new Promise((r) => {
        release = r;
      }),
    };
    return { hold, entered, release };
  };
  const quiet = async (p) => {
    assert.equal(await p.title(), 'LegalHub');
    assert.equal(
      await p.locator('h1,#settings-workspace,#history-heading,#register,.history-shortcut,footer').count(),
      0,
    );
    assert.equal((await p.locator('body').innerText()).trim(), '');
    assert.equal(await p.getByRole('link').count(), 0);
    assert.equal(await p.getByRole('button', { name: 'Back', exact: true }).count(), 0);
  };
  const address = site + 'pages/admin-activity.html';
  for (const name of ['admin-settings', 'admin-activity']) {
    const wait = holdRole(),
      member = await session(3, 390, name, wait.hold),
      mp = member.p;
    await wait.entered;
    try {
      await quiet(mp);
      assert.equal(await mp.evaluate(() => document.referrer), '');
    } finally {
      wait.release();
    }
    await mp.waitForURL(home);
    await mp.locator('#term-session').filter({ hasText: '2026/2027' }).waitFor();
    assert(await mp.locator('#calendar-settings-nav').isHidden());
    assert.deepEqual(member.caps, [false]);
    assert.deepEqual(member.reads, []);
    assert(
      !member.requests.some((r) =>
        /(?:scripts\/academic\/(?:admin-|upload-email|curriculum-editor)|styles\/admin-)/.test(r),
      ),
    );
    assert(
      !member.queries.some((n) => ['lh_my_upload_email', 'lh_curricula', 'lh_admin_activity'].includes(n)),
    );
    assert.equal(await mp.evaluate(() => document.referrer), '');
    assert.equal(await mp.evaluate(() => localStorage.getItem('legalhub_auth_redirect')), null);
    assert(
      !(await mp.evaluate(() => navigation.entries().map((e) => e.url))).some((u) => /pages\/admin-/.test(u)),
    );
    const anon = await session(0, 390, name);
    await anon.p.waitForURL('**/login.html?**');
    assert(anon.visits.includes('/public/index.html'));
    assert(!anon.visits.at(-1).includes('admin'));
    assert.equal(new URL(anon.p.url()).searchParams.get('redirect'), '/public/index.html');
    assert.equal(
      await anon.p.evaluate(() => localStorage.getItem('legalhub_auth_redirect')),
      '/public/index.html',
    );
    assert.deepEqual(anon.caps, []);
    assert.deepEqual(anon.reads, []);
    await anon.ctx.close();
    await member.ctx.close();
  }
  const pretty = await session(3, 390, 'admin-activity', null, 0, '/?next=unused#history');
  await pretty.p.waitForURL(home);
  assert.deepEqual(pretty.reads, []);
  assert.equal(await pretty.p.evaluate(() => document.referrer), '');
  await pretty.ctx.close();
  const timeout = holdRole(),
    slowVisitor = await session(3, 390, 'admin-settings', timeout.hold);
  await timeout.entered;
  await quiet(slowVisitor.p);
  await slowVisitor.p.clock.fastForward(10001);
  await slowVisitor.p.waitForURL(home);
  timeout.release();
  assert.deepEqual(slowVisitor.reads, []);
  await slowVisitor.ctx.close();
  const race = holdRole(),
    changing = await session(1, 390, 'admin-activity', race.hold);
  await race.entered;
  await quiet(changing.p);
  changing.who = 3;
  await changing.p.evaluate((id) => fixtureAuthEvent('SIGNED_IN', id), uid(3));
  race.release();
  await changing.p.waitForURL(home);
  assert.deepEqual(changing.reads, []);
  assert(!changing.requests.includes('scripts/academic/admin-activity.js'));
  await changing.ctx.close();
  const expired = await session(1, 390, 'admin-settings', null, 4 * 86400000);
  await expired.p.waitForURL('**/login.html?**');
  assert(expired.visits.includes('/public/index.html'));
  assert.deepEqual(expired.caps, []);
  await expired.ctx.close();
  const fixed=await session(1,390,'admin-settings');await fixed.p.locator('#settings-workspace:not([hidden])').waitFor();await fixed.p.evaluate(()=>{const s=LHSession.read();LHSession.setMode(s.id,'3',s.nonce);});await fixed.p.clock.fastForward(3*86400000);await fixed.p.waitForURL('**/login.html?**');assert.equal(await fixed.p.locator('#private-view').count(),0);await fixed.ctx.close();
  console.log(
    'PASS both direct URLs: blank neutral document pending verification; member → Home, no admin entry or history request; signed out or expired → Home then ordinary Home sign-in, only Home as return address. Pretty URL, timeout and stale preflight cannot expose either workspace.',
  );
  // Restore only the disposable ordinary-admin fixture after the separate revocation check.
  await isolated(async () => {
    await f.as(0);
    await f.query('update public.users set is_admin=true where id=$1', [uid(2)]);
  });
  let enter, release;
  const entered = new Promise((r) => (enter = r)),
    hold = { tag: 'direct', enter, release: new Promise((r) => (release = r)) };
  // The independent feed read can still refuse an actor after a successful navigation preflight.
  await isolated(async () => {
    await f.as(0);
    await f.query("update auth.users set banned_until=now()+interval '1 day' where id=$1", [uid(2)]);
  });
  const refused = await session(2, 390, 'admin-activity');
  await refused.p.waitForURL(home);
  assert(refused.caps.includes(true));
  assert(refused.decisions.some((d) => d.code === '42501' && d.rows === 0));
  await refused.ctx.close();
  await isolated(async () => {
    await f.as(0);
    await f.query('update auth.users set banned_until=null where id=$1', [uid(2)]);
  });
  const direct = await session(2, 390, 'admin-activity', hold);
  await entered;
  try {
    assert.equal(direct.p.url(), address);
    assert.equal(await direct.p.evaluate(() => document.referrer), '');
    await direct.p.getByText('Opening LegalHub…', { exact: true }).waitFor();
    assert(await direct.p.locator('#history-heading').isHidden());
    assert(await direct.p.locator('#register').isHidden());
    await checkBack(direct.p); // Role verified; list still loading and inaccessible.
    assert.equal(await direct.p.locator('#history-list > li').count(), 0);
  } finally {
    release();
  }
  await direct.p.locator('#history-list li').first().waitFor();
  assert.equal(await direct.p.locator('#history-list > li').count(), 20);
  assert(direct.decisions.some((d) => d.code === null && d.rows === 20));
  assert(await direct.p.locator('#history-heading').isVisible());
  await (await checkBack(direct.p)).click();
  await direct.p.waitForURL('**/admin-settings.html');
  await direct.p.getByRole('link', { name: 'Activity history', exact: true }).waitFor();
  // A valid reply from the old account must not reopen either page after a change of identity.
  for (const event of ['SIGNED_OUT', 'SIGNED_IN']) {
    const reader = await session(2, 390, 'admin-activity');
    await reader.p.locator('#history-list li').first().waitFor();
    let signal, unblock;
    const entered = new Promise((r) => {
      signal = r;
    });
    reader.hold = {
      tag: event,
      enter: signal,
      release: new Promise((r) => {
        unblock = r;
      }),
    };
    await reader.p.getByRole('button', { name: 'Load more', exact: true }).click();
    await entered;
    reader.who = event === 'SIGNED_OUT' ? 0 : 3;
    await reader.p.evaluate(
      ([ev, id]) => window.fixtureAuthEvent(ev, id),
      [event, reader.who ? uid(3) : null],
    );
    unblock();
    await reader.p.waitForURL(event === 'SIGNED_OUT' ? '**/login.html?**' : home);
    assert(reader.visits.includes('/public/index.html'));
    assert.equal(await reader.p.locator('#history-list').count(), 0);
    await reader.ctx.close();
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(foreign, []);
  console.log(
    'PASS pasted admin URL works for a current ordinary admin only; no privileged result on switch/sign-out during delayed append, no unexpected network or browser errors.',
  );
}
try {
  await main();
} finally {
  await browser?.close();
  await serial;
  await f.db.close();
}
