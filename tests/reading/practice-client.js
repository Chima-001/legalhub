// Loaded only by the loopback practice server; there are no production credentials or external transports.
(() => {
  const k = 'lh:demo:reader',
    id = (n) => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
  const current = () => Number(localStorage.getItem(k) || 0),
    user = () =>
      current()
        ? {
            id: id(current()),
            email: 'fixture@example.invalid',
            email_confirmed_at: '2026-01-01T00:00:00Z',
            user_metadata: { username: 'Local reader' },
          }
        : null;
  const listeners = [],
    ok = (data) => ({ data, error: null }),
    session = () => (user() ? { user: user() } : null);
  const announce = () => listeners.forEach((fn) => fn(user() ? 'SIGNED_IN' : 'SIGNED_OUT', session()));
  window.practiceChoose = (n) => {
    localStorage.setItem(k, String(n));
    if (n) window.LHSession?.begin(id(n));
    else window.LHSession?.end();
    announce();
  };
  addEventListener('storage', (e) => {
    if (e.key === k) announce();
  });
  const post = async (path, p) => {
    try {
      const r = await fetch('/fixture/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ who: current(), ...p }),
        cache: 'no-store',
      });
      return await r.json();
    } catch {
      return { error: { message: 'Local fixture offline.' } };
    }
  };
  window.supabase = {
    createClient: () => ({
      auth: {
        getSession: async () => ok({ session: session() }),
        getUser: async () => ok({ user: user() }),
        signOut: async () => {
          practiceChoose(0);
          return ok(null);
        },
        onAuthStateChange(fn) {
          listeners.push(fn);
          queueMicrotask(() => fn('INITIAL_SESSION', session()));
          return { data: { subscription: { unsubscribe() {} } } };
        },
      },
      rpc: (name, args = {}) => post('rpc', { name, args }),
      functions: { invoke: (name, { body }) => post('function', { name, body }) },
      from(table) {
        let single = false,
          ids = null;
        const chain = {
          select: () => chain,
          eq: () => chain,
          in(k, v) {
            if (k === 'id') ids = v;
            return chain;
          },
          limit: () => chain,
          order: () => chain,
          single() {
            single = true;
            return exec();
          },
          maybeSingle() {
            single = true;
            return exec();
          },
          then(a, b) {
            return exec().then(a, b);
          },
        };
        const exec = () =>
          table === 'users'
            ? Promise.resolve(
                ok(single ? { ...user(), username: 'Local reader', is_admin: current() === 2 } : []),
              )
            : table === 'materials'
              ? post('inventory', { ids })
              : Promise.resolve(ok([]));
        return chain;
      },
      storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: '' } }) }) },
    }),
  };
})();
