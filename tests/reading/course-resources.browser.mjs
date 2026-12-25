// Real admin/student HTML and RPCs over disposable PostgreSQL. Never use a live project or real credentials.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { practice } from './practice.mjs';
const webkit = process.argv.includes('--webkit'),
  engine = createRequire(new URL('../materials/browser/package.json', import.meta.url))(
    'playwright-core',
  )[webkit ? 'webkit' : 'chromium'];
const mount = process.argv.includes('--root') ? '/' : '/public/',
  lab = await practice(0, '127.0.0.1', mount),
  url = lab.origin + mount;
const scope = 'pages/semester.html?level=200L&semester=first',
  data = await lab.resourceExamples(),
  errors = [];
let browser, studentProfile;
const temp = await mkdtemp(path.join(os.tmpdir(), 'lh-course-reader-'));
try {
  const launchOptions = {
    headless: true,
    executablePath: webkit ? process.env.LEGALHUB_TEST_WEBKIT : process.env.LEGALHUB_TEST_CHROME,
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
  };
  browser = await engine.launch(launchOptions);
  const session = async (role) => {
    const opts = {
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
      serviceWorkers: role === 'admin' ? 'block' : 'allow',
    };
    const ctx =
      role === 'student' && webkit
        ? (studentProfile = await engine.launchPersistentContext(temp, { ...launchOptions, ...opts }))
        : await browser.newContext(opts);
    if (!webkit)
      await ctx.route('**/*', (r) =>
        new URL(r.request().url()).origin === lab.origin ? r.continue() : r.abort(),
      );
    const p = ctx.pages()[0] || (await ctx.newPage());
    p.setDefaultTimeout(12000);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(url + 'review');
    await p.getByRole('button', { name: 'Enter as ' + role }).click();
    return p;
  };
  const a = await session('admin'),
    el = (p, k) => p.locator('#resource-' + k),
    res = (k) => el(a, k),
    fields = (p) => p.locator('#resource-fields:not([disabled]):not([hidden])'),
    names = (p) => p.locator('#resource-list button span:last-child').allTextContents();
  const selectCourse = async (p, level, sem, id) => {
    await p.locator('#course-level').selectOption(level);
    await p.locator('#course-sem').selectOption(sem);
    await p.locator(`#course-pick option[value="${id}"]`).waitFor({ state: 'attached' });
    await p.locator('#course-pick').selectOption(id);
  };
  const status = (p, text) => el(p, 'status').filter({ hasText: text }).waitFor();
  const pick = (p, n) => p.locator('#resource-list button').nth(n).click();
  await a.locator('#panel-courses > summary').click();
  await selectCourse(a, '100L', 'second', lab.course);
  await res('panel').locator('summary').click();
  await fields(a).waitFor();
  assert.deepEqual(await names(a), ['Course materials', 'Cases', 'Past questions', 'Test']);
  await pick(a, 1);
  assert.equal(await res('kind').inputValue(), './method_ratio.html');
  assert(await res('copy').isChecked());
  await pick(a, 3);
  assert.equal(await res('kind').inputValue(), 'note');
  assert.equal(await res('count').inputValue(), '6');
  assert(await res('save').isDisabled());
  await selectCourse(a, '200L', 'first', lab.singleCourse);
  await fields(a).waitFor();
  assert.deepEqual(await names(a), ['Course materials']);
  await a.locator('#directory-curriculum').selectOption(data.group);
  await a.locator('#course-pick').selectOption(lab.singleCourse);
  await fields(a).waitFor();
  assert.equal(await a.locator(`#course-pick option[value="${data.other}"]`).count(), 0);
  const b = await session('admin');
  await b.locator('#panel-courses > summary').click();
  await selectCourse(b, '200L', 'first', lab.singleCourse);
  await el(b, 'panel').locator('summary').click();
  await fields(b).waitFor();
  assert.equal(
    await res('desk').getAttribute('href'),
    './semester.html?level=200L&semester=first#courses',
  );
  await res('new').click();
  await res('label').fill('Past questions');
  await res('kind').selectOption('pdf');
  assert(await res('save').isDisabled());
  assert.deepEqual(await res('pdf').locator('option').allTextContents(), [
    'Choose an approved PDF',
    'Seminar workbook',
  ]);
  await res('pdf').selectOption('pdf:' + data.pdf);
  await res('count').fill('1.5');
  assert(await res('save').isDisabled());
  await res('count').fill('2');
  await res('copy').check();
  for (const w of [320, 390, 768, 1280]) {
    await a.setViewportSize({ width: w, height: 844 });
    assert(
      await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      `Admin overflow at ${w}: ` +
        JSON.stringify(
          await a.evaluate(() => ({
            w: innerWidth,
            doc: document.documentElement.scrollWidth,
            els: [...document.querySelectorAll('body *')]
              .filter(
                (e) =>
                  e.getBoundingClientRect().right > innerWidth + 0.5 ||
                  (e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1),
              )
              .slice(0, 30)
              .map((e) => [
                e.tagName,
                e.id,
                e.className,
                e.clientWidth,
                e.scrollWidth,
                Math.round(e.getBoundingClientRect().right),
              ]),
          })),
        ),
    );
  }
  await a.setViewportSize({ width: 768, height: 960 });
  await res('save').click();
  await status(a, 'Resource added');
  assert.deepEqual(await names(a), ['Course materials', 'Past questions']);
  await el(b, 'label').fill('Old tab draft');
  await el(b, 'save').click();
  await status(b, 'Reload resources before editing again');
  assert(await el(b, 'fields').evaluate((e) => e.disabled));
  assert(await el(b, 'save').isDisabled());
  await el(b, 'reload').click();
  await fields(b).waitFor();
  assert.deepEqual(await names(b), ['Course materials', 'Past questions']);
  // The server commits but its reply is lost. Never assume failure and blindly repeat the write.
  await b.locator('#course-pick').selectOption(data.other);
  await fields(b).waitFor();
  await el(b, 'label').fill('Read cases');
  await el(b, 'kind').selectOption('cbt');
  await el(b, 'cbt').fill('https://example.invalid/not-a-course-test');
  assert(await el(b, 'save').isDisabled());
  await el(b, 'cbt').fill('https://legalhub-law.web.app/?mode=course&course=phl105');
  assert(!(await el(b, 'save').isDisabled()));
  await el(b, 'kind').selectOption('./method_ratio.html');
  const lost = async (route) => {
    if (route.request().postDataJSON()?.name !== 'lh_save_course_resources') return route.continue();
    await route.fetch();
    return route.fulfill({ json: { error: { message: 'Lost receipt' } } });
  };
  await b.route('**/fixture/rpc', lost);
  await el(b, 'save').click();
  await status(b, 'Could not confirm the save');
  assert(await el(b, 'save').isDisabled());
  await b.unroute('**/fixture/rpc', lost);
  await el(b, 'reload').click();
  await fields(b).waitFor();
  assert.deepEqual(await names(b), ['Course materials', 'Read cases']);
  await pick(b, 1);
  b.once('dialog', (d) => d.accept());
  await el(b, 'remove').click();
  await status(b, 'Shortcut removed');
  await b.context().close();
  await res('label').fill('Seminar past questions');
  await res('count').fill('3');
  await res('save').click();
  await status(a, 'Resource updated');
  await res('up').click();
  await status(a, 'Resource order saved');
  assert.deepEqual(await names(a), ['Seminar past questions', 'Course materials']);
  await res('down').click();
  await status(a, 'Resource order saved');
  assert.deepEqual(await names(a), ['Course materials', 'Seminar past questions']);
  await res('up').click();
  await status(a, 'Resource order saved');
  if (process.env.LEGALHUB_REVIEW_SHOTS && !webkit)
    await res('panel').screenshot({
      path: path.join(process.env.LEGALHUB_REVIEW_SHOTS, 'admin-resources.jpg'),
      quality: 83,
    });
  await a.reload();
  await a.locator('#panel-courses > summary').click();
  await selectCourse(a, '200L', 'first', lab.singleCourse);
  await res('panel').locator('summary').click();
  await fields(a).waitFor();
  assert.deepEqual(await names(a), ['Seminar past questions', 'Course materials']);
  console.log(
    'PASS actual Admin Settings: legacy rows and no-link Test, scope & curriculum filters, scoped approved PDF picker, add/edit/move both ways/reload, concurrent stale tab refused, controls fit 320–1280px.',
  );
  // A slow previous-course response cannot replace the editor for the new choice.
  let release, received;
  const wait = new Promise((done) => {
      received = done;
    }),
    gate = new Promise((done) => {
      release = done;
    });
  const lag = async (route) => {
    const v = route.request().postDataJSON();
    if (v.name !== 'lh_course_resource_editor' || v.args.p_course !== data.other)
      return route.continue();
    received();
    await gate;
    await route.continue();
  };
  await a.route('**/fixture/rpc', lag);
  await a.locator('#course-pick').selectOption(data.other);
  await wait;
  await a.locator('#course-pick').selectOption(lab.singleCourse);
  await fields(a).waitFor();
  const late = a.waitForResponse(
    (r) => r.url().endsWith('/fixture/rpc') && r.request().postDataJSON()?.args?.p_course === data.other,
  );
  release();
  await late;
  await a.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
  await a.unroute('**/fixture/rpc', lag);
  assert.deepEqual(await names(a), ['Seminar past questions', 'Course materials']);
  const p = await session('student');
  await p.locator('[data-course-id="legal-method"]').waitFor();
  await p.goto(url + scope);
  const card = (id) => p.locator(`[data-course-id="course-${id.replaceAll('-', '')}"]`),
    c = card(lab.singleCourse),
    neighbor = card(data.other);
  const cn = () => c.locator('.res-name').allTextContents();
  await c.locator('.course-toggle').click();
  assert.deepEqual(await cn(), ['Seminar past questions', 'Course materials']);
  assert.equal(await c.locator('.res-count').innerText(), '3');
  assert.equal(await c.locator('.copy-btn').count(), 1);
  assert.equal(await c.locator('.pill').count(), 0);
  assert.deepEqual(await neighbor.locator('.res-name').allTextContents(), ['Course materials']);
  assert.notEqual(
    await neighbor.locator('a.res-name').getAttribute('href'),
    await c.locator('a.res-name').last().getAttribute('href'),
  );
  assert.equal(await p.getByRole('button', { name: 'Seminar past questions', exact: true }).count(), 1);
  if (process.env.LEGALHUB_REVIEW_SHOTS && !webkit)
    await c.screenshot({
      path: path.join(process.env.LEGALHUB_REVIEW_SHOTS, 'student-course.jpg'),
      quality: 85,
    });
  await p.reload();
  await c.locator('.course-toggle').click();
  const pdf = c.getByRole('link', { name: 'Seminar past questions' });
  assert.equal(await pdf.getAttribute('href'), './pdf.html?level=all&material=' + data.pdf);
  await pdf.click();
  await p.locator('.book-card').waitFor();
  assert.deepEqual(await p.locator('.book-title').allTextContents(), ['Seminar workbook']);
  await p.waitForFunction(() => !!navigator.serviceWorker.controller);
  await p.locator('[data-book-action=read]').click();
  await p.locator('dialog.offline-pdf[open]').waitFor();
  await p.getByRole('button', { name: 'Close PDF' }).click();
  await p.locator('#offline-status').filter({ hasText: 'Available offline' }).waitFor();
  await p.waitForFunction(() => !!navigator.serviceWorker.controller);
  const saved = () => p.evaluate(async () => LHShelf.list(LHShelf.fence()));
  assert((await saved()).some((x) => x.kind === 'desk' && x.level === '200L'));
  assert((await saved()).some((x) => x.kind === 'pdf' && x.id === data.pdf && x.binary));
  console.log(
    'PASS correct student course only, real share-link → the exact approved Library PDF → Read, same-title sibling unaffected, edited chips/count/copy match.',
  );
  // Reopen the saved desk using the real offline worker. No admin work is performed in the offline context.
  lab.down(true);
  if (!webkit) {
    await p.context().setOffline(true);
    // Offline triggers the auth guard's own same-page reload. Don't race it with a second navigation.
    await p.waitForFunction(() => document.documentElement.dataset.sessionView === 'device');
  }
  await p.goto(url + scope);
  await p.waitForFunction(() => document.documentElement.dataset.sessionView === 'device');
  await c.locator('.course-toggle').click();
  assert.deepEqual(await cn(), ['Seminar past questions', 'Course materials']);
  await pdf.click();
  await p.locator('.book-title').filter({ hasText: 'Seminar workbook' }).waitFor();
  await p.locator('[data-book-action=read]').click();
  await p.locator('dialog.offline-pdf[open]').waitFor();
  await p.getByRole('button', { name: 'Close PDF' }).click();
  lab.down(false);
  await a.bringToFront();
  await pick(a, 0);
  a.once('dialog', (d) => d.dismiss());
  await res('remove').click();
  assert.equal((await names(a)).length, 2);
  a.once('dialog', (d) => d.accept());
  await res('remove').click();
  await status(a, 'Shortcut removed');
  assert.deepEqual(await names(a), ['Course materials']);
  await p.bringToFront();
  if (!webkit) await p.context().setOffline(false);
  await p.evaluate(() => dispatchEvent(new Event('focus'))).catch(() => {});
  await p.waitForFunction(() => document.documentElement.dataset.sessionView === 'online');
  // Stay in the Library. Its reconnect refresh must replace the saved 200L desk without revisiting it.
  await p.waitForFunction(
    async () => {
      try {
        const d = (await LHShelf.list(LHShelf.fence())).find(
          (x) => x.kind === 'desk' && x.level === '200L',
        );
        return d?.view?.courses?.every((c) =>
          c.resources.every((r) => r.label !== 'Seminar past questions'),
        );
      } catch {
        return false;
      }
    },
    null,
    { timeout: 20000 },
  );
  assert((await saved()).some((x) => x.kind === 'pdf' && x.id === data.pdf && x.binary));
  assert.deepEqual(await p.locator('.book-title').allTextContents(), ['Seminar workbook']);
  await pick(a, 0);
  a.once('dialog', (d) => d.accept());
  await res('remove').click();
  await status(a, 'Shortcut removed');
  assert.deepEqual(await names(a), []);
  await p.goto(url + scope);
  await c.locator('.course-toggle').click();
  await c.locator('[data-no-resources]').waitFor();
  assert.deepEqual(await cn(), []);
  assert.deepEqual(await neighbor.locator('.res-name').allTextContents(), ['Course materials']);
  console.log(
    'PASS saved desk and PDF on original offline URLs; cancel/confirm removal, automatic reconnect reconciles prepared desk while in Library, original approved PDF and saved bytes survive; last shortcut stays removed.',
  );
  await a.context().setOffline(true);
  await a.locator('#private-view').waitFor({ state: 'hidden' });
  assert(!(await res('save').isVisible()));
  await p.goto(url + 'pages/admin-settings.html');
  await p.waitForURL('**/index.html');
  assert.equal(await p.locator('#resource-form').count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    'PASS private UI unavailable offline/to student; no page exceptions. ' +
      (webkit ? 'WebKit' : 'Chromium') +
      ' ' +
      mount,
  );
} finally {
  lab.down(false);
  await studentProfile?.close();
  await browser?.close();
  await rm(temp, { recursive: true, force: true });
  await lab.close();
}
