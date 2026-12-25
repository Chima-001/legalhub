const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  vm = require('node:vm'),
  fs = require('node:fs'),
  path = require('node:path'),
  { webcrypto } = require('node:crypto');
const code = fs.readFileSync(path.join(__dirname, '../../public/scripts/auth/session-policy.js'), 'utf8'),
  day = 86400000,
  uid = (n) => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
function fixture(mount = '/public/', storage = new Map()) {
  const f = { now: 1850000000000, offline: false, id: uid(1), err: false, checks: 0 },
    win = new EventTarget(),
    doc = new EventTarget(),
    nav = {
      get onLine() {
        return !f.offline;
      },
    };
  doc.currentScript = { src: 'https://example.test' + mount + 'scripts/auth/session-policy.js' };
  doc.documentElement = { hasAttribute: () => false };
  class Clock extends Date {
    static now() {
      return f.now;
    }
  }
  vm.runInNewContext(code, {
    URL,
    window: win,
    document: doc,
    navigator: nav,
    Event,
    Date: Clock,
    crypto: webcrypto,
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
    addEventListener: win.addEventListener.bind(win),
    removeEventListener: win.removeEventListener.bind(win),
    setTimeout,
    clearTimeout,
  });
  const client = {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: f.id } } } }),
      getUser: async () => {
        f.checks++;
        return f.err
          ? { error: { status: f.err } }
          : { data: { user: { id: f.id, email_confirmed_at: 'valid' } } };
      },
    },
  };
  return Object.assign(f, { P: win.LHSession, client, storage, doc, win });
}
test('Default = 30; 3 and 30 are absolute from login, inclusive deadline online and offline', async () => {
  for (const mode of ['3', '30']) {
    const f = fixture(),
      p = f.P,
      s = p.begin(f.id);
    assert.equal(p.mode(f.id), '30');
    p.setMode(f.id, mode, s.nonce);
    f.now += +mode * day - 1;
    const a = await p.verify(f.client);
    assert.equal(a.at, s.at);
    assert(p.allowed(f.id));
    assert(p.allowed(f.id, true));
    f.now++;
    assert(!p.allowed(f.id));
    assert(!p.allowed(f.id, true));
    assert.equal(await p.verify(f.client), null);
    assert.throws(() => p.setMode(f.id, 'manual', s.nonce));
  }
});
test('Manual session continues online with real account checks; 30 whole days unverified forces interactive sign-in', async () => {
  const f = fixture(),
    p = f.P,
    s = p.begin(f.id);
  p.setMode(f.id, 'manual', s.nonce);
  for (let i = 0; i < 10; i++) {
    f.now += 10 * day;
    assert((await p.verify(f.client)).at === s.at);
  }
  assert.equal(f.checks, 10);
  f.offline = true;
  const checked = p.read().checked;
  f.now += 30 * day - 1;
  assert(p.allowed(f.id, true));
  assert.equal(await p.verify(f.client), null);
  assert.equal(p.read().checked, checked);
  f.now++;
  assert(!p.allowed(f.id, true));
  f.offline = false;
  assert.equal(await p.verify(f.client), null);
  p.begin(f.id);
  assert(p.allowed(f.id));
  assert.equal(p.mode(f.id), 'manual');
});
test('Switch/reload/explicit logout do not transfer duration; invalid/missing/clock rollback fails closed', async () => {
  const f = fixture(),
    p = f.P,
    s = p.begin(f.id);
  p.setMode(f.id, '3', s.nonce);
  assert.equal(fixture('/public/', f.storage).P.read().at, s.at);
  assert.equal(fixture('/', f.storage).P.read(), null);
  p.begin(uid(2));
  assert(!p.allowed(f.id));
  assert.equal(p.mode(uid(2)), '30');
  assert.throws(() => p.setMode(f.id, 'manual', s.nonce));
  p.end();
  assert(!p.allowed(uid(2)));
  const b = p.begin(f.id);
  assert.equal(p.mode(f.id), '3');
  f.now -= 1000;
  assert(!p.allowed(f.id, true));
  f.now += 1000;
  f.offline = true;
  assert.throws(() => p.setMode(f.id, '30', b.nonce));
  f.storage.set('legalhub:session:v2:/public/:mode:' + f.id, 'garbage');
  assert(!p.allowed(f.id, true));
});
test('Failed network checks do not renew or erase reading metadata; confirmed revocation locks the lease', async () => {
  const f = fixture(),
    p = f.P,
    s = p.begin(f.id);
  f.now += day;
  f.err = 503;
  assert.equal(await p.verify(f.client), null);
  assert.equal(p.read().checked, s.checked);
  f.err = 403;
  assert.equal(await p.verify(f.client), null);
  assert.equal(p.read(), null);
});
test('Legacy migration requires a live verified identity and the original unexpired login timestamp', async () => {
  const f = fixture();
  f.storage.set('legalhub_login_time', String(f.now - 3 * day));
  assert.equal(await f.P.verify(f.client), null);
  f.storage.set('legalhub_login_time', String(f.now - day));
  f.err = 503;
  assert.equal(await f.P.verify(f.client), null);
  f.err = false;
  const s = await f.P.verify(f.client);
  assert.equal(s.at, f.now - day);
  assert.equal(f.P.mode(f.id), '30');
});

test('Protected SDK calls require a current local session; expiry or device mode never sends a mutation', async () => {
  const f = fixture(),
    p = f.P,
    sent = [];
  let gate, project;
  const init = fs.readFileSync(path.join(__dirname, '../../public/scripts/auth/supabase-client.js'), 'utf8');
  vm.runInNewContext(init, {
    URL,
    Response,
    location: {
      href: 'https://fixture.test/public/pages/materials.html',
      pathname: '/public/pages/materials.html',
    },
    document: { currentScript: { hasAttribute: () => false } },
    window: {
      LHSession: p,
      supabase: {
        createClient(url, key, options) {
          project = url;
          gate = options.global.fetch;
          return f.client;
        },
      },
    },
    fetch: async (url, opts) => {
      sent.push([url, opts?.method]);
      return new Response('{}');
    },
  });
  const endpoint = project + '/rest/v1/rpc/fixture_noop';
  const s = p.begin(f.id);
  p.setMode(f.id, '3', s.nonce);
  assert.equal((await gate(endpoint, { method: 'POST' })).status, 200);
  f.now += 3 * day;
  assert.equal((await gate(endpoint, { method: 'POST' })).status, 401);
  assert.equal(sent.length, 1);
  p.begin(f.id);
  f.offline = true;
  assert.equal((await gate(endpoint, { method: 'POST' })).status, 401);
  assert.equal(sent.length, 1);
});
