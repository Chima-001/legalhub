// M05c. Exercise the actual desktop/tablet/phone footer with local HTML, CSS and SVG. No hosted project.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

// Also called on the authenticated Activity page by its full browser fixture.
export async function checkAdminFooter(page, name, images) {
  const footer = page.locator('footer.admin-footer');
  assert.equal(await footer.count(), 1, `${name}: expected the shared Admin footer`);
  const home = footer.getByRole('link', { name: 'LegalHub home', exact: true });
  const partner = footer.getByRole('link', { name: 'Cloper Technologies', exact: true });
  assert.equal(await home.getAttribute('href'), '../index.html');
  assert.equal(await partner.getAttribute('href'), 'https://clopertechnologies.me');
  assert.equal(await partner.getAttribute('target'), '_blank');
  assert.deepEqual((await partner.getAttribute('rel')).split(/\s+/).sort(), ['noopener', 'noreferrer']);
  await partner.locator('img').evaluate((img) => img.decode());
  assert.equal(await footer.getByText('Academic services', { exact: true }).count(), 1, 'one service label');
  const initial = page.viewportSize();
  try {
    for (const w of [320, 390, 448, 449, 540, 640, 641, 768, 1120, 1440]) {
      await page.setViewportSize({ width: w, height: 850 });
      const boxes = await footer.evaluate((f) => {
        const rect = (n) => {
          const { left, right, top, bottom, width, height } = n.getBoundingClientRect();
          return { left, right, top, bottom, width, height, x: (left + right) / 2, y: (top + bottom) / 2 };
        };
        return {
          f: rect(f),
          b: rect(f.querySelector('.footer-brand')),
          c: rect(f.querySelector('.footer-credit')),
          s: rect(f.querySelector('.footer-services')),
          word: rect(f.querySelector('.footer-brand span:last-child')),
          mark: rect(f.querySelector('.brand-mark')),
          label: rect(f.querySelector('.footer-credit span')),
          p: rect(f.querySelector('a.footer-credit, .footer-credit a')),
          divider: getComputedStyle(f.querySelector('.footer-credit')).borderInlineStartWidth,
          img: rect(f.querySelector('img')),
          ok: f.scrollWidth <= f.clientWidth + 1 && f.querySelector('img').naturalWidth > 0,
        };
      });
      const { f, b, c, s, p, img, word, mark, label } = boxes;
      assert(boxes.ok && f.left >= 0 && f.right <= w + 1, `${name}: footer overflow or missing logo at ${w}`);
      assert(
        [b, c, s].every((x) => x.width > 0 && x.height > 0 && x.left >= f.left - 1 && x.right <= f.right + 1),
      );
      assert([b, p].every((r) => r.width >= 44 && r.height >= 44) && img.width > 80 && img.height > 12);
      const close = (a, b) => Math.abs(a - b) < 2;
      if (w <= 640) {
        assert(
          close(b.left, f.left) &&
            close(c.right, f.right) &&
            close(b.y, c.y) &&
            b.right + 8 <= c.left &&
            mark.right + 4 <= word.left &&
            close(mark.y, b.y) &&
            close(word.left, s.left) &&
            word.bottom <= s.top + 1 &&
            s.right <= b.right + 1 &&
            label.bottom <= img.top + 1 &&
            close(label.left, img.left) &&
            Number.parseFloat(boxes.divider) >= 1 &&
            s.height < 23 &&
            Math.max(b.height, c.height) < 64,
          `${name}: compact pair at ${w}px: service under the left wordmark; credit caption over the right logo; one row, two targets`,
        );
      } else {
        assert(
          close(b.left, f.left) &&
            close(c.x, f.x) &&
            close(s.right, f.right) &&
            close(b.y, c.y) &&
            close(s.y, c.y),
          `${name}: desktop alignment at ${w}`,
        );
        assert(b.right + 10 < c.left && c.right + 10 < s.left);
      }
      if (images && (w === 390 || w === 1440)) {
        fs.mkdirSync(images, { recursive: true });
        await footer.screenshot({ path: path.join(images, `${name}-footer-${w}.png`) });
      }
    }
  } finally {
    await page.setViewportSize(initial);
  }
  console.log(
    `PASS ${name}: same brand, partner link/logo and Academic services; no collisions at 10 widths (320–1440 px), single-row compact pair on phones, >=44px link targets.`,
  );
}

async function standalone() {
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
        .find(fs.existsSync));
  if (!exe) throw Error('Set LEGALHUB_TEST_CHROME to your installed Chromium or Edge.');
  const root = fileURLToPath(new URL('../../../public/', import.meta.url));
  const b = await chromium.launch({
    executablePath: exe,
    args: [
      '--disable-background-networking',
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    ],
  });
  try {
    const ctx = await b.newContext({ serviceWorkers: 'block', viewport: { width: 1120, height: 850 } }),
      unexpected = [];
    // Layout only: no SDK, auth or RPC. The Activity browser fixture tests real role decisions separately.
    await ctx.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (route.request().resourceType() === 'script')
        return route.fulfill({ contentType: 'application/javascript', body: '' });
      const rel = u.pathname.slice('/public/'.length);
      if (
        u.origin === 'https://fixture.invalid' &&
        u.pathname.startsWith('/public/') &&
        /^(?:pages\/admin-settings\.html|styles\/admin-settings\.css|assets\/images\/(?:cloper-logo|favicon)\.svg)$/.test(
          rel,
        )
      ) {
        return route.fulfill({
          contentType: rel.endsWith('.css') ? 'text/css' : rel.endsWith('.svg') ? 'image/svg+xml' : 'text/html',
          body: fs.readFileSync(path.join(root, rel)),
        });
      }
      unexpected.push(u.pathname);
      return route.abort();
    });
    const page = await ctx.newPage();
    await page.goto('https://fixture.invalid/public/pages/admin-settings.html');
    await page.evaluate(async () => {
      await Promise.all(
        [...document.querySelectorAll('link[data-view-css]')].map(
          (link) =>
            new Promise((ok) => {
              link.onload = ok;
              link.rel = 'stylesheet';
              link.href = link.dataset.viewCss;
            }),
        ),
      );
      const template = document.querySelector('#private-template');
      if (template) document.body.append(document.importNode(template.content, true)); // Layout-only fixture.
      document.body.style.visibility = 'visible';
    });
    await checkAdminFooter(page, 'Settings', process.env.LEGALHUB_ADMIN_IMAGES);
    assert.deepEqual(unexpected, []);
  } finally {
    await b.close();
  }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  await standalone();
