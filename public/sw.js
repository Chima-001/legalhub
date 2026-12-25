/* LegalHub static reading shells only. No runtime network response is written to Cache Storage.
 * Only allowlisted source templates can fall back; no authenticated network response or private bytes enter this cache. */
'use strict';
importScripts('./pwa/public-pack.js');
const root = new URL(self.registration.scope),
  pack = self.LH_PUBLIC_STUDY;
const allowed = new Set([
  'pwa/approved-source.mjs',
  'assets/images/Digital transformation in law.jpg',
  'assets/images/Golden statue of the Lady of Justice on a dark background that symbolizes the ju.jpg',
  'assets/images/Golf.webp',
  'assets/images/auth-balance-compact.webp',
  'assets/images/auth-balance.webp',
  'assets/images/cloper-logo-light.svg',
  'assets/images/cloper-logo.svg',
  'assets/images/favicon.svg',
  'assets/images/hill.jpeg',
  'assets/images/profile-picture2.webp',
  'index.html',
  'manifest.webmanifest',
  'pages/about.html',
  'pages/legal-method-past.html',
  'pages/login.html',
  'pages/pdf.html',
  'pages/profile.html',
  'pages/semester.html',
  'pwa/lh-192.png',
  'pwa/lh-512.png',
  'pwa/reader-actions.mjs',
  'pwa/reader.css',
  'pwa/reading-data.mjs',
  'pwa/register.js',
  'pwa/shelf.js',
  'pwa/study.css',
  'scripts/about.js',
  'scripts/academic/catalog.mjs',
  'scripts/academic/desk-data.mjs',
  'scripts/academic/desk-nav.mjs',
  'scripts/academic/desk-recents.mjs',
  'scripts/academic/flash-deck.mjs',
  'scripts/academic/home-calendar.js',
  'scripts/academic/profile-level.js',
  'scripts/academic/semester-desk.mjs',
  'scripts/academic/term.js',
  'scripts/auth/account-routes.js',
  'scripts/auth/auth-guard.js',
  'scripts/auth/device-storage.js',
  'scripts/auth/profile-session.js',
  'scripts/auth/role-view.js',
  'scripts/auth/session-policy.js',
  'scripts/auth/supabase-client.js',
  'scripts/avatar.js',
  'scripts/dashboard.js',
  'scripts/flash-receipt.js',
  'scripts/legal-method.js',
  'scripts/password-visibility.js',
  'scripts/pdfs.js',
  'study/index.html',
  'styles/about.css',
  'styles/auth-layout.css',
  'styles/dark-theme.css',
  'styles/feedback.css',
  'styles/flashcards.css',
  'styles/home.css',
  'styles/legal-method.css',
  'styles/level-dashboard.css',
  'styles/main.css',
  'styles/output.css',
  'styles/password-visibility.css',
  'styles/pdf-library.css',
  'styles/session-choice.css',
]);
const assets = new Map(pack.entries.map((e) => [e.key, e]));
if (
  !/^[a-f0-9]{20}$/.test(pack.revision) ||
  assets.size !== allowed.size ||
  pack.entries.length !== allowed.size ||
  [...allowed].some((k) => !assets.has(k))
)
  throw Error('Unexpected public study pack');
const prefix = 'legalhub:public-study:' + encodeURIComponent(root.pathname) + ':',
  cacheName = prefix + '1-' + pack.revision;
