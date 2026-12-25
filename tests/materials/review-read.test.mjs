import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewMaterial } from '../../public/scripts/materials/review.mjs';
const row = {
  id: 'selected',
  status: 'pending',
  material_name: 'Notes <one>',
  file_name: 'one.pdf',
  storage_path: 'materials/u/one.pdf',
  level: '200L',
  semester: 'first',
  course: 'Law',
};
function fixture(flags = {}) {
  const state = { ...row, ...flags.start };
  const events = [];
  let n = 0;
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: flags.switch && ++n > 1 ? 'other' : 'admin' } } }) },
    rpc(name, args) {
      assert.equal(name, 'lh_course_list');
      assert.deepEqual(args, {
        p_level: '300L',
        p_semester: flags.allTerms ? null : 'first',
        p_include_archived: false,
      });
      return Promise.resolve({ data: flags.catalog || [], error: flags.catalogError || null });
    },
    functions: {
      invoke: async (name, { body }) => {
        events.push(['edge', name, body]);
        return flags.edgeFailure ? { data: null, error: {} } : { data: { deleted: true } };
      },
    },
    from(table) {
      const filters = {};
      let edit, columns;
      return {
        select(c) {
          columns = c;
          return this;
        },
        update(v) {
          edit = v;
          return this;
        },
        eq(k, v) {
          filters[k] = v;
          return this;
        },
        is(k, v) {
          filters[k] = v;
          return this;
        },
        async maybeSingle() {
          if (table === 'users') return { data: { id: 'admin', is_admin: !flags.revoked } };
          if (!edit) return { data: flags.missing ? null : { ...state, uploaded_by: 'u', ...flags.drift } };
          events.push(['update', edit, filters]);
          return {
            data: flags.zero
              ? null
              : columns === 'id' || flags.partial
                ? { id: row.id }
                : { ...state, ...edit },
          };
        },
        async limit() {
          return { data: flags.shared ? [row, { id: 'other' }] : [row] };
        },
      };
    },
  };
  return {
    client,
    events,
    run: (action, ok = true, values) =>
      reviewMaterial(client, { actor: 'admin', item: state, action, values }, async (o) => {
        assert(o.details);
        return ok;
      }),
  };
}
for (const [name, action, start] of [
  ['approve', 'approve', {}],
  ['pending rejection', 'reject', {}],
  ['approved Library deletion', 'delete', { status: 'approved' }],
])
  test(name + ' uses Yes/No and the existing contract', async () => {
    const f = fixture({ start });
    assert.equal(await f.run(action, false), false);
    assert.deepEqual(f.events, []);
    assert.equal(await f.run(action), true);
    if (action === 'approve') {
      assert.deepEqual(f.events[0], ['update', { status: 'approved' }, { ...row }]);
    } else
      assert.deepEqual(f.events, [
        ['edge', 'r2-presign', { action: 'reject', key: row.storage_path, materialId: row.id }],
      ]);
  });
for (const [flag, expected] of [
  [{ revoked: true }, /administrator/],
  [{ drift: { status: 'approved' } }, /changed/],
  [{ shared: true }, /unique PDF/],
  [{ drift: { uploaded_by: 'other-uploader' } }, /file path/],
  [{ switch: true }, /account changed/],
])
  test('no destructive call on ' + Object.keys(flag)[0], async () => {
    const f = fixture(flag);
    await assert.rejects(f.run('reject'), expected);
    assert.deepEqual(f.events, []);
  });
test('uncertain removal and zero-row update never report success or send a second request', async () => {
  const r = fixture({ edgeFailure: true });
  await assert.rejects(r.run('reject'), /not confirmed/);
  assert.equal(r.events.length, 1);
  const a = fixture({ zero: true });
  await assert.rejects(a.run('approve'), /not confirmed/);
  assert.equal(a.events.length, 1);
});
test('edit sends only four display fields and keeps the status pending', async () => {
  const f = fixture();
  const v = {
    material_name: 'Revised',
    level: '200L',
    semester: 'first',
    course: 'Law',
    status: 'approved',
    storage_path: 'no',
  };
  assert.equal(await f.run('edit', true, v), true);
  assert.deepEqual(f.events[0][1], {
    material_name: 'Revised',
    level: '200L',
    semester: 'first',
    course: 'Law',
  });
});

