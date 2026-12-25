/* Device-local reader only. The fence is not a session, credential or grant of network access.
   All reads/writes check both the synchronous cross-tab fence and the committed IndexedDB owner.
   Metadata, byte payloads and size checks share one transaction; nothing is evicted to make room. */
(() => {
  'use strict';
  if (window.LHShelf) return;
  const root = new URL('../', document.currentScript.src),
    name = 'legalhub:reader:v1:' + root.pathname,
    marker = name + ':binding';
  const limit = 256 * 1024 * 1024,
    uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
  const error = (s) => new Error(s),
    req = (r) =>
      new Promise((ok, no) => {
        r.onsuccess = () => ok(r.result);
        r.onerror = () => no(r.error);
      });
  const fence = () => {
    try {
      return localStorage.getItem(marker) || '';
    } catch {
      return '';
    }
  };
  const signal = () => window.dispatchEvent(new Event('lh:shelf-change'));
  let pending,
    gone = false;
  addEventListener('pagehide', () => {
    gone = true;
    signal();
  });
  addEventListener('pageshow', (e) => {
    if (e.persisted) gone = false;
  });
  function database() {
    if (!pending)
      pending = new Promise((ok, no) => {
        const r = indexedDB.open(name, 2);
        r.onupgradeneeded = (e) => {
          if (e.oldVersion === 0) {
            for (const k of ['control', 'items', 'files']) r.result.createObjectStore(k);
            return;
          }
          const tx = r.transaction,
            owner = tx.objectStore('control').get('owner');
          owner.onsuccess = () => {
            const id = String(owner.result || '').split('/')[0];
            for (const k of ['files', 'items']) {
              const store = tx.objectStore(k),
                scan = store.openCursor();
              scan.onsuccess = () => {
                const c = scan.result;
                if (!c) return;
                if (typeof c.key === 'string' && uuid.test(id)) {
                  store.put(c.value, [id, c.key]);
                  c.delete();
                }
                c.continue();
              };
            }
          };
        };
        r.onsuccess = () => {
          const db = r.result;
          db.onversionchange = () => {
            db.close();
            pending = null;
            signal();
          };
          ok(db);
        };
        r.onerror = () => no(r.error);
        r.onblocked = () => no(error('Close other LegalHub tabs and retry.'));
      }).catch((e) => {
        pending = null;
        throw e;
      });
    return pending;
  }
  async function transaction(mode, fn) {
    const db = await database(),
      tx = db.transaction(['control', 'items', 'files'], mode);
    const done = new Promise((ok, no) => {
      tx.oncomplete = ok;
      tx.onabort = () => no(tx.error || error('Storage transaction cancelled.'));
      tx.onerror = () => {};
    });
    done.catch(() => {});
    const stores = Object.fromEntries(['control', 'items', 'files'].map((k) => [k, tx.objectStore(k)]));
    try {
      const out = await fn(stores);
      await done;
      return out;
    } catch (e) {
      try {
        tx.abort();
      } catch {}
      throw e;
    }
  }
  addEventListener('beforeunload', () => {
    gone = true;
  });
  function check(t) {
    if (
      gone ||
      !t ||
      t !== fence() ||
      t.split('/')[1] !== window.LHSession?.read()?.nonce ||
      !window.LHSession?.allowed(t.split('/')[0], window.LHSession.offlinePage())
    )
      throw error('The reading account changed.');
  }
  async function bound(t, mode, fn) {
    check(t);
    const value = await transaction(mode, async (s) => {
      if ((await req(s.control.get('owner'))) !== t) throw error('No saved library for this account.');
      check(t);
      return fn(s);
    });
    check(t);
    return value;
  }
  const owner = (t) => t.split('/')[0],
    itemKey = (t, k) => [owner(t), k],
    range = (t) => IDBKeyRange.bound([owner(t)], [owner(t), []]);
  function choose(id) {
    if (!uuid.test(id)) throw error('Unknown reading account.');
    const now = fence();
    const lease = window.LHSession?.read();
    if (lease?.id !== id || !window.LHSession.allowed(id)) throw error('Sign in online first.');
    const t = id + '/' + lease.nonce;
    if (now === t) return now;
    localStorage.setItem(marker, t);
    signal();
    return t;
  }
  async function activate(t) {
    check(t);
    await transaction('readwrite', (s) => {
      check(t);
      s.control.put(t, 'owner');
    });
    check(t);
    return t;
  }
  async function total(s) {
    const known = await req(s.control.get('totalBytes'));
    if (Number.isFinite(known) && known >= 0) return known;
    let sum = 0;
    await new Promise((ok, no) => {
      const scan = s.items.openCursor();
      scan.onerror = () => no(scan.error);
      scan.onsuccess = () => {
        const c = scan.result;
        if (!c) return ok();
        sum += Number(c.value.size) || 0;
        c.continue();
      };
    });
    return sum;
  }
  async function forget(t = fence()) {
    return bound(t, 'readwrite', async (s) => {
      const used = await total(s),
        mine = await req(s.items.getAll(range(t)));
      s.control.put(Math.max(0, used - mine.reduce((n, x) => n + x.size, 0)), 'totalBytes');
      s.items.delete(range(t));
      s.files.delete(range(t));
    });
  }
  const list = (t) => bound(t, 'readonly', (s) => req(s.items.getAll(range(t))));
  const file = (t, k) => bound(t, 'readonly', (s) => req(s.files.get(itemKey(t, k))));
  async function remove(t, k, expected) {
    return bound(t, 'readwrite', async (s) => {
      const v = await req(s.items.get(itemKey(t, k)));
      if (!v || (expected && v.stamp !== expected)) return false;
      s.control.put(Math.max(0, (await total(s)) - v.size), 'totalBytes');
      s.items.delete(itemKey(t, k));
      s.files.delete(itemKey(t, k));
      return true;
    });
  }
  // expected is used by reconciliation so a delayed check cannot resurrect a removed item.
  async function put(t, key, data, blob, expected) {
    if (!key || typeof data.title !== 'string') throw error('Invalid reading item.');
    const now = Date.now(),
      stamp = crypto.randomUUID();
    const metaBytes = new Blob([JSON.stringify(data)]).size;
    return bound(t, 'readwrite', async (s) => {
      const old = await req(s.items.get(itemKey(t, key)));
      if (expected && old?.stamp !== expected) return false;
      const binary = blob === undefined ? old?.binary || 0 : blob?.size || 0;
      const size = metaBytes + binary;
      const used = await total(s),
        after = used - (old?.size || 0) + size;
      if (after > limit && after > used)
        throw error(
          'Saved reading has reached the 256 MiB limit. Remove an item and reopen this one online.',
        );
      s.control.put(after, 'totalBytes');
      if (blob !== undefined) {
        if (blob) s.files.put(blob, itemKey(t, key));
        else s.files.delete(itemKey(t, key));
      }
      s.items.put(
        { ...data, key, binary, size, saved: old?.saved || now, checked: now, stamp },
        itemKey(t, key),
      );
      return true;
    });
  }
  async function launcher() {
    try {
      const reg = await navigator.serviceWorker?.getRegistration(root.href),
        w = reg?.active;
      if (!w || reg.scope !== root.href || w.scriptURL !== new URL('sw.js', root).href) return false;
      return await new Promise((ok) => {
        const c = new MessageChannel();
        const end = (v) => {
          clearTimeout(timer);
          c.port1.close();
          ok(v);
        };
        const timer = setTimeout(() => end(false), 1800);
        c.port1.onmessage = (e) => end(e.data?.reading === 1 && e.data?.ready === true);
        w.postMessage({ type: 'LH_STUDY_STATUS' }, [c.port2]);
      });
    } catch {
      return false;
    }
  }
  addEventListener('storage', (e) => {
    if (e.key === marker || e.key === null) signal();
  });
  window.LHShelf = Object.freeze({
    root: root.href,
    limit,
    fence,
    choose,
    activate,
    forget,
    list,
    file,
    put,
    remove,
    check,
    launcher,
  });
})();

