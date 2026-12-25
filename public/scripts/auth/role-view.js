/* Display permission only. The database and each mutation endpoint still authorize their own work.
   Nothing in this observer is persisted, accepted from a URL or inferred from the previous page. */
(() => {
  'use strict';
  function watch({ change, deny = () => {}, privatePage = false }) {
    const client = typeof supabaseClient === 'undefined' ? null : supabaseClient;
    let epoch = 0,
      shown,
      observed,
      deadline,
      watching = false,
      pending = false,
      away = false;
    const display = (id) => {
      if (shown === id) return;
      shown = id;
      change(id);
    };
    function pause() {
      ++epoch;
      pending = false;
      clearTimeout(deadline);
      display(null);
    }
    function reject() {
      pause();
      deny();
    }
    const available = () => !away && !document.hidden && navigator.onLine !== false;
    async function check() {
      if (pending || !available()) return;
      const ticket = ++epoch,
        current = () => ticket === epoch && available();
      pending = true;
      deadline = setTimeout(() => {
        if (current()) reject();
      }, 10000);
      try {
        const policy = window.LHSession;
        const verified = await policy?.verify(client);
        if (!current()) return;
        if (!verified || !policy.allowed(verified.id)) {
          if (privatePage) policy?.lockSdk(client, policy.read());
          return reject();
        }
        const start = await client.auth.getSession();
        if (!current()) return;
        const id = start.data?.session?.user?.id;
        if (start.error || !id) return reject();
        const who = await client.auth.getUser();
        if (!current()) return;
        const user = who.data?.user;
        if (
          who.error ||
          user?.id !== id ||
          !user.email_confirmed_at ||
          user.deleted_at ||
          Date.parse(user.banned_until) > Date.now()
        )
          return reject();
        const role = await client.rpc('lh_admin_capabilities');
        if (!current()) return;
        if (role.error || role.data?.admin !== true) return reject();
        const end = await client.auth.getSession();
        if (!current()) return;
        if (end.error || end.data?.session?.user?.id !== id) return reject();
        if (!policy.allowed(id) || policy.read()?.nonce !== verified.nonce) return reject();
        observed = id;
        if (privatePage && !watching) {
          watching = true;
          window.LHSession.watch(
            verified,
            () => false,
            () => {
              policy.lockSdk(client, verified);
              reject();
            },
          );
        }
        display(id);
      } catch {
        if (current()) reject();
      } finally {
        if (ticket === epoch) {
          clearTimeout(deadline);
          pending = false;
        }
      }
    }
    window.addEventListener('lh:session-change', () => {
      if (shown && !window.LHSession?.allowed(shown)) reject();
    });
    display(null);
    if (!client) {
      reject();
      return;
    }
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        observed = null;
        reject();
        return;
      }
      if (!['SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED'].includes(event)) return;
      const id = session?.user?.id || null;
      if (!id) {
        reject();
        return;
      }
      if (id === observed && event !== 'USER_UPDATED') return;
      const switched = observed && observed !== id;
      observed = id;
      pause();
      if (switched && privatePage) {
        deny();
        return;
      }
      setTimeout(check, 0); // Never re-enter the SDK from its auth callback.
    });
    document.addEventListener('lh:role-check', () => {
      pause();
      void check();
    });
    window.addEventListener('pagehide', () => {
      away = true;
      pause();
    });
    window.addEventListener('pageshow', (event) => {
      away = false;
      if (event.persisted) void check();
    });
    window.addEventListener('offline', pause);
    window.addEventListener('online', check);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', () => (document.hidden ? pause() : void check()));
    setInterval(check, 60000);
    if (navigator.onLine === false && privatePage) reject();
    else void check();
  }
  window.LHRoleView = Object.freeze({ watch });
})();
