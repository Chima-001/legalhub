// Deterministic release asset. Nothing is discovered recursively or fetched at build/install time.
// Only these PUBLIC code / shell assets can enter the offline pack. Only static source for reviewed reading pages. Never add runtime responses, SDKs, credentials, account data or PDFs.
'use strict';
const path = require('node:path'),
  fs = require('node:fs'),
  { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../public'),
  list = [
    ['assets/images/auth-balance-compact.webp', 'image/webp'],
    ['pwa/approved-source.mjs', 'application/javascript; charset=utf-8'],
    ['assets/images/Digital transformation in law.jpg', 'image/jpeg'],
    [
      'assets/images/Golden statue of the Lady of Justice on a dark background that symbolizes the ju.jpg',
      'image/jpeg',
    ],
    ['assets/images/Golf.webp', 'image/webp'],
    ['assets/images/auth-balance.webp', 'image/webp'],
    ['assets/images/cloper-logo-light.svg', 'image/svg+xml'],
    ['assets/images/cloper-logo.svg', 'image/svg+xml'],
    ['assets/images/favicon.svg', 'image/svg+xml'],
    ['assets/images/hill.jpeg', 'image/jpeg'],
    ['assets/images/profile-picture2.webp', 'image/webp'],
    ['index.html', 'text/html; charset=utf-8'],
    ['manifest.webmanifest', 'application/manifest+json'],
    ['pages/about.html', 'text/html; charset=utf-8'],
    ['pages/legal-method-past.html', 'text/html; charset=utf-8'],
    ['pages/login.html', 'text/html; charset=utf-8'],
    ['pages/pdf.html', 'text/html; charset=utf-8'],
    ['pages/profile.html', 'text/html; charset=utf-8'],
    ['pages/semester.html', 'text/html; charset=utf-8'],
    ['pwa/lh-192.png', 'image/png'],
    ['pwa/lh-512.png', 'image/png'],
    ['pwa/reader-actions.mjs', 'application/javascript; charset=utf-8'],
    ['pwa/reader.css', 'text/css; charset=utf-8'],
    ['pwa/reading-data.mjs', 'application/javascript; charset=utf-8'],
    ['pwa/register.js', 'application/javascript; charset=utf-8'],
    ['pwa/shelf.js', 'application/javascript; charset=utf-8'],
    ['pwa/study.css', 'text/css; charset=utf-8'],
    ['scripts/about.js', 'application/javascript; charset=utf-8'],
    ['scripts/academic/catalog.mjs', 'application/javascript; charset=utf-8'],
    ['scripts/academic/desk-data.mjs', 'application/javascript; charset=utf-8'],
    ['scripts/academic/desk-nav.mjs', 'application/javascript; charset=utf-8'],
    ['scripts/academic/desk-recents.mjs', 'application/javascript; charset=utf-8'],
    ['scripts/academic/flash-deck.mjs', 'application/javascript; charset=utf-8'],
    ['scripts/academic/home-calendar.js', 'application/javascript; charset=utf-8'],
    ['scripts/academic/profile-level.js', 'application/javascript; charset=utf-8'],
    ['scripts/academic/semester-desk.mjs', 'application/javascript; charset=utf-8'],
    ['scripts/academic/term.js', 'application/javascript; charset=utf-8'],
    ['scripts/auth/account-routes.js', 'application/javascript; charset=utf-8'],
    ['scripts/auth/auth-guard.js', 'application/javascript; charset=utf-8'],
    ['scripts/auth/device-storage.js', 'application/javascript; charset=utf-8'],
    ['scripts/auth/profile-session.js', 'application/javascript; charset=utf-8'],
    ['scripts/auth/role-view.js', 'application/javascript; charset=utf-8'],
    ['scripts/auth/session-policy.js', 'application/javascript; charset=utf-8'],
    ['scripts/auth/supabase-client.js', 'application/javascript; charset=utf-8'],
    ['scripts/avatar.js', 'application/javascript; charset=utf-8'],
    ['scripts/dashboard.js', 'application/javascript; charset=utf-8'],
    ['scripts/flash-receipt.js', 'application/javascript; charset=utf-8'],
    ['scripts/legal-method.js', 'application/javascript; charset=utf-8'],
    ['scripts/password-visibility.js', 'application/javascript; charset=utf-8'],
    ['scripts/pdfs.js', 'application/javascript; charset=utf-8'],
    ['study/index.html', 'text/html; charset=utf-8'],
    ['styles/about.css', 'text/css; charset=utf-8'],
    ['styles/auth-layout.css', 'text/css; charset=utf-8'],
    ['styles/dark-theme.css', 'text/css; charset=utf-8'],
    ['styles/feedback.css', 'text/css; charset=utf-8'],
    ['styles/flashcards.css', 'text/css; charset=utf-8'],
    ['styles/home.css', 'text/css; charset=utf-8'],
    ['styles/legal-method.css', 'text/css; charset=utf-8'],
    ['styles/level-dashboard.css', 'text/css; charset=utf-8'],
    ['styles/main.css', 'text/css; charset=utf-8'],
    ['styles/output.css', 'text/css; charset=utf-8'],
    ['styles/password-visibility.css', 'text/css; charset=utf-8'],
    ['styles/pdf-library.css', 'text/css; charset=utf-8'],
    ['styles/session-choice.css', 'text/css; charset=utf-8'],
  ];
const entries = list.map(([key, type]) => {
  let b = fs.readFileSync(path.join(root, key));
  const binary = /^image\/(?:png|webp|jpeg)$/.test(type);
  if (!binary) b = Buffer.from(b.toString('utf8').replace(/\r\n/g, '\n'));
  const body = b.toString(binary ? 'base64' : 'utf8');
  const scripts = type.startsWith('text/html')
    ? [...body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
        .filter((m) => !m[1].includes('src=') && m[2].trim())
        .map((m) => "'sha256-" + createHash('sha256').update(m[2]).digest('base64') + "'")
    : [];
  return { key, type, binary, body, ...(scripts.length ? { scripts } : {}) };
});
const data = JSON.stringify(entries),
  revision = createHash('sha256').update(data).digest('hex').slice(0, 20);
const out =
  '// Generated from the public reading shells and assets only. Run node tools/build-public-study.cjs after editing them.\nself.LH_PUBLIC_STUDY = ' +
  JSON.stringify({ revision, entries }) +
  ';\n';
const dest = path.join(root, 'pwa/public-pack.js');
if (process.argv[2] === '--check') {
  if (fs.readFileSync(dest, 'utf8').replace(/\r\n/g, '\n') !== out) {
    console.error('Public pack differs from source; regenerate and review it.');
    process.exitCode = 1;
  } else console.log(`Public study pack ${revision}: ${entries.length} public assets match.`);
} else if (process.argv.length === 2) {
  fs.writeFileSync(dest, out);
  console.log(`Built public study pack ${revision}.`);
} else {
  console.error('Use no flag to build, or --check to verify.');
  process.exitCode = 1;
}
