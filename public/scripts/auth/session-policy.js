/* LegalHub's automatic sign-out preference, per installation and account. This is not an
 * Auth token. Only an interactive online sign-in (or a checked legacy session) starts a clock. */
(() => {
  'use strict';
  if (window.LHSession) return;
  const root = new URL('../../', document.currentScript.src),
    ns = 'legalhub:session:v2:' + root.pathname + ':',
    key = ns + 'current',
    DAY = 86400000,
    modes = ['manual', '3', '30'],
    uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const time = (n) => Number.isSafeInteger(n) && n > 0;
  const read = () => {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v && uuid.test(v.id) && uuid.test(v.nonce) && time(v.at) && time(v.checked) && v.at <= v.checked
        ? v
        : null;
    } catch {
      return null;
    }
  };
  function mode(id) {
    try {
      const v = localStorage.getItem(ns + 'mode:' + id);
      return v === null ? '30' : modes.includes(v) ? v : null;
    } catch {
      return null;
    }
  }
  function bounds(s, offline, now = Date.now()) {
    const m = s && mode(s.id);
    if (!m || !time(now) || now < s.checked || (s.unlocked && (!time(s.unlocked) || now < s.unlocked)))
      return 0;
    // A positive online identity check extends the off-network limit, never the fixed login period.
    const cap = s.checked + 30 * DAY;
    const start = offline ? Math.max(s.at, s.unlocked || 0) : s.at;
    return Math.min(cap, m === 'manual' ? Infinity : start + Number(m) * DAY);
  }
  const allowed = (id, offline = false) => {
    const s = read();
    return !!id && s?.id === id && Date.now() < bounds(s, offline);
  };
  const notify = () => window.dispatchEvent(new Event('lh:session-change'));
  const store = (v) => localStorage.setItem(key, JSON.stringify(v));
  function begin(id, at = Date.now()) {
    if (!uuid.test(id) || !time(at) || at > Date.now()) throw Error('A verified sign-in is required.');
    const s = { id, at, checked: Date.now(), nonce: crypto.randomUUID() };
    store(s);
    localStorage.setItem('legalhub_login_time', String(at));
    notify();
    return s;
  }
  function end(expected) {
    if (expected && read()?.nonce !== expected) return;
    localStorage.removeItem(key);
    localStorage.removeItem('legalhub_login_time');
    notify();
  }
  const offlinePage = () =>
    document.documentElement.hasAttribute('data-device-read') || navigator.onLine === false;
  let checking = null;
  async function verify(client) {
    if (!client?.auth || offlinePage()) return null;
    if (checking) return checking;
    checking = (async () => {
      const entry = read(),
        legacy = localStorage.getItem('legalhub_login_time');
      const first = await client.auth.getSession(),
        id = first.data?.session?.user?.id;
      if (entry && ((!id && !first.error) || [401, 403].includes(first.error?.status)) && allowed(entry.id))
        end(entry.nonce);
      if (!uuid.test(id) || first.error || (entry && (entry.id !== id || !allowed(id)))) return null;
      // Never revive a 30-day-old installation from a cached/auto-refreshed SDK session.
      const old = Number(legacy);
      if (!entry && (!time(old) || old > Date.now() || Date.now() - old >= 3 * DAY)) return null;
      const r = await client.auth.getUser(),
        u = r.data?.user;
      if (
        r.error ||
        u?.id !== id ||
        !u.email_confirmed_at ||
        u.deleted_at ||
        Date.parse(u.banned_until) > Date.now()
      ) {
        if (entry && ([401, 403].includes(r.error?.status) || (!r.error && u))) end(entry.nonce);
        return null;
      }
      const final = await client.auth.getSession();
      if (final.error || final.data?.session?.user?.id !== id || offlinePage()) return null;
      const current = read();
      if (!entry) {
        if (current || localStorage.getItem('legalhub_login_time') !== legacy)
          return current?.id === id && allowed(id) ? current : null;
        return begin(id, old);
      }
      if (current?.nonce !== entry.nonce || !allowed(id)) return null;
      if (Date.now() - current.checked >= 60000) {
        current.checked = Date.now();
        store(current);
      }
      return current;
    })().finally(() => {
      checking = null;
    });
    return checking;
  }
  function setMode(id, m, nonce) {
    const s = read(),
      off = offlinePage();
    if (!modes.includes(m) || s?.nonce !== nonce || s.id !== id || !allowed(id, off))
      throw Error('Sign in to change this setting.');
    const duration = (x) => (x === 'manual' ? Infinity : Number(x));
    if (off && duration(m) > duration(mode(id))) throw Error('Reconnect to lengthen your session.');
    localStorage.setItem(ns + 'mode:' + id, m);
    notify();
  }
  function lockSdk(client, expected) {
    if (!expected || read()?.nonce !== expected.nonce || allowed(expected.id) || offlinePage()) return;
    // Expiry is not explicit account/device removal. Retain possession-bound unlock and saved files.
    try {
      localStorage.removeItem('legalhub_login_time');
      void client?.auth.signOut({ scope: 'local' }).catch(() => {});
    } catch {}
  }
  function watch(s, off, denied) {
    let timer,
      ended = false;
    const tick = () => {
      clearTimeout(timer);
      if (ended) return;
      const current = read(),
        d = bounds(current, off());
      if (current?.nonce !== s.nonce || !d || Date.now() >= d) {
        ended = true;
        denied();
        return;
      }
      timer = setTimeout(tick, Math.max(1, Math.min(d - Date.now(), 60000)));
    };
    for (const n of ['lh:session-change', 'pageshow', 'focus', 'online', 'offline'])
      addEventListener(n, tick);
    document.addEventListener('visibilitychange', tick);
    tick();
    return () => {
      ended = true;
      clearTimeout(timer);
      for (const n of ['lh:session-change', 'pageshow', 'focus', 'online', 'offline'])
        removeEventListener(n, tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }
  addEventListener('storage', (e) => {
    if (e.key === null || e.key?.startsWith(ns)) notify();
  });
  // Only the enrolled, user-verified platform credential can renew the *local reading* clock.
  const passkey = (id) => ns + 'unlock:' + id;
  const localCredential = (id) => {
    try {
      return JSON.parse(localStorage.getItem(passkey(id)));
    } catch {
      return null;
    }
  };
  const b64 = (b) =>
    btoa(String.fromCharCode(...new Uint8Array(b)))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
  const bytes = (s) =>
    Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  const challenge = () => crypto.getRandomValues(new Uint8Array(32));
  const credentialOK = (resp, ch, type) => {
    const c = JSON.parse(new TextDecoder().decode(resp.clientDataJSON));
    if (c.type !== type || c.challenge !== b64(ch) || c.origin !== location.origin || c.crossOrigin === true)
      throw Error('This device did not confirm the request.');
  };
  async function checkFlags(auth) {
    const a = new Uint8Array(auth),
      rp = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(location.hostname)));
    if (a.length < 37 || (a[32] & 5) !== 5 || !rp.every((x, i) => x === a[i]))
      throw Error('Device verification is required.');
  }
  // WebAuthn ES256 signatures are DER; SubtleCrypto verifies the fixed-width r || s representation.
  function es256(sig) {
    const a = new Uint8Array(sig);
    let i = 2;
    const raw = new Uint8Array(64);
    if (a[0] !== 0x30 || a[1] !== a.length - 2) throw Error('Invalid device response.');
    for (const offset of [0, 32]) {
      if (a[i++] !== 2) throw Error();
      const n = a[i++];
      if (!n || n > 33 || i + n > a.length || a[i] & 128 || (n > 1 && a[i] === 0 && !(a[i + 1] & 128)))
        throw Error();
      const part = a.slice(i + (a[i] === 0 ? 1 : 0), i + n);
      if (part.length > 32) throw Error();
      raw.set(part, offset + 32 - part.length);
      i += n;
    }
    if (i !== a.length) throw Error();
    return raw;
  }
  async function enroll(client) {
    const s = await verify(client);
    if (!s) throw Error('Sign in online on this device first.');
    const ch = challenge(),
      c = await navigator.credentials.create({
        publicKey: {
          challenge: ch,
          rp: { name: 'LegalHub', id: location.hostname },
          user: {
            id: new TextEncoder().encode(s.id),
            name: 'LegalHub reading ' + s.id.slice(-6),
            displayName: 'LegalHub saved reading',
          },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            residentKey: 'discouraged',
          },
          timeout: 60000,
          attestation: 'none',
        },
      });
    credentialOK(c.response, ch, 'webauthn.create');
    await checkFlags(c.response.getAuthenticatorData());
    const pub = c.response.getPublicKey();
    if (
      !pub ||
      c.response.getPublicKeyAlgorithm() !== -7 ||
      !allowed(s.id) ||
      read()?.nonce !== s.nonce ||
      offlinePage()
    )
      throw Error('Offline unlock was not enabled.');
    localStorage.setItem(passkey(s.id), JSON.stringify({ id: c.id, publicKey: b64(pub) }));
    return true;
  }
  async function unlock() {
    const s = read(),
      now = Date.now(),
      k = s && localCredential(s.id);
    if (
      !s ||
      !k ||
      !offlinePage() ||
      now < s.checked ||
      now >= s.checked + 30 * DAY ||
      (s.unlocked && now < s.unlocked)
    )
      throw Error('Sign in online to reopen saved reading. Your files are kept.');
    const ch = challenge(),
      c = await navigator.credentials.get({
        publicKey: {
          challenge: ch,
          rpId: location.hostname,
          allowCredentials: [{ type: 'public-key', id: bytes(k.id), transports: ['internal'] }],
          userVerification: 'required',
          timeout: 60000,
        },
      });
    if (c?.id !== k.id) throw Error('Wrong device credential.');
    credentialOK(c.response, ch, 'webauthn.get');
    await checkFlags(c.response.authenticatorData);
    const ad = new Uint8Array(c.response.authenticatorData),
      hash = new Uint8Array(await crypto.subtle.digest('SHA-256', c.response.clientDataJSON)),
      payload = new Uint8Array(ad.length + hash.length);
    payload.set(ad);
    payload.set(hash, ad.length);
    const pub = await crypto.subtle.importKey(
      'spki',
      bytes(k.publicKey),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    if (
      !(await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        pub,
        es256(c.response.signature),
        payload,
      ))
    )
      throw Error('Device verification failed.');
    const v = read(),
      n = Date.now();
    if (v?.nonce !== s.nonce || !offlinePage() || n < now || n >= v.checked + 30 * DAY)
      throw Error('Online sign-in required.');
    store({ ...v, unlocked: n });
    notify();
    return true;
  }
  window.LHSession = Object.freeze({
    root: root.href,
    read,
    mode,
    bounds,
    allowed,
    begin,
    end,
    verify,
    setMode,
    watch,
    lockSdk,
    offlinePage,
    enroll,
    unlock,
    enrolled: (id) => !!localCredential(id),
  });
})();
