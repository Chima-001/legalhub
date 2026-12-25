// Actual app, IndexedDB, SW, browser cold restart, real DB migrations and JPEG decoding on loopback only.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { practice } from './practice.mjs';
const webkit = process.argv.includes('--webkit');
const engine = createRequire(new URL('../materials/browser/package.json', import.meta.url))(
  'playwright-core',
)[webkit ? 'webkit' : 'chromium'];
const executablePath = webkit ? process.env.LEGALHUB_TEST_WEBKIT : process.env.LEGALHUB_TEST_CHROME;
if (!executablePath) throw Error('Set the local test browser executable path.');
const mount = process.argv.includes('--public-mount') ? '/public/' : '/',
  base = mount.slice(0, -1);
const lab = await practice(0, '127.0.0.1', mount),
  origin = lab.origin,
  tmp = await mkdtemp(path.join(os.tmpdir(), 'lh-reader-')),
  sample = fileURLToPath(new URL('./fixtures/sample-card.jpg', import.meta.url));
let ctx, p;
const errors = [];
const open = async () => {
  ctx = await engine.launchPersistentContext(tmp, {
    headless: true,
    executablePath,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    reducedMotion: 'reduce',
    serviceWorkers: 'allow',
    ...(webkit
      ? {}
      : {
          args: [
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--disable-background-networking',
            '--no-proxy-server',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
          ],
        }),
  });
  if (!webkit)
    await ctx.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
  p = ctx.pages()[0] || (await ctx.newPage());
  p.setDefaultTimeout(11000);
  p.on('pageerror', (e) => errors.push(e.message));
};
const go = (rel) => p.goto(origin + base + rel);
const q = (s) => p.locator(s);
const all = () => p.evaluate(async () => LHShelf.list(LHShelf.fence()));
const shot = async (name) => {
  if (process.env.LEGALHUB_REVIEW_SHOTS && !webkit)
    await p.screenshot({ path: path.join(process.env.LEGALHUB_REVIEW_SHOTS, name + '.png') });
};
const waitRow = async (kind) => {
  const until = Date.now() + 10000;
  while (Date.now() < until) {
    try {
      if ((await all()).some((x) => x.kind === kind)) return;
    } catch {}
    await new Promise((ok) => setTimeout(ok, 75));
  }
  throw Error('No committed ' + kind + ' item at ' + new URL(p.url()).pathname);
};
const readTitle = 'Case reading worksheet',
  book = (title) => q('.book-card').filter({ has: q('.book-title').getByText(title, { exact: true }) });
