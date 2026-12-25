// Full removal → Activity receipt with the real Edge entry, actual request signing and 014 SQL. No network permission.
// Substitute only a verified fixture session, HTTP transport and R2 object I/O. No real URL or file.
import assert from 'node:assert/strict';
import { alertFixture, uid } from '../alert-fixture.mjs';
import { sqlFile } from '../release-fixture.mjs';
const db = await alertFixture(),
  origin = 'https://fixture.invalid',
  actor = uid(2);
import { loadEntry } from './load-entry.mjs';
const service = 'fixture-service',
  anon = 'fixture-anon',
  token = 'Bearer fixture-session';
const saved = { serve: Deno.serve, fetch: globalThis.fetch };
const store = new Set(),
  trace = [],
  foreign = [];
let handler,
  afterObject = null,
  loseResult = false;
const feed = async () => {
  await db.as(1);
  return (await db.scalar("select public.lh_admin_activity('material',null,null,50)")).rows;
};
const rowCount = async (n) => {
  await db.as(0);
  return db.scalar('select count(*)::int from public.materials where id=$1', [uid(100 + n)]);
};
const remove = (n) =>
  handler(
    new Request(origin + '/functions/v1/r2-presign', {
      method: 'POST',
      headers: { Authorization: token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reject', materialId: uid(100 + n), key: db.key(n), actor: uid(1) }),
    }),
  ); // Extra body field is NOT the actor.
try {
  await db.db.exec(await sqlFile('013-personal-upload-email.sql'));
  for (const [n, title, status] of [
    [1, 'Withdrawn handout', 'pending'],
    [2, 'Old casebook', 'approved'],
    [3, 'Race fixture', 'pending'],
    [4, 'Lost reply fixture', 'pending'],
  ]) {
    await db.add(n, title, db.key(n), status);
    store.add(db.key(n));
  }
  // Hosted service-role table reads in the handler are simulated with a disposable role, never a real credential.
  await db.db.exec(
    'alter role service_role bypassrls; grant select on public.users,public.materials to service_role',
  );
  for (const [k, v] of Object.entries({
    SUPABASE_URL: origin,
    SUPABASE_ANON_KEY: anon,
    SUPABASE_SERVICE_ROLE_KEY: service,
    R2_ACCOUNT_ID: 'fixture',
    R2_BUCKET_NAME: 'fixture',
    R2_ACCESS_KEY_ID: 'fixture',
    R2_SECRET_ACCESS_KEY: 'fixture',
  }))
    Deno.env.set(k, v);
  Deno.serve = (fn) => {
    handler = fn;
  };
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init),
      u = new URL(req.url),
      h = req.headers;
    if (u.origin === 'https://fixture.fixture.r2.cloudflarestorage.com') {
      assert.equal(req.method, 'DELETE');
      assert.match(h.get('authorization'), /^AWS4-HMAC-SHA256 Credential=fixture\//);
      assert.equal(h.get('apikey'), null);
      const key = decodeURIComponent(u.pathname.slice(1));
      assert(store.has(key));
      trace.push('object');
      store.delete(key);
      if (afterObject) await afterObject();
      return new Response(null, { status: 204 });
    }
    if (u.origin !== origin) {
      foreign.push(u.origin);
      throw Error('Fixture origin required');
    }
    if (
      req.method === 'GET' &&
      u.pathname === '/auth/v1/user' &&
      h.get('apikey') === anon &&
      h.get('authorization') === token
    )
      return Response.json({
        id: actor,
        aud: 'authenticated',
        role: 'authenticated',
        email: 'reader2@example.test',
        user_metadata: {},
        app_metadata: {},
      });
    if (h.get('apikey') !== service || h.get('authorization') !== 'Bearer ' + service)
      throw Error('Unexpected service context');
    await db.service();
    if (req.method === 'GET' && ['/rest/v1/users', '/rest/v1/materials'].includes(u.pathname)) {
      const val = (k) => {
        const v = u.searchParams.get(k);
        assert(v?.startsWith('eq.'));
        return v.slice(3);
      };
      const rows = u.pathname.endsWith('/users')
        ? await db.query('select is_admin from public.users where id=$1', [val('id')])
        : await db.query(
            'select id,storage_path,uploaded_by,status from public.materials where id=$1 and storage_path=$2',
            [val('id'), val('storage_path')],
          );
      return rows.length === 1
        ? Response.json(rows[0])
        : Response.json({ code: 'PGRST116', message: 'No single row' }, { status: 406 });
    }
    if (req.method === 'POST' && u.pathname === '/rest/v1/rpc/lh_checked_material_removal') {
      const a = await req.json();
      assert.equal(a.p_actor, actor);
      trace.push(a.p_finish ? 'finish' : 'prepare');
      try {
        const id = await db.scalar('select public.lh_checked_material_removal($1,$2,$3,$4,$5,$6)', [
          a.p_actor,
          a.p_material,
          a.p_key,
          a.p_uploader,
          a.p_status,
          a.p_finish,
        ]);
        if (loseResult && a.p_finish)
          return Response.json({ message: 'Fixture lost result' }, { status: 400 }); // after commit
        return Response.json(id);
      } catch (e) {
        return Response.json({ code: e.code, message: 'Fixture transaction refused' }, { status: 400 });
      }
    }
    foreign.push(req.method + ' ' + u.pathname);
    throw Error('Unknown fixture path');
  };
  await loadEntry();
  assert.equal((await remove(1)).status, 409);
  assert.deepEqual(trace, ['prepare']);
  assert(store.has(db.key(1)));
  assert.equal(await rowCount(1), 1);
  await db.db.exec(await sqlFile('014-admin-activity.sql'));
  assert.deepEqual(await feed(), []);
  for (const n of [1, 2]) {
    trace.length = 0;
    const r = await remove(n);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { deleted: true });
    assert.deepEqual(trace, ['prepare', 'object', 'finish']);
    assert(!store.has(db.key(n)));
    assert.equal(await rowCount(n), 0);
  }
  const both = await feed();
  assert.deepEqual(
    both.map((r) => [r.action, r.item]),
    [
      ['material.delete', 'Old casebook'],
      ['material.reject', 'Withdrawn handout'],
    ],
  );
  assert(both.every((r) => r.snapshot && r.username === 'Reader 2' && r.email === 'reader2@example.test'));
  afterObject = async () => {
    await db.as(0);
    await db.query('update public.users set is_admin=false where id=$1', [actor]);
  };
  const partial = await remove(3);
  assert.equal(partial.status, 502);
  assert.match((await partial.json()).error, /database completion was not confirmed/);
  assert(!store.has(db.key(3)));
  assert.equal(await rowCount(3), 1);
  assert.deepEqual(await feed(), both);
  afterObject = null;
  await db.as(0);
  await db.query('update public.users set is_admin=true where id=$1', [actor]);
  loseResult = true;
  trace.length = 0;
  const unknown = await remove(4);
  assert.equal(unknown.status, 502);
  assert.notEqual((await unknown.json()).deleted, true);
  assert.deepEqual(trace, ['prepare', 'object', 'finish']);
  assert.equal(await rowCount(4), 0);
  assert(!store.has(db.key(4)));
  assert.deepEqual(
    (await feed()).map((r) => r.item),
    ['Lost reply fixture', 'Old casebook', 'Withdrawn handout'],
  );
  assert.deepEqual(foreign, []);
  console.log(
    'PASS actual signed requests + Edge + SQL round trip: pre-014 refuses before R2; both committed removals have the verified actor and deleted item.',
  );
  console.log(
    'PASS revocation after mock R2 acknowledgement leaves the row and no receipt; a lost reply AFTER commit yields an uncertain client result, exactly one server event, no replay.',
  );
} finally {
  Deno.serve = saved.serve;
  globalThis.fetch = saved.fetch;
  await db.db.close();
}