test('approved edit is distinct from pending edit; accepts only reviewed metadata, returns the confirmed row', async () => {
  const current = { ...row, status: 'approved' };
  const values = { material_name: '  Library revision  ', status: 'pending', storage_path: 'ignored' };
  const f = fixture({ start: current });
  assert.equal(await f.run('editApproved', false, values), false);
  assert.deepEqual(f.events, []);
  assert.deepEqual(await f.run('editApproved', true, values), {
    ...current,
    material_name: 'Library revision',
  });
  assert.deepEqual(f.events, [['update', { material_name: 'Library revision' }, current]]);
  await assert.rejects(f.run('edit', true, values), /current material/);
  await assert.rejects(fixture().run('editApproved', true, values), /current material/);
});

test('an approved title-only change preserves uncatalogued/null placement; no-op and invalid filing are refused', async () => {
  const current = { ...row, status: 'approved', course: 'Earlier course', level: null, semester: null };
  const f = fixture({ start: current });
  for (const v of [
    {},
    { material_name: current.material_name },
    { material_name: ' ' },
    { level: '200L' },
    { level: 'relevant', semester: 'second', course: 'Law' },
  ]) {
    await assert.rejects(f.run('editApproved', true, v));
  }
  assert.deepEqual(f.events, []);
  const updated = await f.run('editApproved', true, { material_name: 'Kept placement' });
  assert.deepEqual(updated, { ...current, material_name: 'Kept placement' });
  assert.deepEqual(f.events, [['update', { material_name: 'Kept placement' }, current]]);
});

test('approved edit refuses account/role changes, stale rows, incomplete write receipts and lost visibility', async () => {
  const item = { ...row, status: 'approved' },
    values = { material_name: 'New title' };
  for (const [flag, re, count] of [
    [{ switch: true }, /account changed/, 0],
    [{ revoked: true }, /administrator/, 0],
    [{ drift: { status: 'pending' } }, /changed/, 0],
    [{ drift: { storage_path: 'different' } }, /changed/, 0],
    [{ zero: true }, /not confirmed/, 1],
    [{ partial: true }, /not confirmed/, 1],
  ]) {
    const f = fixture({ start: item, ...flag });
    await assert.rejects(f.run('editApproved', true, values), re);
    assert.equal(f.events.length, count);
    assert(f.events.every((e) => e[0] === 'update'));
  }
  const f = fixture({ start: item });
  let visible = true;
  assert.equal(
    await reviewMaterial(
      f.client,
      { actor: 'admin', item, action: 'editApproved', values, visible: () => visible },
      async () => {
        visible = false;
        return true;
      },
    ),
    false,
  );
  assert.deepEqual(f.events, []);
});

test('a new academic placement must still resolve to one published course in the selected scope', async () => {
  const start = { ...row, status: 'approved' },
    proposed = { level: '300L', semester: 'first', course: 'Advocacy' };
  const listing = {
    id: 'a0000000-0000-4000-8000-000000000001',
    level: '300L',
    semester: 'first',
    slug: 'advocacy',
    name: 'Trial Practice',
    code: '',
    key: 'Advocacy',
    curriculum_id: null,
    curriculum_name: null,
    archived: false,
    revision: 2,
  };
  for (const flags of [
    { catalog: [] },
    { catalogError: Error('Catalogue unavailable') },
    {
      allTerms: true,
      catalog: [listing, { ...listing, id: 'a0000000-0000-4000-8000-000000000002', semester: 'second' }],
    },
  ]) {
    const f = fixture({ start, ...flags });
    await assert.rejects(
      f.run('editApproved', true, { ...proposed, semester: flags.allTerms ? 'all' : 'first' }),
    );
    assert.deepEqual(f.events, []);
  }
  const f = fixture({ start, catalog: [listing] });
  assert.deepEqual(await f.run('editApproved', true, proposed), { ...start, ...proposed });
  assert.deepEqual(f.events, [['update', { level: '300L', course: 'Advocacy' }, start]]);
  const general = { level: 'relevant', semester: 'all', course: 'relevant materials' };
  const g = fixture({ start });
  assert.deepEqual(await g.run('editApproved', true, general), { ...start, ...general });
  assert.deepEqual(g.events, [['update', general, start]]);
});
