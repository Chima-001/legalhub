// Both reader shells, with actual page controls and a read-only synthetic case list. Never contact Firebase.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
export async function checkCaseControls({ browser, role, uid }) {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const origin = 'https://fixture.invalid';
  for (const rel of ['public/pages/method_ratio.html', 'customary_law_case.html']) {
    let who = 3;
    const errors = [],
      foreign = [],
      roles = [];
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    try {
      await ctx.exposeBinding('readerUser', () => ({
        id: uid(who),
        email_confirmed_at: '2026-01-01T00:00:00Z',
      }));
      await ctx.exposeBinding('readerRole', async () => {
        const result = await role(who);
        roles.push(result.admin);
        return result;
      });
      await ctx.addInitScript(() => {
        const subs = new Set();
        if (location.origin === 'https://fixture.invalid')
          localStorage.setItem('legalhub_login_time', String(Date.now()));
        window.supabaseClient = {
          auth: {
            getUser: async () => ({ data: { user: await readerUser() } }),
            getSession: async () => ({ data: { session: { user: await readerUser() } } }),
            onAuthStateChange: (fn) => subs.add(fn),
          },
          rpc: async (name) => {
            if (name !== 'lh_admin_capabilities') throw Error('Unexpected reader RPC');
            return { data: await readerRole() };
          },
        };
        window.firebase = {
          initializeApp() {},
          firestore() {
            return {
              collection(name) {
                if (name !== 'cases') throw Error('Only the public case list is part of this fixture');
                return {
                  orderBy() {
                    return this;
                  },
                  onSnapshot(fn) {
                    fn({ docs: [] });
                    return () => {};
                  },
                };
              },
            };
          },
        };
      });
      await ctx.route('**/*', async (r) => {
        const u = new URL(r.request().url()),
          name = decodeURIComponent(u.pathname).slice(1),
          js = () => r.fulfill({ contentType: 'application/javascript', body: '' });
        if (r.request().method() !== 'GET') {
          foreign.push('non-read');
          return r.abort();
        }
        if (['cdn.tailwindcss.com', 'cdn.jsdelivr.net', 'www.gstatic.com'].includes(u.hostname)) return js();
        if (u.hostname === 'cdnjs.cloudflare.com') return r.fulfill({ contentType: 'text/css', body: '' });
        if (u.hostname === 'images.unsplash.com' || r.request().resourceType() === 'image')
          return r.fulfill({
            contentType: 'image/svg+xml',
            body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
          });
        if (u.origin === origin) {
          if(name==='fixture-account')return r.fulfill({contentType:'text/html',body:'<title>Local test sign-in</title><script src="/public/scripts/auth/session-policy.js"></script>'});
          if (name === 'public/scripts/auth/supabase-client.js') return js();
          // Standalone copy uses Windows-style case in its legacy JS path. It is outside the published public/ tree.
          const alias = {
            'src/JS/cus.js': 'src/js/cus.js',
            'src/output.css': 'public/styles/output.css',
            'src/css/style.css': 'public/styles/cases.css',
          };
          if (
            name === rel ||
            Object.hasOwn(alias, name) ||
            /^public\/(?:styles\/(?:output|cases|feedback|password-visibility)\.css|scripts\/(?:cases|flash-receipt|password-visibility|auth\/(?:role-view|case-controls|auth-guard|session-policy))\.js)$/.test(
              name,
            )
          ) {
            const file = alias[name] || name;
            return r.fulfill({
              contentType: file.endsWith('.html')
                ? 'text/html'
                : file.endsWith('.css')
                  ? 'text/css'
                  : 'application/javascript',
              body: readFileSync(path.join(root, file)),
            });
          }
        }
        foreign.push(u.pathname);
        return r.abort();
      });
      const p = await ctx.newPage();
      p.setDefaultTimeout(6000);
      p.on('pageerror', (e) => errors.push(e.message));
      await p.goto(origin + '/' + rel);
      await p.getByRole('heading', { level: 1 }).waitFor();
      for (const width of [390, 1120]) {
        await p.setViewportSize({ width, height: 844 });
        assert.equal(await p.getByRole('button', { name: 'Directors', exact: true }).count(), 0);
        assert(await p.locator('#mobileMenuBtn').isHidden());
        assert(await p.locator('#adminModal').isHidden());
        assert(await p.locator('#searchInput').isVisible());
      }
      assert(roles.includes(false));
      const switchAccount=async n=>{await p.waitForFunction(()=>document.documentElement.dataset.sessionView==='online');const next=await ctx.newPage();await next.goto(origin+'/fixture-account');who=n;const reload=p.waitForEvent('framenavigated',f=>f===p.mainFrame());await next.evaluate(id=>{window.LHSession.begin(id);},uid(n));await reload;await next.close();await p.bringToFront();await p.waitForFunction(id=>document.documentElement.dataset.sessionView==='online' && LHSession.read()?.id===id,uid(n));};
      await switchAccount(2);
      await p.locator('#adminPanelBtn').click();
      await p.locator('#adminLoginArea').waitFor();
      assert(await p.locator('#adminDashboardArea').isHidden()); // Existing secondary check is still required.
      await p.locator('#closeAdminModalBtn').click();
      await p.setViewportSize({ width: 390, height: 844 });
      await p.locator('#mobileMenuBtn').click();
      await p.locator('#mobileAdminBtn').click();
      await p.locator('#adminLoginArea').waitFor();
      await switchAccount(3);
      await p.waitForFunction(()=>window.LHSession?.read()?.id.endsWith('000000000003') && document.documentElement.dataset.sessionView==='online');
      await p.locator('#adminModal').waitFor({ state: 'hidden' });
      assert(await p.locator('#mobileAdminBtn').isHidden());
      assert(await p.locator('#mobileMenuBtn').isHidden());
      assert(await p.locator('#searchInput').isVisible());
      assert.deepEqual(errors, []);
      assert.deepEqual(foreign, []);
    } finally {
      await ctx.close();
    }
  }
  console.log(
    'PASS both Case reader layouts: members retain reading/search but no Directors button, menu or modal. Only verified admins reach the existing challenge; switching back conceals it. No Case credentials, writes or live requests.',
  );
}