// The offline shell never calls this bridge. Only a real, online auth client may prepare new items.
window.LHAttachReading = function (client) {
  const S = window.LHShelf;
  if (!client?.auth || window.LHReading || !('indexedDB' in window)) return;
  const root = S.root,
    entry = S.fence();
  let observed = null,
    token = '',
    check = null,
    active = false,
    started = false,
    serial = 0,
    syncing = null;
  const notify = (message,tone='warning') => {
    const el = document.getElementById('offline-status');
    if(el){el.textContent=message;globalThis.LHTone?.(el,tone);}
  };
  const fresh = () => window.LHSession?.allowed(observed) === true;
  // Wait for INITIAL_SESSION without calling back into Auth from inside its event lock.
  let first;
  const initial = new Promise((ok) => {
    first = ok;
  });
  async function ticket() {
    try {
      if (!started) await Promise.race([initial, new Promise((ok) => setTimeout(ok, 2500))]);
      if (!observed || !navigator.onLine) return null;
      if (!fresh() && !(await window.LHSession?.verify(client))) return null;
      if (!fresh()) return null;
      if (!token) token = S.choose(observed);
      S.check(token);
      if (active) return token;
      if (!check) {
        const me = observed,
          t = token,
          seq = serial;
        check = (async () => {
          const user = await client.auth.getUser();
          const session = await client.auth.getSession();
          const u = user.data?.user;
          if (
            seq !== serial ||
            user.error ||
            session.error ||
            u?.id !== me ||
            session.data?.session?.user?.id !== me
          )
            return null;
          if (!u.email_confirmed_at || u.deleted_at || Date.parse(u.banned_until) > Date.now()) {
            if (t === S.fence()) window.LHSession?.end(window.LHSession.read()?.nonce);
            return null;
          }
          await S.activate(t);
          if (seq !== serial) return null;
          active = true;
          return t;
        })().finally(() => {
          if (seq === serial) check = null;
        });
      }
      return await check;
    } catch {
      return null;
    }
  }
  async function sync(auto = false) {
    if (syncing) return syncing;
    syncing = (async () => {
      const t = await ticket();
      if (!t) return 'Reconnect and sign in to check for updates. Your saved files are kept.';
      const k = 'legalhub:reading-check:' + new URL(root).pathname + ':' + t,
        now = Date.now();
      const returned = 'legalhub:reconnected:' + new URL(root).pathname;
      if (auto) {
        try {
          const gap = now - Number(sessionStorage.getItem(k));
          if (gap >= 0 && gap < 60000 && sessionStorage.getItem(returned) !== t.split('/')[1])
            return 'Recently checked.';
        } catch {}
      }
      const m = await import(new URL('pwa/reading-sync.mjs', root));
      S.check(t);
      const result = await m.refresh(client, S, t);
      if (!result.includes('could not'))
        try {
          sessionStorage.setItem(k, String(now));
          sessionStorage.removeItem(returned);
        } catch {}
      return result;
    })()
      .catch(() => 'Could not check for updates. Last saved copies are still available.')
      .finally(() => {
        syncing = null;
      });
    return syncing;
  }
  const reset = () => {
    ++serial;
    check = null;
    active = false;
  };
  client.auth.onAuthStateChange((event, session) => {
    const id = session?.user?.id;
    if (!['INITIAL_SESSION', 'SIGNED_IN', 'SIGNED_OUT', 'TOKEN_REFRESHED', 'USER_UPDATED'].includes(event))
      return;
    if (event === 'INITIAL_SESSION' && S.fence() !== entry && !started) {
      started = true;
      first();
      return;
    }
    if (!id || event === 'SIGNED_OUT') {
      window.dispatchEvent(new Event('lh:live-exit'));
      reset();
      observed = null;
      token = '';
    } else if (observed !== id || (event === 'SIGNED_IN' && token !== S.fence() && !S.fence())) {
      reset();
      observed = id;
      try {
        token = fresh() ? S.choose(id) : '';
      } catch {
        token = '';
      }
      setTimeout(() => {
        if (!document.hidden) void sync(true);
      }, 450);
    }
    started = true;
    first();
  });
  addEventListener('lh:shelf-change', () => {
    if (token !== S.fence()) reset();
  });
  addEventListener('online', () => {
    reset();
    void sync();
  });
  async function save(start, key, data, blob) {
    try {
      const t = await start;
      if (!t) return false;
      await S.put(t, key, data, blob);
      return true;
    } catch (e) {
      if (token === S.fence())
        notify(
          e.name === 'QuotaExceededError'
            ? 'Device storage is full. This update was not saved.'
            : e.message || 'Offline storage unavailable.',
        );
      return false;
    }
  }
  window.LHReading = Object.freeze({ ticket, save, sync, notify });
  // Direct visits to a desk/Library should also prepare the static offline reader (HTTPS/localhost).
  if (
    isSecureContext &&
    navigator.serviceWorker &&
    /^pages\/(pdf|semester|legal-method-past)(\.html)?$/.test(
      location.pathname.slice(new URL(root).pathname.length),
    )
  )
    navigator.serviceWorker
      .getRegistration(root)
      .then((reg) => {
        if (!reg || reg.scope !== root)
          return navigator.serviceWorker.register(new URL('sw.js', root), {
            scope: root,
            updateViaCache: 'none',
          });
      })
      .catch(() => notify('Offline launch is unavailable in this browser.'));
};
