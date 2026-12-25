// Functional test with Chromium's platform-authenticator simulator, not physical biometrics.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { practice } from './practice.mjs';
const { chromium } = createRequire(new URL('../materials/browser/package.json', import.meta.url))(
  'playwright-core',
);
const lab = await practice(0, 'localhost'),
  origin = lab.origin,
  browser = await chromium.launch({
    executablePath: process.env.LEGALHUB_TEST_CHROME,
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--no-proxy-server',
      '--host-resolver-rules=MAP localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  });
try {
  const ctx = await browser.newContext({ serviceWorkers: 'allow' });
  await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
  const p = await ctx.newPage();
  p.setDefaultTimeout(12000);
  const c = await ctx.newCDPSession(p);
  await c.send('WebAuthn.enable');
  await c.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await p.goto(origin + '/review');
  await p.evaluate(
    () =>
      new Promise((ok, no) => {
        const r = indexedDB.open('legalhub:reader:v1:/', 1),
          id = 'a0000000-0000-4000-8000-000000000003';
        r.onupgradeneeded = () => {
          const db = r.result;
          db.createObjectStore('control').put(id + '/legacy', 'owner');
          const blob = new Blob(['Legacy bytes']),
            item = {
              key: 'legacy',
              kind: 'fixture',
              title: 'Saved in v1',
              binary: blob.size,
              size: 64,
              stamp: 'old',
            };
          db.createObjectStore('items').put(item, 'legacy');
          db.createObjectStore('files').put(blob, 'legacy');
        };
        r.onsuccess = () => {
          r.result.close();
          ok();
        };
        r.onerror = () => no(r.error);
      }),
  );
  await p.getByRole('button', { name: 'Enter as student' }).click();
  await p.locator('#course-rows .course-toggle').first().waitFor();
  await p.waitForFunction(() => !!navigator.serviceWorker.controller);
  assert.equal(
    await p.evaluate(async () => {
      const t = await LHReading.ticket();
      return (await LHShelf.file(t, 'legacy')).text();
    }),
    'Legacy bytes',
  );
  const target = origin + '/pages/profile.html';
  await p.goto(target);
  await p.locator('#enroll-reading').click();
  await p.locator('#session-status').filter({ hasText: 'Device unlock enabled.' }).waitFor();
  assert(await p.locator('#enroll-reading').isHidden());
  assert.equal(await p.locator('#unlock-hint').count(), 0);
  await p.locator('#session-options label').filter({ hasText: '3 days' }).click();
  await p.waitForFunction(() => LHSession.mode(LHSession.read().id) === '3');
  lab.down(true);
  await ctx.setOffline(true);
  // Profile itself switches to its saved URL on the offline event; don't race the guard's navigation.
  await p.waitForFunction(() => document.documentElement.dataset.sessionView === 'device');
  assert(await p.locator('#enroll-reading').isHidden());
  await p.goto(origin + '/pages/semester.html?level=100L&semester=second');
  await p.waitForFunction(() => document.documentElement.dataset.sessionView === 'device');
  async function elapsed(d, online) {
    await p.evaluate(
      ([d, online]) => {
        const k = Object.keys(localStorage).find(
            (x) => x.startsWith('legalhub:session:v2:') && x.endsWith(':current'),
          ),
          s = JSON.parse(localStorage.getItem(k));
        s.at = Date.now() - d * 86400000;
        s.checked = Date.now() - online * 86400000;
        localStorage.setItem(k, JSON.stringify(s));
        dispatchEvent(new Event('focus'));
      },
      [d, online],
    );
  }
  await elapsed(4, 4);
  await p.waitForURL('**/login.html?redirect=*');
  const unlock = p.getByRole('button', { name: 'Unlock saved reading' });
  await p.evaluate(() => {
    const get = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = () => {
      navigator.credentials.get = get;
      return Promise.reject(new DOMException('Cancelled in fixture', 'NotAllowedError'));
    };
  });
  await unlock.click();
  await p.locator('#device-login-message').filter({ hasText: 'Unlock was not confirmed' }).waitFor();
  assert(!(await p.evaluate(() => LHSession.allowed(LHSession.read().id, true))));
  await unlock.click();
  await p.waitForURL('**/semester.html?level=100L&semester=second');
  await p.locator('#course-rows .course-toggle').first().waitFor();
  assert(
    await p.evaluate(() => {
      const id = LHSession.read().id;
      return !supabaseClient && LHSession.allowed(id, true) && !LHSession.allowed(id, false);
    }),
  );
  await elapsed(30, 30);
  await p.waitForURL('**/login.html?redirect=*');
  assert(!(await p.locator('#device-unlock').isVisible()));
  assert(!(await p.evaluate(() => LHSession.allowed(LHSession.read().id, true))));
  console.log(
    'PASS prior v1 bytes migrated to the same student; cancelled prompt kept reading locked. A registered user-verified platform credential reopens only local reading after day 3; no SDK session, no renewal of the 30-day ceiling.',
  );
} finally {
  await browser.close();
  await lab.close();
}
