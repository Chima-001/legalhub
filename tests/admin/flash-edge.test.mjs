import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flashEndpoint } from '../../supabase/functions/flashcards/handler.mjs';
const id = (n) => 'a0000000-0000-4000-8000-' + String(n).padStart(12, '0');
function lab(opts = {}) {
  const calls = [];
  const env = (k) =>
    ({
      SUPABASE_URL: 'https://project.invalid',
      R2_BUCKET_NAME: 'bucket',
      R2_ACCOUNT_ID: 'account',
      SUPABASE_SERVICE_ROLE_KEY: 'server',
      SUPABASE_ANON_KEY: 'public',
    })[k];
  class Sign {
    async sign(url, init) {
      return new Request(url, init);
    }
  }
  const run = flashEndpoint(
    Sign,
    () => ({ width: opts.width || 800, height: 1000 }),
    env,
    async (r, init) => {
      const path = new URL(r.url || r).pathname;
      if (path === '/auth/v1/user') return Response.json({ id: id(1) });
      if (r instanceof Request) {
        calls.push([r.method, path]);
        return new Response(null, {
          status: r.method === 'DELETE' ? (opts.deleteFail ? 500 : 204) : 200,
        });
      }
      const b = JSON.parse(init.body);
      calls.push([b.p_action || 'view', b]);
      if (path.endsWith('visible')) return Response.json(!opts.deny);
      assert.equal(b.p_actor, id(1));
      if (opts.deny) return Response.json({}, { status: 403 });
      return Response.json(
        { reserve: id(7), queue: [id(8)], ack: true, add: { revision: 1 } }[b.p_action],
      );
    },
  );
  const go = (b) =>
    run(
      new Request('https://edge.invalid', {
        method: 'POST',
        headers: { Authorization: 'Bearer member' },
        body: JSON.stringify(b),
      }),
    );
  return { calls, go };
}
const add = {
  action: 'add',
  course: id(3),
  revision: 0,
  caption: 'Text',
  image: '/9gA/9k=',
  p_actor: id(9),
  key: 'ignored',
};
test('Only a reserved, decoded image is written; atomically publish before retiring old bytes', async () => {
  const l = lab({ deleteFail: true });
  assert.deepEqual(await (await l.go(add)).json(), { revision: 1, cleanupPending: true });
  assert.deepEqual(
    l.calls.map((c) => c[0]),
    ['reserve', 'PUT', 'add', 'queue', 'DELETE'],
  );
  assert.equal(l.calls[2][1].p_bytes, 5);
});
test('Denied, invalid or oversized image never writes R2; read requires current card and asset', async () => {
  for (const opts of [{ deny: true }, { width: 1601 }]) {
    const l = lab(opts);
    assert((await l.go(add)).status >= 400);
    assert(!l.calls.some((c) => c[0] === 'PUT'));
  }
  const l = lab();
  assert.equal((await l.go({ ...add, image: 'abc' })).status, 400);
  assert.equal((await l.go({ action: 'image', card: id(1), asset: id(2) })).status, 200);
  assert.equal(
    (await lab({ deny: true }).go({ action: 'image', card: id(1), asset: id(2) })).status,
    403,
  );
});
