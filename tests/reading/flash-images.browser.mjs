// Real editor, course desk and decoder; local SQL and in-memory object delivery. No live credentials or writes.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { practice } from './practice.mjs';
const require = createRequire(new URL('../materials/browser/package.json', import.meta.url));
const { chromium } = require('playwright-core'),
  jpeg = require('jpeg-js');
const executablePath = process.env.LEGALHUB_TEST_CHROME;
if (!executablePath) throw Error('Set LEGALHUB_TEST_CHROME to your local Chrome/Edge/Chromium executable.');
const mount = process.argv.includes('--public-mount') ? '/public/' : '/',
  lab = await practice(0, '127.0.0.1', mount);
let browser;
const errors = [],
  submitted = [],
  expected = [];
async function open(role, touch) {
  const ctx = await browser.newContext({
    hasTouch: touch,
    viewport: touch ? { width: 390, height: 844 } : { width: 1280, height: 820 },
    reducedMotion: 'no-preference',
    serviceWorkers: 'block', // This test controls network latency. The separate cold-reading tests run the real worker.
    deviceScaleFactor: 1,
  });
  await ctx.route('**/*', (r) =>
    new URL(r.request().url()).origin === lab.origin ? r.continue() : r.abort(),
  );
  if (role === 'admin')
    await ctx.addInitScript(() => {
      // Observe the precise Blob used for the local preview, without fetching a blob: URL through the network policy.
      const blobs = new Map(),
        create = URL.createObjectURL.bind(URL),
        revoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (b) => {
        const url = create(b);
        blobs.set(url, b);
        return url;
      };
      URL.revokeObjectURL = (url) => {
        blobs.delete(url);
        return revoke(url);
      };
      window.fixtureBlobFor = (url) => blobs.get(url);
    });
  const p = await ctx.newPage();
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/fixture/function') {
      const { name, body } = r.postDataJSON();
      if (name === 'flashcards' && ['add', 'replace'].includes(body.action))
        submitted.push(Buffer.from(body.image, 'base64'));
    }
  });
  await p.goto(lab.origin + mount + 'review');
  await p.getByRole('button', { name: 'Enter as ' + role }).click();
  return p;
}
// Test files ONLY: reproducible texture, edge marks and a transparent corner. Not shipped as course content.
async function pattern(p, w, h, ext, dense = false) {
  const type = 'image/' + ext;
  const uri = await p.evaluate(
    ({ w, h, type, dense }) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      const pixels = ctx.createImageData(w, h),
        data = pixels.data;
      let seed = 9321;
      for (let i = 0; i < data.length; i += 4) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        data[i] = dense ? seed >>> 24 : 25 + (seed & 31);
        data[i + 1] = dense ? (seed >>> 16) & 255 : 83 + ((seed >>> 8) & 31);
        data[i + 2] = dense ? (seed >>> 8) & 255 : 100 + ((seed >>> 16) & 31);
        data[i + 3] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
      if (!dense) {
        ctx.strokeStyle = '#eed8a4';
        ctx.lineWidth = 10;
        ctx.strokeRect(24, 24, w - 48, h - 48);
        ctx.clearRect(0, 0, 40, 40);
      }
      return c.toDataURL(type, 0.96);
    },
    { w, h, type, dense },
  );
  assert(uri.startsWith('data:' + type + ';base64,'));
  return { name: `fixture-${w}.${ext}`, mimeType: type, buffer: Buffer.from(uri.split(',')[1], 'base64') };
}
async function publish(p, file, width, height, opts = {}) {
  const q = (s) => p.locator('#flash-' + s);
  if (opts.replace) await q('card').selectOption({ index: 1 });
  else await q('card').selectOption('');
  const oldKeys = new Set(lab.bytes.keys()),
    sends = submitted.length;
  await q('file').setInputFiles(file);
  await q('status')
    .filter({ hasText: `${width} × ${height} ·` })
    .waitFor();
  const uri = await q('preview').evaluate(async (im) => {
    await im.decode();
    const b = window.fixtureBlobFor(im.src);
    return new Promise((ok, no) => {
      const r = new FileReader();
      r.onload = () => ok(r.result);
      r.onerror = () => no(r.error);
      r.readAsDataURL(b);
    });
  });
  assert(uri.startsWith('data:image/jpeg;base64,'));
  const prepared = Buffer.from(uri.split(',')[1], 'base64');
  const d = jpeg.decode(prepared, { maxResolutionInMP: 4, maxMemoryUsageInMB: 96 });
  assert.deepEqual([d.width, d.height], [width, height]);
  assert(prepared.length > 0 && prepared.length <= 300 * 1024);
  if (opts.fallback) assert(prepared.length > 200 * 1024);
  else assert(prepared.length <= 200 * 1024);
  if (opts.white) {
    assert(Math.min(...d.data.subarray(0, 3)) > 248);
    assert(prepared.length < file.buffer.length);
  }
  await q('save').click();
  await q('status').filter({ hasText: 'Course deck saved.' }).waitFor();
  const added = [...lab.bytes.keys()].filter((k) => !oldKeys.has(k));
  assert.equal(added.length, 1);
  assert.equal(submitted.length, sends + 1);
  assert.deepEqual(submitted.at(-1), prepared);
  assert.deepEqual(lab.bytes.get(added[0]), prepared);
  console.log(
    `PASS ${opts.replace ? 'replace' : 'add'} ${file.name}: ${file.buffer.length} B → JPEG ${prepared.length} B, ${width}×${height}; preview = submission = stored bytes.`,
  );
  return [width, height];
}
async function cue(p, shown) {
  await p.waitForFunction((shown) => {
    const face = document.querySelector('.flash-picture'),
      q = face.querySelector('.flash-cue').getBoundingClientRect(),
      f = face.getBoundingClientRect();
    return shown ? Math.abs(q.bottom - f.bottom) < 1 : q.top >= f.bottom;
  }, shown);
}
const shot = async (el, name) => {
  if (process.env.LEGALHUB_REVIEW_SHOTS)
    await el.screenshot({ path: path.join(process.env.LEGALHUB_REVIEW_SHOTS, name + '.png') });
};
// Delay only the synthetic course-directory reply. Inspect the actual first-paint DOM and the
// requests, not just the final screenshot. A late response must not repaint the previous term.
async function slowPaint(p) {
  const oldRequests = [];
  const request = (r) => {
    if (/\/(?:law\.png|Statue of lady justice holding)/i.test(decodeURI(new URL(r.url()).pathname)))
      oldRequests.push(r.url());
  };
  p.on('request', request);
  const isDeck = (r) =>
    r.method() === 'POST' &&
    new URL(r.url()).pathname === '/fixture/rpc' &&
    r.postDataJSON().name === 'lh_flash_desks';
  const url = lab.origin + mount + 'pages/semester.html?level=100L&semester=second';
  for (const step of ['navigate', 'reload', 'switch', 'retry']) {
    let release;
    const held = new Promise((ok) => (release = ok));
    const intercept = async (route) => {
      const r = route.request();
      if (!isDeck(r) || r.postDataJSON().args.p_semester !== 'second') return route.continue();
      await held;
      if (step === 'retry') return route.fulfill({ json: { error: { message: 'Fixture unavailable' } } });
      return route.continue();
    };
    await p.route('**/fixture/rpc', intercept);
    try {
      const requested = p.waitForRequest((r) => isDeck(r) && r.postDataJSON().args.p_semester === 'second');
      const res =
        step === 'reload'
          ? await p.reload({ waitUntil: 'domcontentloaded' })
          : await p.goto(url, { waitUntil: 'domcontentloaded' });
      await requested;
      assert(!/class="carousel-slide"|Legal inspiration carousel|images\/law\.png/.test(await res.text()));
      const host = p.locator('#desk-flashcards');
      assert(await host.isHidden());
      assert.equal(await host.locator('img,button').count(), 0);
      if (step === 'switch') {
        await p.locator('.desk-tabs a[data-term=first]').click();
        await p.waitForFunction(
          () =>
            new URLSearchParams(location.search).get('semester') === 'first' &&
            ['ready', 'unpublished'].includes(document.getElementById('semester-desk').dataset.state),
        );
      }
      const reply = p.waitForResponse(
        (r) => isDeck(r.request()) && r.request().postDataJSON().args.p_semester === 'second',
      );
      release();
      await reply;
      if (step === 'switch') {
        await p.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
        assert(await host.isHidden());
        assert.equal(await host.locator('img').count(), 0);
      } else if (step === 'retry') {
        await host.getByRole('button', { name: 'Try again' }).waitFor();
        assert.equal(await host.locator('img').count(), 0);
      } else await host.locator('img:not([hidden])').first().waitFor();
    } finally {
      release();
      await p.unroute('**/fixture/rpc', intercept);
    }
    if (step === 'retry') {
      await p.getByRole('button', { name: 'Try again', exact: true }).click();
      await p.locator('.flash-tile img:not([hidden])').first().waitFor();
    }
  }
  p.off('request', request);
  assert.deepEqual(oldRequests, []);
  console.log(
    'PASS delayed first paint + reload: no old slides or artwork requests, no wrong-term image after switching; failed read retries without a substitute photo.',
  );
}
async function frame(p, natural) {
  const v = await p.locator('.flash-zoom[open]').evaluate(async (dlg) => {
    const body = dlg.querySelector('.flash-view'),
      im = body.querySelector('img');
    await im.decode();
    const r = (el) => el.getBoundingClientRect(),
      d = r(dlg),
      h = r(dlg.firstElementChild),
      b = r(body),
      i = r(im);
    return {
      screen: [innerWidth, innerHeight],
      outer: [d.width, d.height],
      painted: [i.width, i.height],
      toolbarInside: h.left >= 0 && h.right <= innerWidth,
      sides: [i.left - d.left, d.right - i.right],
      headGap: b.top - h.bottom,
      bottom: d.bottom - b.bottom,
      gaps: [i.left - b.left, b.right - i.right, i.top - b.top, b.bottom - i.bottom],
      fit: getComputedStyle(im).objectFit,
      pos: getComputedStyle(im).objectPosition,
      natural: [im.naturalWidth, im.naturalHeight],
    };
  });
  const [w, h] = v.screen,
    prior = w <= 640 ? [w - 16, h - 16] : [Math.min(1100, w - 32), Math.min(0.88 * h, 848)];
  assert(
    v.outer.every((k, i) => k > 0 && k <= 0.8 * prior[i] + 1) &&
      v.outer.some((k, i) => Math.abs(k - 0.8 * prior[i]) < 2),
    JSON.stringify(v),
  );
  assert.deepEqual(v.natural, natural);
  assert(
    v.toolbarInside &&
      v.sides.every((x) => Math.abs(x) < 0.5) &&
      Math.abs(v.painted[0] - (v.painted[1] * natural[0]) / natural[1]) < 1,
    JSON.stringify(v),
  );
  assert.equal(v.fit, 'contain');
  assert.equal(v.pos, '50% 50%');
  assert(
    Math.abs(v.headGap) < 0.5 && Math.abs(v.bottom) < 0.5 && v.gaps.every((x) => Math.abs(x) < 0.5),
    JSON.stringify(v),
  );
}
try {
  browser = await chromium.launch({
    executablePath,
    args: [
      '--no-sandbox',
      '--disable-background-networking',
      '--disable-dev-shm-usage',
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  });
  const a = await open('admin', false);
  await a.locator('#panel-flashcards summary').click();
  await a.locator('#flash-level').selectOption('200L');
  await a.locator('#flash-term').selectOption('first');
  await a.locator('#flash-course').selectOption(lab.singleCourse);
  const portrait = {
    name: 'portrait.jpg',
    mimeType: 'image/jpeg',
    buffer: await readFile(new URL('./fixtures/sample-card.jpg', import.meta.url)),
  };
  await publish(a, portrait, 1000, 1400);
  expected.push(
    await publish(a, await pattern(a, 2400, 1200, 'png'), 1600, 800, { white: true, replace: true }),
  );
  expected.push(await publish(a, portrait, 1000, 1400));
  expected.push(await publish(a, await pattern(a, 384, 384, 'webp'), 384, 384));
  expected.push(await publish(a, await pattern(a, 760, 760, 'png', true), 760, 760, { fallback: true }));
  expected.push(await publish(a, await pattern(a, 96, 1500, 'png'), 96, 1500));
  expected.push(await publish(a, await pattern(a, 1500, 120, 'png'), 1500, 120));
  const count = lab.bytes.size,
    sends = submitted.length;
  await a.locator('#flash-file').setInputFiles(await pattern(a, 1200, 1200, 'png', true));
  await a.locator('#flash-status').filter({ hasText: 'cannot fit 300 KiB' }).waitFor();
  assert(await a.locator('#flash-save').isDisabled());
  assert.equal(lab.bytes.size, count);
  assert.equal(submitted.length, sends);
  console.log(
    'PASS 200 KiB target, 300 KiB fallback, high-detail oversize refused without upload, white transparency and no upscaling.',
  );
  const desktop = await open('student', false),
    rail = desktop.locator('#desk-flashcards'),
    first = rail.locator('.flash-tile').first();
  await first.locator('img:not([hidden])').waitFor();
  await slowPaint(desktop);
  await rail.scrollIntoViewIfNeeded();
  await desktop.mouse.move(1, 1);
  await cue(desktop, false);
  await first.hover();
  await cue(desktop, true);
  await shot(rail, 'desktop-cue');
  await desktop.mouse.move(1, 1);
  await cue(desktop, false);
  await desktop.locator('#carouselTrack').focus();
  await desktop.keyboard.press('Home');
  await cue(desktop, true);
  await desktop.keyboard.press('Space');
  await frame(desktop, [800, 600]);
  await shot(desktop, 'desktop-dialog');
  await desktop.keyboard.press('Escape');
  await desktop.locator('dialog.flash-zoom').waitFor({ state: 'hidden' });
  assert(await first.evaluate((e) => e === document.activeElement));
  await desktop.goto(lab.origin + mount + 'pages/semester.html?level=200L&semester=first#desk-flashcards');
  const cards = rail.locator('.flash-tile');
  await cards.first().locator('img:not([hidden])').waitFor();
  assert.equal(await cards.count(), expected.length);
  for (const [i, [w, h]] of [
    [390, 844],
    [1280, 820],
    [1600, 1140],
    [844, 390],
    [320, 568],
    [768, 900],
  ].entries()) {
    await desktop.setViewportSize({ width: w, height: h });
    await cards.nth(i).click();
    await desktop.locator('.flash-view img:not([hidden])').waitFor();
    await frame(desktop, expected[i]);
    await desktop.setViewportSize({ width: h, height: w }); // Rotate/resize while the same image is open.
    await desktop.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    await frame(desktop, expected[i]);
    assert.equal(await desktop.locator('.flash-modal-head h2').innerText(), 'Practice seminar');
    assert(await desktop.locator('.flash-modal-head .flash-code').isHidden());
    await desktop.locator('.flash-close').click();
  }
  console.log(
    'PASS mouse hover and leave, keyboard reveal/Space/Escape/return; portrait, landscape, square, panorama and narrow scans fit edge-to-edge, including rotation with the dialog open.',
  );
  const p = await open('student', true),
    t = p.locator('.flash-tile').first();
  await t.locator('img:not([hidden])').waitFor();
  await p
    .locator('#desk-flashcards')
    .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await cue(p, false);
  const cdp = await p.context().newCDPSession(p),
    touch = (type, points = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  const r = await t.boundingBox(),
    x = Math.round(r.x + r.width * 0.72),
    y = Math.round(r.y + r.height * 0.55);
  await touch('touchStart', [{ x, y }]);
  await cue(p, true);
  assert.equal(await p.locator('dialog[open]').count(), 0);
  await shot(p, 'phone-contact');
  await touch('touchEnd');
  await p.locator('dialog.flash-zoom[open]').waitFor();
  await frame(p, [800, 600]);
  await shot(p, 'phone-dialog');
  await p.locator('.flash-close').tap();
  await cue(p, false);
  await touch('touchStart', [{ x, y }]);
  await cue(p, true);
  await touch('touchCancel');
  await cue(p, false);
  assert.equal(await p.locator('dialog[open],.flash-tile[data-pressed]').count(), 0);
  await touch('touchStart', [{ x, y }]);
  for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: x - i * 22, y }]);
  await touch('touchEnd');
  await p.waitForFunction(() => document.querySelector('#carouselTrack').scrollLeft > 100);
  assert.equal(await p.locator('dialog[open],.flash-tile[data-pressed]').count(), 0);
  await cdp.detach();
  assert.deepEqual(errors, []);
  console.log(
    'PASS native finger contact reveals, one release opens, swipe scrolls without opening, cancelled contact clears; no unexpected page errors.',
  );
} finally {
  await browser?.close();
  await lab.close();
}