try {
  await open();
  await go('/review');
  await p.getByRole('button', { name: 'Enter as admin' }).click();
  await q('#panel-courses > summary').click();
  await q('#course-sem').selectOption('second');
  await q('#course-pick option').filter({ hasText: 'Legal Method · 2 units' }).waitFor({ state: 'attached' });
  await q('#course-pick').selectOption(lab.course);
  await q('#course-units').fill('0');
  await q('#course-confirm').fill('i edit Legal Method');
  assert(await q('#course-save').isDisabled());
  await q('#course-units').fill('1.5');
  await q('#course-confirm').fill('i edit Legal Method');
  assert(await q('#course-save').isDisabled());
  await q('#course-units').fill('4');
  await q('#course-confirm').fill('i edit Legal Method');
  await q('#course-save').click();
  await q('#course-status').filter({ hasText: 'Course updated' }).waitFor();
  await q('#panel-flashcards summary').click();
  await q('#flash-term').selectOption('second');
  await q('#flash-course').selectOption(lab.course);
  await q('#flash-file').setInputFiles(sample);
  await q('#flash-preview').waitFor();
  assert.equal(await q('#flash-caption').count(), 0);
  assert(!(await q('#panel-flashcards').innerText()).toLowerCase().includes('text alternative'));
  await q('#flash-save').click();
  await q('#flash-status').filter({ hasText: 'Course deck saved' }).waitFor();
  await q('#flash-card').selectOption({ index: 3 });
  await q('#flash-earlier').click();
  await q('#flash-status').filter({ hasText: 'Course deck saved' }).waitFor();
  assert.equal(await q('#flash-card option:checked').innerText(), 'Image 2');
  await q('#flash-preview[alt="Current course image"]:not([hidden])').waitFor();
  assert(await q('#flash-save').isDisabled());
  await q('#flash-file').setInputFiles(sample);
  await q('#flash-preview').waitFor();
  const previousAssets = new Set(lab.bytes.keys());
  await q('#flash-save').click();
  await q('#flash-status').filter({ hasText: 'Course deck saved' }).waitFor();
  assert.equal(lab.bytes.size, 6);
  assert([...previousAssets].some((a) => !lab.bytes.has(a)));
  p.once('dialog', (d) => d.accept());
  await q('#flash-delete').click();
  await q('#flash-status').filter({ hasText: 'Course deck saved' }).waitFor();
  assert.equal(lab.bytes.size, 5);
  console.log(
    'PASS actual Admin: 2 → 4 units, zero/fraction refused; image preview, insert, reorder, replacement, retirement and delete through SQL and decoded JPEG transport.',
  );
  // Same 200L / first / course → finished file → matching student URL as the Live Server route.
  await q('#flash-level').selectOption('200L');
  await q('#flash-term').selectOption('first');
  await q('#flash-course').selectOption(lab.singleCourse);
  assert(await q('#flash-save').isDisabled());
  await q('#flash-file').setInputFiles(sample);
  const pixels = (el) =>
    el.evaluate(async (im) => {
      await im.decode();
      const c = document.createElement('canvas');
      c.width = c.height = 24;
      c.getContext('2d').drawImage(im, 0, 0, 24, 24);
      return c.toDataURL();
    });
  await q('#flash-preview:not([hidden])').waitFor();
  const uploaded = await pixels(q('#flash-preview'));
  await q('#flash-save').click();
  await q('#flash-status').filter({ hasText: 'Course deck saved' }).waitFor();
  assert.equal(await q('#flash-status [data-lh-tone=success]').count(), 1);
  const single = await q('#flash-desk').getAttribute('href');
  assert.match(single, /level=200L&semester=first#desk-flashcards$/);
  await go('/review');
  await p.getByRole('button', { name: 'Enter as student' }).click();
  await q('[data-course-id="legal-method"] .course-toggle').waitFor();
  await p.setViewportSize({ width: 1280, height: 820 });
  await go('/pages/' + single.replace(/^\.\//, ''));
  const tiles = q('.flash-tile'),
    track = q('#carouselTrack'),
    host = q('#desk-flashcards'),
    prev = q('#carouselPrev'),
    next = q('#carouselNext');
  const image = (i) => q('.flash-tile').nth(i).locator('.flash-picture img:not([hidden])');
  await image(0).waitFor();
  assert.equal(await tiles.count(), 1);
  assert.equal(await tiles.first().getAttribute('aria-label'), 'View image: Practice seminar, image 1 of 1');
  assert.equal(await tiles.first().locator('.flash-detail, .flash-code, .flash-name').count(), 0);
  assert(await next.isHidden());
  assert(await prev.isHidden());
  assert((await tiles.first().boundingBox()).width <= 341);
  await tiles.first().click();
  await q('.flash-zoom[open]').waitFor();
  assert.equal(await pixels(q('.flash-view img')), uploaded);
  assert.equal(await q('.flash-modal-head h2').innerText(), 'Practice seminar');
  assert(await q('.flash-modal-head .flash-code').isHidden());
  await q('.flash-close').click();
  await q('.flash-zoom').waitFor({ state: 'hidden' });
  assert(await tiles.first().evaluate((e) => e === document.activeElement));
  console.log(
    'PASS one image on 200L first: no stretched tile, arrows or invented code; enlarged JPEG matches actual Admin preview pixels. No caption supplied.',
  );
  const deskPath = '/pages/semester.html?level=100L&semester=second';
  await go(deskPath + '#desk-flashcards');
  await image(0).waitFor();
  assert.match(await q('[data-course-id="legal-method"]').innerText(), /4 units/i);
  assert.match(await q('[data-course-id="customary-law"]').innerText(), /Units not set/i);
  assert.equal(await tiles.count(), 5);
  assert.equal(await q('#desk-flashcards .carousel-slide').count(), 0);
  assert.equal(await tiles.locator('.flash-detail, .flash-code, .flash-name').count(), 0);
  assert.equal(
    await tiles.first().getAttribute('aria-label'),
    'View image: Legal Method · PUL 102, image 1 of 2',
  );
  assert.equal(await tiles.locator('.flash-cue').count(), 5);
  const position = () => track.evaluate((e) => e.scrollLeft),
    sizes = () =>
      track.evaluate((e) => {
        const r = e.getBoundingClientRect(),
          cards = [...e.querySelectorAll('.flash-tile')].map((c) => c.getBoundingClientRect());
        return {
          full: cards.filter((b) => b.left >= r.left - 2 && b.right <= r.right + 2).length,
          width: cards[0].width,
          spill: document.documentElement.scrollWidth - innerWidth,
          height: cards[0].height,
          faceHeight: e.querySelector('.flash-picture').getBoundingClientRect().height,
          background: getComputedStyle(e.querySelector('.flash-picture')).backgroundColor,
        };
      });
  const top = () => host.evaluate((e) => e.scrollIntoView({ block: 'start', behavior: 'instant' }));
  const resetRail = async () => {
    await track.evaluate((e) => e.scrollTo({ left: 0, behavior: 'instant' }));
    await p.waitForFunction(() => document.querySelector('#carouselTrack').scrollLeft < 2);
  };
  // Actual five-image gallery measurements on the preceding layout (same 16px base/fixed line heights).
  for (const [w, h, n, oldHeight] of [
    [320, 740, 1, 269.83],
    [390, 844, 1, 308.23],
    [768, 900, 2, 268.02],
    [1280, 820, 3, 318.0],
    [1536, 864, 4, 328.02],
  ]) {
    await p.setViewportSize({ width: w, height: h });
    await top();
    await resetRail();
    const v = await sizes();
    assert.equal(v.full, n, JSON.stringify({ w, ...v }));
    assert(
      v.width <= 341 &&
        v.spill <= 1 &&
        Math.abs(v.height - oldHeight) < 1 &&
        Math.abs(v.faceHeight + 2 - v.height) < 1,
      JSON.stringify(v),
    );
    assert.equal(v.background, 'rgba(0, 0, 0, 0)');
    await image(n - 1).waitFor();
    if (w === 390) await shot('phone-flashcard');
    if (w === 1280) await shot('desktop-gallery');
  }
  await next.click();
  await p.waitForFunction(
    () => document.querySelector('#carouselNext').getAttribute('aria-disabled') === 'true',
  );
  assert((await position()) > 0);
  await prev.click();
  await p.waitForFunction(
    () => document.querySelector('#carouselPrev').getAttribute('aria-disabled') === 'true',
  );
  await track.focus();
  await p.keyboard.press('End');
  assert(await tiles.last().evaluate((e) => e === document.activeElement));
  await p.keyboard.press('Home');
  await p.keyboard.press('ArrowRight');
  assert(await tiles.nth(1).evaluate((e) => e === document.activeElement));
  await p.keyboard.press('Enter');
  await q('.flash-zoom[open]').waitFor();
  await pixels(q('.flash-view img'));
  assert.equal(await q('.flash-modal-head h2').innerText(), 'Legal Method');
  assert.equal(await q('.flash-modal-head .flash-code').innerText(), 'PUL 102');
  const large = await q('.flash-view img').boundingBox();
  assert(large.height > 450 && Math.abs((large.height * 1000) / 1400 - large.width) < 1);
  assert(Math.abs(large.width - (await q('.flash-zoom').boundingBox()).width) < 1);
  assert.equal(await q('.flash-view img').evaluate((e) => getComputedStyle(e).objectFit), 'contain');
  await shot('enlarged-image');
  await p.keyboard.press('Escape');
  await q('.flash-zoom').waitFor({ state: 'hidden' });
  assert(await tiles.nth(1).evaluate((e) => e === document.activeElement));
  await p.setViewportSize({ width: 390, height: 844 });
  await top();
  await resetRail();
  if (!webkit) {
    const dev = await ctx.newCDPSession(p),
      b = await tiles.first().boundingBox(),
      x = Math.round(b.x + b.width * 0.84),
      y = Math.round(b.y + b.height * 0.4);
    await dev.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let step = 1; step <= 8; step++)
      await dev.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: x - step * 22, y }],
      });
    await dev.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.waitForFunction(() => document.getElementById('carouselTrack').scrollLeft > 100);
    await dev.detach();
  }
  await tiles.first().click();
  await q('.flash-zoom[open]').waitFor();
  const phone = await q('.flash-zoom').boundingBox();
  assert(
    phone.x >= 0 &&
      phone.y >= 0 &&
      Math.abs(phone.width - 0.8 * 374) < 1 &&
      Math.abs(
        phone.height - (await q('.flash-modal-head').boundingBox()).height - (phone.width * 600) / 800,
      ) < 1,
  );
  await q('.flash-close').click();
  // Same-document term switch disposes URLs and the dialog. There are no substitute slides.
  const oldSrc = await image(0).getAttribute('src');
  await q('.desk-tabs a[data-term=first]').click();
  await host.waitFor({ state: 'hidden' });
  assert.equal(await host.locator('img,button').count(), 0);
  assert.equal(await q('.flash-zoom').count(), 0);
  assert(
    await p.evaluate(
      (src) =>
        new Promise((ok) => {
          const i = new Image();
          i.onload = () => ok(false);
          i.onerror = () => ok(true);
          i.src = src;
        }),
      oldSrc,
    ),
  );
  await q('.desk-tabs a[data-term=second]').click();
  await image(0).waitFor();
  assert.equal(await tiles.count(), 5);
  console.log(
    'PASS 320/390/768/1280/1536px unchanged tile heights, image-only faces, 3–4 desktop, native scroll + arrows and keyboard, edge-fit dialog + focus return, empty desk without decorative slides and image URL cleanup.' +
      (webkit ? '' : ' Native touch swipe passed.'),
  );
  await q('[data-course-id="legal-method"] .course-toggle').click();
  await waitRow('image');
  await go('/pages/legal-method-past.html');
  await q('[data-year="2021"]').click();
  await waitRow('questions');
  await go('/index.html');
  await q('#term-session').filter({ hasText: '2026/2027' }).waitFor();
  await waitRow('calendar');
  await p.waitForFunction(() => !!navigator.serviceWorker.controller);
  await go('/pages/pdf.html?level=all');
  await q('.book-card').first().waitFor();
  await waitRow('library');
  assert.equal((await all()).filter((x) => x.kind === 'pdf').length, 0);
  assert.equal(lab.counts.approved, 0);
  assert(lab.counts.covers >= 2);
  await book(readTitle).locator('[data-book-action=read]').click();
  await q('dialog.offline-pdf[open]').waitFor();
  await p.getByRole('button', { name: 'Close PDF' }).click();
  await q('#offline-status').filter({ hasText: 'Available offline' }).waitFor();
  assert.equal((await all()).filter((x) => x.kind === 'pdf').length, 1);
  // Force just the browser file write to refuse. Metadata rolls back; online reading still opens.
  await p.evaluate(() => {
    window.originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'files') throw new DOMException('Fixture quota', 'QuotaExceededError');
      return originalPut.apply(this, args);
    };
  });
  await book('Practice tutorial').locator('[data-book-action=read]').click();
  await q('dialog.offline-pdf[open]').waitFor();
  await q('#offline-status').filter({ hasText: 'storage is full' }).waitFor();
  await p.getByRole('button', { name: 'Close PDF' }).click();
  assert.equal((await all()).filter((x) => x.kind === 'pdf').length, 1);
  await p.evaluate(() => {
    IDBObjectStore.prototype.put = originalPut;
  });
  await book('Practice tutorial').locator('[data-book-action=download]').click();
  await q('#offline-status').filter({ hasText: 'Available offline' }).waitFor();
  const prepared = await all();
  assert.equal(prepared.filter((x) => x.kind === 'pdf').length, 2);
  assert(!/downloadUrl|storage_path|refresh_token|can_manage|R2_SECRET/.test(JSON.stringify(prepared)));
  assert(prepared.some((x) => x.kind === 'desk') && prepared.some((x) => x.kind === 'deck'));
  console.log(
    'PASS actual reads vs cover signing, complete download, transaction rollback on quota, no lost older copy or private credentials in saved metadata.',
  );
  // The real Profile control owns this same policy on every signed-in page.
  const profile = '/pages/profile.html',
    lib = '/pages/pdf.html?level=all',
    desk = '/pages/semester.html?level=100L&semester=second';
  await go(profile);
  await q('#session-options:not([disabled])').waitFor();
  assert.deepEqual(await q('#session-options input').evaluateAll((xs) => xs.map((x) => x.value)), [
    'manual',
    '3',
    '30',
  ]);
  assert.equal(await q('#session-options input:checked').inputValue(), '30');
  const cells = await q('.session-segments label').evaluateAll((xs) =>
    xs.map((x) => x.getBoundingClientRect().left),
  );
  assert(cells[0] < cells[1] && cells[1] < cells[2]);
  await q('#device-session').evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await shot('session-profile');
  await p.evaluate(async () =>
    LHShelf.put(await LHReading.ticket(), 'storage-probe', {
      kind: 'desk',
      title: 'Disposable practice copy',
    }),
  );
  const select = async (v) => {
    await q('#session-options label')
      .filter({ has: q(`input[value="${v}"]`) })
      .click();
    await p.waitForFunction((v) => LHSession.mode(LHSession.read()?.id) === v, v);
  };
  assert.equal(
    await q('#session-hint').textContent(),
    'Connect to the internet to sign back in after the session expires.',
  );
  assert.equal(await q('#unlock-hint').count(), 0);
  assert(await q('#enroll-reading').isHidden());
  assert(
    await q('#logout-btn').evaluate(
      (b) => b.getBoundingClientRect().top - b.previousElementSibling.getBoundingClientRect().bottom >= 18,
    ),
  );
  await select('3');
  await q('#session-status [data-lh-tone=success]').waitFor();
  assert.equal(
    await q('#session-status span').evaluate((e) => getComputedStyle(e).color),
    'rgb(134, 214, 178)',
  );
  await q('#session-status').waitFor({ state: 'hidden', timeout: 9000 });
  assert.equal(await q('#session-hint').isVisible(), true);
  await p.reload();
  await q('#session-options:not([disabled])').waitFor();
  assert.equal(await q('#session-options input:checked').inputValue(), '3');
  await select('manual');
  const before = await p.evaluate(() => LHSession.read().at);
  await go('/pages/about.html');
  await p.waitForFunction(() => document.documentElement.dataset.sessionView === 'online');
  assert.equal(await p.evaluate(() => LHSession.read().at), before);
  await ctx.close();
  lab.down(true);
  await open();
  if (!webkit) await ctx.setOffline(true);
  await go('/index.html');
  await p.waitForFunction(() => document.documentElement.dataset.sessionView === 'device');
  assert(!p.url().includes('/offline/'));
  await q('#term-session').filter({ hasText: '2026/2027' }).waitFor();
  await q('#preloader').waitFor({ state: 'hidden' });
  await shot('offline-home');
  await q('a[href$="materials.html"]').first().click();
  await q('#lh-connection-note').filter({ hasText: 'needs an internet connection' }).waitFor();
  assert.equal(new URL(p.url()).pathname, mount + 'index.html');
  await go(profile);
  await q('#session-options:not([disabled])').waitFor();
  assert.equal(await q('#session-options input:checked').inputValue(), 'manual');
  assert(await q('#save-username-btn').isHidden());
  await q('#device-files summary').click();
  await q('#saved-files li').first().waitFor();
  p.once('dialog', (d) => d.accept());
  await p.getByRole('button', { name: 'Remove Disposable practice copy', exact: true }).click();
  await q('#storage-result').filter({ hasText: 'Local copy removed.' }).waitFor();
  assert(!(await all()).some((x) => x.key === 'storage-probe'));
  assert((await all()).some((x) => x.kind === 'pdf'));
  await go(desk);
  await q('[data-course-id="legal-method"] .course-toggle').waitFor();
  assert.match(await q('[data-course-id="legal-method"]').innerText(), /4 units/i);
  await q('#recent-row').filter({ hasText: 'Legal Method' }).waitFor();
  await image(0).waitFor();
  const oldPixels = await pixels(image(0));
  await q('.flash-tile').first().click();
  await q('.flash-zoom[open]').waitFor();
  assert.equal(await pixels(q('.flash-view img')), oldPixels);
  await q('.flash-close').click();
  const revisedAsset = await lab.revisePlate();
  lab.down(false);
  if (!webkit) await ctx.setOffline(false);
  await p.waitForFunction(() => document.documentElement.dataset.sessionView === 'online', null, {
    timeout: 30000,
  });
  await image(0).waitFor();
  assert.notEqual(await pixels(image(0)), oldPixels);
  assert.equal(new URL(p.url()).search, '?level=100L&semester=second');
  await p.waitForFunction(async (a) => {
    const rows = await LHShelf.list(LHShelf.fence());
    return (
      rows.some((r) => r.kind === 'image' && r.version === a && r.binary > 0) &&
      rows.some((r) => r.kind === 'deck' && r.decks.some((d) => d.cards.some((c) => c.asset === a)))
    );
  }, revisedAsset);
  lab.down(true);
  if (!webkit) await ctx.setOffline(true);
  else await go(desk);
  await p.waitForFunction(() => document.documentElement.dataset.sessionView === 'device');
  await image(0).waitFor();
  assert.notEqual(await pixels(image(0)), oldPixels);
  console.log(
    'PASS open saved desk refreshed replaced image automatically on reconnect; new bytes reopened offline with no manual sync.',
  );
  await go('/pages/legal-method-past.html');
  await q('[data-year="2021"]').click();
  await q('#modalContent').filter({ hasText: 'EXAMINATION' }).waitFor();
  await go(lib);
  await book(readTitle).locator('[data-book-action=read]').click();
  await q('dialog.offline-pdf[open]').waitFor();
  assert((await q('dialog object').getAttribute('data')).startsWith('blob:'));
  await p.getByRole('button', { name: 'Close PDF' }).click();
  assert(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)));
  console.log(
    'PASS cold start on the SAME Home, desk, flashcards, questions and filtered Library URLs with server disconnected. Same course controls, calendar, recents and saved PDF bytes.',
  );
  // Age the synthetic test lease to the exact offline renewal boundary; dispatch the same resume event the device uses. No real credentials involved.
  const checked = async () => assert.match(await p.evaluate(() => LHReading.sync()), /up to date/);
  const age = async (days, checked = days) =>
    p.evaluate(
      ([days, checked]) => {
        const key = Object.keys(localStorage).find(
          (k) => k.startsWith('legalhub:session:v2:') && k.endsWith(':current'),
        );
        const s = JSON.parse(localStorage.getItem(key));
        s.at = Date.now() - days * 86400000;
        s.checked = Date.now() - checked * 86400000;
        delete s.unlocked;
        localStorage.setItem(key, JSON.stringify(s));
        window.dispatchEvent(new Event('focus'));
      },
      [days, checked],
    );
  // Change the fixture while disconnected. The existing open Library and the saved metadata must update without a click or manual sync.
  await lab.renamePrepared();
  lab.down(false);
  if (!webkit) await ctx.setOffline(false);
  await p.waitForFunction(() => document.documentElement.dataset.sessionView === 'online', null, {
    timeout: 30000,
  });
  await book('Revised practice worksheet').waitFor();
  const limit = Date.now() + 16000;
  while (!(await all()).some((x) => x.kind === 'pdf' && x.title === 'Revised practice worksheet')) {
    if (Date.now() > limit) throw Error('Automatic reconciliation did not update the saved title.');
    await new Promise((ok) => setTimeout(ok, 100));
  }
  assert.equal(new URL(p.url()).pathname, mount + 'pages/pdf.html');
  assert.equal(new URL(p.url()).search, '?level=all');
  await p.evaluate(() => LHReading.sync());
  lab.down(true);
  if (!webkit) await ctx.setOffline(true);
  else await go(lib);
  await p.waitForFunction(() => document.documentElement.dataset.sessionView === 'device');
  console.log(
    'PASS ' +
      mount +
      ' automatic reconnect refreshes an open filtered Library and the saved PDF title, without a reload click. Offline upload link explains the connection requirement; Profile edits were unavailable.',
  );
  await age(30);
  await p.waitForURL('**/pages/login.html?redirect=*');
  await q('#device-login-message').waitFor();
  assert(!(await q('#device-unlock').isVisible()));
  await go(lib);
  await p.waitForURL('**/pages/login.html?redirect=*');
  assert.equal(await q('.book-card').count(), 0);
  await lab.withdraw();
  lab.down(false);
  if (!webkit) await ctx.setOffline(false);
  await q('#login-form').waitFor({ state: 'visible', timeout: 30000 });
  await go('/review');
  await p.getByRole('button', { name: 'Enter as student' }).click();
  await q('[data-course-id="legal-method"] .course-toggle').waitFor();
  await go(lib);
  await waitRow('pdf');
  await checked();
  assert(!(await all()).some((x) => x.kind === 'pdf' && x.id.endsWith('000000000111')));
  assert((await all()).some((x) => x.kind === 'pdf' && x.title === 'Practice tutorial'));
  await go(profile);
  await q('#session-options:not([disabled])').waitFor();
  assert.equal(await q('#session-options input:checked').inputValue(), 'manual');
  await select('3');
  const other = await ctx.newPage();
  await other.goto(origin + base + '/pages/about.html');
  await other.waitForFunction(() => !!document.documentElement.dataset.sessionView);
  await age(3, 0);
  await p.waitForURL('**/login.html?redirect=*');
  await other.waitForURL('**/login.html?redirect=*');
  await other.close();
  await go('/review');
  await p.getByRole('button', { name: 'Enter as admin' }).click();
  await q('#settings-workspace').waitFor();
  await go(profile);
  await q('#session-options:not([disabled])').waitFor();
  assert.equal(await q('#session-options input:checked').inputValue(), '30');
  await go(lib);
  await waitRow('library');
  assert(!(await all()).some((x) => x.kind === 'pdf'));
  await go('/review');
  await p.getByRole('button', { name: 'Enter as student' }).click();
  await q('[data-course-id="legal-method"] .course-toggle').waitFor();
  await go(lib);
  await waitRow('pdf');
  await checked();
  const budget = await p.evaluate(async () => {
    const t = LHShelf.fence(),
      b = new Blob(['x']);
    Object.defineProperty(b, 'size', { value: LHShelf.limit });
    try {
      await LHShelf.put(t, 'budget', { title: 'Too big' }, b);
      return false;
    } catch {
      return !(await LHShelf.list(t)).some((x) => x.key === 'budget');
    }
  });
  assert(budget);
  await go(profile);
  await q('#logout-btn').click();
  await p.waitForURL('**/login.html');
  await go('/review');
  await p.getByRole('button', { name: 'Enter as student' }).click();
  await q('[data-course-id="legal-method"] .course-toggle').waitFor();
  await go(lib);
  await waitRow('pdf');
  assert.equal(await q('#device-files, #saved-files, #clear-saved').count(), 0);
  await go(profile);
  await q('#device-files summary').click();
  const del = p.getByRole('button', { name: 'Remove Practice tutorial', exact: true });
  await del.waitFor();
  await q('#device-storage').evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await shot('profile-storage');
  p.once('dialog', (d) => d.dismiss());
  await del.click();
  assert((await all()).some((x) => x.title === 'Practice tutorial'));
  p.once('dialog', (d) => d.dismiss());
  await q('#clear-saved').click();
  assert((await all()).some((x) => x.title === 'Practice tutorial'));
  p.once('dialog', (d) => d.accept());
  await del.click();
  await p.waitForFunction(async () => !(await LHShelf.list(LHShelf.fence())).some((x) => x.kind === 'pdf'));
  p.once('dialog', (d) => d.accept());
  await q('#clear-saved').click();
  await p.waitForFunction(async () => (await LHShelf.list(LHShelf.fence())).length === 0);
  await q('#saved-size').filter({ hasText: 'No reading saved' }).waitFor();
  assert(await q('#clear-saved').isDisabled());
  console.log(
    'PASS Profile → Device storage online/offline, named removal, cancellation, account-scoped clear and empty state; no manager in Library.',
  );
  console.log(
    'PASS ordered/default choices, cross-page preference, exact 3d across tabs, 30d offline cap even on manual, same-account retention, fresh authorization, withdrawal, isolation, logout, budget and removal.',
  );
  assert.deepEqual(errors, []);
  console.log('PASS ' + (webkit ? 'WebKit' : 'Chromium') + ' reading review. No live service used.');
} finally {
  await ctx?.close().catch(() => {});
  await lab.close();
  await rm(tmp, { recursive: true, force: true });
}
