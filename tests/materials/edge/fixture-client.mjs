// Strict fetch transport for the bootable release bytes. No network fallback.
import assert from 'node:assert/strict';
export function fixtureTransport(f) {
  return async (input, init) => {
    const req = new Request(input, init),
      u = new URL(req.url),
      h = req.headers;
    if (u.hostname === 'fixture-bucket.fixture-account.r2.cloudflarestorage.com') {
      assert.equal(req.method, 'DELETE');
      assert.equal(decodeURIComponent(u.pathname), '/' + f.key);
      assert.match(h.get('authorization'), /^AWS4-HMAC-SHA256 Credential=fixture-access\//);
      assert.equal(h.get('apikey'), null);
      f.trace.push('object');
      if (f.storeError) return new Response(null, { status: 503 });
      return new Response(null, { status: 204 });
    }
    assert.equal(u.origin, 'https://fixture.invalid');
    if (u.pathname === '/auth/v1/user') {
      assert.equal(req.method, 'GET');
      assert.equal(h.get('apikey'), 'fixture-anon');
      return h.get('authorization') === 'Bearer fixture-session'
        ? Response.json({ id: f.actor })
        : new Response(null, { status: 401 });
    }
    assert.equal(h.get('apikey'), 'fixture-service');
    assert.equal(h.get('authorization'), 'Bearer fixture-service');
    if (req.method === 'GET') {
      assert.equal(h.get('accept'), 'application/vnd.pgrst.object+json');
      if (u.pathname === '/rest/v1/users' && u.searchParams.get('id') === 'eq.' + f.actor)
        return Response.json({ is_admin: f.admin });
      assert.equal(u.pathname, '/rest/v1/materials');
      if (
        u.searchParams.get('storage_path') !== 'eq.' + f.key ||
        (u.searchParams.has('id') && u.searchParams.get('id') !== 'eq.' + f.material)
      )
        return new Response(null, { status: 406 });
      return Response.json({
        id: f.material,
        storage_path: f.key,
        status: f.status,
        uploaded_by: f.uploader,
      });
    }
    assert.equal(req.method, 'POST');
    assert.equal(u.pathname, '/rest/v1/rpc/lh_checked_material_removal');
    const a = await req.json();
    assert.deepEqual(a, {
      p_actor: f.actor,
      p_material: f.material,
      p_key: f.key,
      p_uploader: f.uploader,
      p_status: f.status,
      p_finish: a.p_finish,
    });
    assert.equal(typeof a.p_finish, 'boolean');
    if (!f.admin || f.shared || f.noMigration) return new Response(null, { status: 409 });
    if (!a.p_finish) f.prepared++;
    else {
      assert.equal(f.trace.at(-1), 'object');
      f.trace.push('row');
    }
    return Response.json(a.p_finish && f.zeroRow ? null : f.material);
  };
}