const absolute = (key) => new URL(key, root).href;
function built(key, device = false) {
  const e = assets.get(key);
  let body = e.binary ? Uint8Array.from(atob(e.body), (c) => c.charCodeAt(0)) : e.body;
  const headers = {
    'Content-Type': e.type,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-LegalHub-Public-Study': pack.revision,
  };
  if (e.type.startsWith('text/html')) {
    headers['Content-Security-Policy'] =
      "default-src 'none'; script-src 'self' " +
      (e.scripts || []).join(' ') +
      "; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src blob:; frame-src blob:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'";
    if (device) {
      headers['Cache-Control'] = 'no-store';
      headers['X-LegalHub-View'] = 'device';
      body = body
        .replace(/<html(?=[\s>])/i, '<html data-device-read')
        .replace(/<script\b[^>]*\bsrc="https?:[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<link\b[^>]*href="https?:[^>]*>/gi, '');
    }
  }
  return new Response(body, { headers });
}
self.addEventListener('install', (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      await Promise.all([...allowed].map((key) => cache.put(absolute(key), built(key))));
    })(),
  ),
);
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      await Promise.all(
        (await caches.keys())
          .filter((k) => k.startsWith(prefix) && k !== cacheName)
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  ),
);
async function publicFile(key) {
  try {
    const c = await caches.open(cacheName);
    const hit = await c.match(absolute(key));
    if (hit?.headers.get('X-LegalHub-Public-Study') === pack.revision) return hit;
    // Storage may be evicted. Rebuild from reviewed bytes, never from a requested URL or network response.
    await c.put(absolute(key), built(key));
  } catch {
    /* The resident worker can still serve its public pack. */
  }
  return built(key);
}
// Only reviewed reading navigation may fall back; callbacks, private/admin routes, writes,
// cross-origin and signed network responses never enter the app cache.
function fallback(rel, u) {
  const key = rel === '' ? 'index.html' : rel.endsWith('.html') ? rel : rel + '.html',
    q = u.searchParams;
  if (!allowed.has(key) || !assets.get(key).type.startsWith('text/html') || key === 'study/index.html')
    return null;
  const permitted =
    key === 'pages/pdf.html'
      ? ['level', 'semester', 'course', 'material']
      : key === 'pages/semester.html'
        ? ['level', 'semester']
        : key === 'pages/login.html'
          ? ['redirect']
          : [];
  if ([...q.keys()].some((k) => !permitted.includes(k) || q.getAll(k).length !== 1)) return null;
  if (key === 'pages/login.html' && q.has('redirect')) {
    let to;
    try {
      to = new URL(q.get('redirect'), root);
    } catch {
      return null;
    }
    if (
      to.origin !== root.origin ||
      !to.pathname.startsWith(root.pathname) ||
      to.hash.includes('=') ||
      /(?:token|code|error)[^&=]*=/i.test(to.search)
    )
      return null;
  }
  return key;
}
self.addEventListener('fetch', (event) => {
  const req = event.request,
    u = new URL(req.url);
  if (
    req.method !== 'GET' ||
    u.origin !== root.origin ||
    !u.pathname.startsWith(root.pathname) ||
    u.username ||
    u.password ||
    ['authorization', 'apikey', 'range', 'x-client-info'].some((h) => req.headers.has(h))
  )
    return;
  let rel;
  try {
    rel = decodeURI(u.pathname.slice(root.pathname.length));
  } catch {
    return;
  }
  if (req.mode === 'navigate') {
    if (['offline', 'offline/', 'offline/index.html'].includes(rel) && !u.search) {
      event.respondWith(Response.redirect(absolute('pages/pdf.html'), 302));
      return;
    }
    const key = fallback(rel, u);
    if (key) {
      event.respondWith(fetch(req, { cache: 'no-store' }).catch(() => built(key, true)));
      return;
    }
    if (rel === 'study' && !u.search) {
      event.respondWith(Response.redirect(absolute('study/'), 302));
      return;
    }
  }
  if (u.search || /(?:^index|^pages\/)/.test(rel)) return;
  const key = rel === 'study/' ? 'study/index.html' : rel;
  if (!allowed.has(key)) return;
  // Public guides remain self-contained. Reading-page assets prefer current same-origin source.
  // A network failure serves reviewed build bytes, never the last network response.
  if (
    key.startsWith('study/') ||
    key.startsWith('pwa/lh-') ||
    ['pwa/register.js', 'pwa/study.css', 'manifest.webmanifest'].includes(key)
  )
    event.respondWith(publicFile(key));
  else event.respondWith(fetch(req, { cache: 'no-cache' }).catch(() => publicFile(key)));
});
// Readiness only. No message accepts a URL, email, token, cache body, queued operation or command to delete data.
self.addEventListener('message', (event) => {
  if (
    event.data?.type !== 'LH_STUDY_STATUS' ||
    !event.ports?.[0] ||
    (event.origin && event.origin !== root.origin)
  )
    return;
  event.waitUntil(
    (async () => {
      let ready = false;
      try {
        const c = await caches.open(cacheName);
        const found = await Promise.all([...allowed].map((k) => c.match(absolute(k))));
        ready = found.every((r) => r?.headers.get('X-LegalHub-Public-Study') === pack.revision);
        if (!ready) {
          await Promise.all([...allowed].map((k) => c.put(absolute(k), built(k))));
          ready = true;
        }
      } catch {}
      event.ports[0].postMessage({
        type: 'LH_STUDY_STATUS',
        reading: 1,
        ready,
        revision: pack.revision,
      });
    })(),
  );
});
