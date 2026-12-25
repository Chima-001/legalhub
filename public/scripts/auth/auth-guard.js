/* Shared page gate. A local reading unlock only reveals allowlisted, read-only pages. */
(async function requireAuth() {
  const blocker = document.createElement('style');
  blocker.id = 'auth-page-blocker';
  blocker.textContent = 'body{display:none!important}';
  document.head.appendChild(blocker);
  document.documentElement.style.visibility = 'hidden';
  if (document.documentElement.dataset.signupHandoff === '1') return;
  const P = window.LHSession,
    loc = window.location;
  const allowedPage = (u) => {
    const rel = u.pathname.slice(new URL(P.root).pathname.length).replace(/\.html$/, '');
    return (
      [
        '',
        'index',
        'pages/pdf',
        'pages/semester',
        'pages/about',
        'pages/legal-method-past',
        'pages/profile',
      ].includes(rel) &&
      !u.hash.includes('=') &&
      [...u.searchParams.keys()].every((k) => ['level', 'semester', 'course', 'material'].includes(k))
    );
  };
  let leaving = false,
    active,
    off = false;
  function hide() {
    document.documentElement.style.visibility = 'hidden';
    if (!document.getElementById?.('auth-page-blocker')) document.head.appendChild(blocker);
    window.dispatchEvent?.(new Event('lh:live-exit'));
  }
  function login() {
    if (leaving) return;
    leaving = true;
    hide();
    const q = new URLSearchParams(loc.search),
      h = new URLSearchParams(loc.hash.slice(1));
    const callback = [
      'access_token',
      'refresh_token',
      'provider_token',
      'provider_refresh_token',
      'token',
      'token_hash',
      'code',
      'error',
      'error_code',
      'error_description',
    ].some((k) => q.has(k) || h.has(k));
    const destination = callback ? loc.pathname : loc.pathname + loc.search + loc.hash;
    try {
      localStorage.setItem('legalhub_auth_redirect', destination);
    } catch {}
    if (active && !off) P?.lockSdk(typeof supabaseClient === 'undefined' ? null : supabaseClient, active);
    const path = P
      ? new URL('pages/login.html', P.root).pathname
      : loc.pathname.includes('/pages/')
        ? 'login.html'
        : 'pages/login.html';
    loc.replace(path + '?redirect=' + encodeURIComponent(destination));
  }
  try {
    window.addEventListener?.('lh:closing-device', () => {
      leaving = true;
      hide();
    });
    if (!P) return login();
    const u = new URL(loc.href),
      device = P.offlinePage(),
      client = typeof supabaseClient === 'undefined' ? null : supabaseClient;
    active = P.read();
    if (device) {
      off = true;
      if (!allowedPage(u) || !active || !P.allowed(active.id, true)) return login();
    } else {
      const s = await Promise.race([P.verify(client), new Promise((ok) => setTimeout(() => ok(null), 8000))]);
      if (!s) return login();
      active = s;
    }
    document.documentElement.dataset.sessionView = off ? 'device' : 'online';
    const reload = () => {
      if (leaving) return;
      leaving = true;
      hide();
      loc.reload();
    };
    P.watch(
      active,
      () => off,
      () => {
        const next = P.read();
        if (next && next.nonce !== active.nonce && P.allowed(next.id, off)) reload();
        else login();
      },
    );
    if (leaving) return;
    if (!off) {
      addEventListener('offline', reload);
      const verifyAgain = async () => {
        if (!document.hidden && !leaving && !P.offlinePage() && !(await P.verify(client).catch(() => null)))
          login();
      };
      setInterval(verifyAgain, 5 * 60000);
      addEventListener('focus', verifyAgain);
      client.auth.onAuthStateChange?.((e, s) => {
        if (e === 'SIGNED_OUT' && !leaving && P.allowed(active.id)) P.end(active.nonce);
        if (e === 'SIGNED_OUT' || (s?.user?.id && s.user.id !== active.id)) login();
      });
    } else {
      document.addEventListener('click', (e) => {
        const a = e.target.closest?.('a[href]');
        if (!a) return;
        const u = new URL(a.href, loc.href);
        if (!['http:', 'https:'].includes(u.protocol)) return;
        const readingPublic =
          u.origin === loc.origin && u.pathname.startsWith(new URL('study/', P.root).pathname);
        if (readingPublic || (u.origin === loc.origin && allowedPage(u))) return;
        e.preventDefault();
        let note = document.getElementById('lh-connection-note');
        if (!note) {
          note = document.createElement('p');
          note.id = 'lh-connection-note';
          note.setAttribute('role', 'status');note.dataset.lhTone='warning';
          Object.assign(note.style, {
            position: 'fixed',
            bottom: '1rem',
            left: '1rem',
            right: '1rem',
            zIndex: 999,
            padding: '1rem',
            background: '#182b40',
            color: '#fff',
            borderRadius: '0.7rem',
          });
          document.body.appendChild(note);
        }
        note.textContent =
          'This link needs an internet connection. Your saved reading is still available here.';
        clearTimeout(note.lhTimer);
        note.lhTimer = setTimeout(() => note.remove(), 6000);
      });
      // A loaded fallback can be offline even when the browser thinks its Wi-Fi is online.
      let probing = false;
      const reconnect = async () => {
        if (probing || leaving || !navigator.onLine || document.hidden) return;
        probing = true;
        try {
          const r = await fetch(new URL('manifest.webmanifest?connection=1', P.root), {
            cache: 'no-store',
            credentials: 'omit',
            redirect: 'error',
          });
          if (r.ok && (await r.json()).short_name === 'LegalHub') {
            try {
              sessionStorage.setItem('legalhub:reconnected:' + new URL(P.root).pathname, active.nonce);
            } catch {}
            reload();
          }
        } catch {
        } finally {
          probing = false;
        }
      };
      addEventListener('online', reconnect);
      addEventListener('focus', reconnect);
      setInterval(reconnect, 15000);
    }
    addEventListener('pagehide', hide);
    addEventListener('pageshow', (e) => {
      if (e.persisted) {
        hide();
        loc.reload();
      }
    });
    const show = () => {
      if (leaving) return;
      blocker.remove();
      document.documentElement.style.visibility = 'visible';
      document.body.style.visibility = 'visible';
      document.body.style.display = '';
      document.dispatchEvent(new Event('lh:session-ready'));
    };
    if (document.body) show();
    else document.addEventListener('DOMContentLoaded', show, { once: true });
  } catch {
    login();
  }
})();
