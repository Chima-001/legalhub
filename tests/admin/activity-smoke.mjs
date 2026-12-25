// Disposable PostgreSQL, verified fixture identities, no hosted API, storage object, or email.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alertFixture, uid } from '../materials/alert-fixture.mjs';
import { sqlFile } from '../materials/release-fixture.mjs';
const f = await alertFixture(),
  { db, as, query, scalar, add, key, service } = f;
const migration = await sqlFile('014-admin-activity.sql');
const check = (name) => readFile(new URL('../../database/checks/' + name, import.meta.url), 'utf8');
const activityStatus = await check('admin-activity-status.sql'),
  materialsStatus = await check('material-review-status.sql');
const actor = uid(2),
  member = uid(3);
const read = (group = null, at = null, id = null, size = 20) =>
  scalar('select public.lh_admin_activity($1,$2,$3,$4)', [group, at, id, size]);
const denied = (fn) => assert.rejects(fn, (e) => e.code === '42501');
const curr = (op, id, rev, name, phrase) =>
  scalar("select public.lh_write_curriculum($1,$2,$3,$4,$5,'',$6)", [actor, op, id, rev, name, phrase]);
const course = (op, id, rev, cur, name, phrase) =>
  scalar("select public.lh_write_course($1,$2,$3,$4,'300L','first',$5,1,$6,'',$7)", [
    actor,
    op,
    id,
    rev,
    cur,
    name,
    phrase,
  ]);
const cal = (rev, end, phrase) =>
  scalar("select public.save_academic_calendar(2026,1,'2026-11-01','2027-02-01',$1,$2,$3)", [end, rev, phrase]);
const remove = (n, state, finish, who = actor) =>
  scalar('select public.lh_checked_material_removal($1,$2,$3,$4,$5,$6)', [
    who,
    uid(100 + n),
    key(n),
    member,
    state,
    finish,
  ]);
const events = async (g) => (await read(g, null, null, 50)).rows;
try {
  await db.exec(await sqlFile('013-personal-upload-email.sql'));
  await as(2);
  const legacy = await curr('add', null, 0, 'Earlier programme', 'i add Earlier programme');
  await as(0);
  // A future-looking legacy timestamp still must not cross the activation boundary.
  await query("update legalhub_console.changes set at=timestamptz '2099-01-01' where subject_id=$1", [legacy]);
  await add(1, 'Reading pack');
  await add(2, 'Withdrawn draft');
  const before = await query(
    'select id,at,actor_id,subject_id,action from legalhub_console.changes order by at,id',
  );
  assert.equal(before.length, 1);
  assert.match(await scalar(activityStatus), /STOP/);
  await db.exec(migration);
  assert.equal(await scalar(activityStatus), 'ADMIN ACTIVITY SQL READY');
  assert.equal(await scalar(materialsStatus), 'MATERIALS YES/NO DATABASE READY');
  assert.deepEqual(
    await query('select id,at,actor_id,subject_id,action from legalhub_console.changes order by at,id'),
    before,
  );
  await assert.rejects(db.exec(migration), /no existing 014/);
  await db.exec('ROLLBACK');
  await as(2);
  assert.deepEqual(await read(), { viewer: actor, rows: [], more: false }, 'first activation starts empty');
  for (const g of ['material', 'calendar', 'curriculum', 'course', 'admin', 'upload_email'])
    assert.deepEqual(await read(g, null, null, 1), { viewer: actor, rows: [], more: false });
  await db.exec('BEGIN');
  await read();
  assert.deepEqual(JSON.parse(await scalar("select current_setting('response.headers',true)")), [
    { 'Cache-Control': 'private, no-store' },
  ]);
  await db.exec('COMMIT');
  assert.deepEqual(await events('material'), []); // Pre-existing records are not invented history.
  for (const [n, role] of [
    [0, 'anon'],
    [0, 'authenticated'],
    [3, 'authenticated'],
  ]) {
    await as(n, role);
    await denied(read());
  }
  await as(2);
  await denied(query('select * from legalhub_console.changes'));
  await denied(remove(2, 'pending', true));
  await as(3);
  await denied(
    query("insert into legalhub_console.changes(actor_id,subject_id,action) values($1,$2,'material.approve')", [
      actor,
      member,
    ]),
  );
  await as(0);
  assert.equal(
    await scalar(
      "select has_function_privilege('service_role','public.lh_admin_activity(text,timestamptz,uuid,integer)','execute')",
    ),
    false,
  );
  console.log(
    'PASS fresh activation: pre-existing internal entry preserved but excluded from every feed/filter; non-admin, anonymous and raw ledger access denied.',
  );

  await as(2);
  await cal(0, '2027-02-14', 'i publish 2026/2027 first semester');
  assert.deepEqual(
    (await events()).map((r) => r.action),
    ['calendar.publish'],
    'first new action only',
  );
  await cal(1, '2027-02-15', 'i update 2026/2027 first semester');
  await assert.rejects(cal(1, '2027-02-16', 'i update 2026/2027 first semester'));
  assert.deepEqual(
    (await events('calendar')).map((x) => [x.action, x.item, x.item_id]),
    [
      ['calendar.update', '2026/2027 · First semester · revision 2', null],
      ['calendar.publish', '2026/2027 · First semester · revision 1', null],
    ],
  );
  await curr('edit', legacy, 1, 'Revised programme', 'i edit Earlier programme');
  const existing = await events('curriculum');
  assert.deepEqual(
    existing.map((r) => [r.action, r.item, r.item_id]),
    [['curriculum.edit', 'Revised programme', legacy]],
  );
  assert.deepEqual((await read('curriculum', existing[0].at, existing[0].id, 1)).rows, []);
  const cur = await curr('add', null, 0, 'Core readings', 'i add Core readings');
  const id = await course('add', null, 0, cur, 'Practice', 'i add Practice');
  await course('edit', id, 1, cur, 'Advocacy', 'i edit Practice');
  await assert.rejects(course('edit', id, 1, cur, 'Not saved', 'i edit Practice'));
  await course('archive', id, 2, cur, '', 'i archive Advocacy');
  await course('restore', id, 3, cur, '', 'i restore Advocacy');
  await course('delete', id, 4, cur, '', 'i delete Advocacy');
  const c = await events('course');
  assert.deepEqual(
    c.map((x) => x.action),
    ['course.delete', 'course.restore', 'course.archive', 'course.edit', 'course.add'],
  );
  assert.equal(c[0].item, 'Advocacy · 300L / first semester');
  assert.equal(c[4].item, 'Practice · 300L / first semester');
  assert(c.every((x) => x.item_id === id));
  await curr('edit', cur, 1, 'Moot programme', 'i edit Core readings');
  await curr('delete', cur, 2, '', 'i delete Moot programme');
  assert.equal((await events('curriculum'))[0].item, 'Moot programme');
  console.log(
    'PASS calendar publish/update and catalogue lifecycle; exactly one receipt per commit, including names of deleted items; stale saves produce none.',
  );

  const update = (sql) =>
    query('update public.materials set ' + sql + " where id=$1 and status='pending' returning id", [uid(101)]);
  await update('material_name=material_name');
  await as(3);
  assert.equal((await update("status='approved'")).length, 0);
  await as(2);
  await db.exec('begin');
  await update("material_name='Not committed'");
  await db.exec('rollback');
  assert.equal((await events('material')).length, 0);
  await update("material_name='Evidence <Guide>'");
  await update("status='approved'");
  await update("status='approved'");
  const m = await events('material');
  assert.deepEqual(
    m.map((x) => x.action),
    ['material.approve', 'material.edit'],
  );
  assert(m.every((x) => x.item === 'Evidence <Guide>' && x.snapshot && x.username === 'Reader 2'));
  await service();
  assert.equal(await remove(2, 'pending', false), uid(102));
  await as(0);
  await query('update public.users set is_admin=false where id=$1', [actor]);
  await service();
  await denied(remove(2, 'pending', true));
  await as(0);
  assert.equal(await scalar('select count(*)::int from public.materials where id=$1', [uid(102)]), 1);
  await query('update public.users set is_admin=true where id=$1', [actor]);
  await add(3, 'Shared reference', key(2));
  await service();
  await assert.rejects(remove(2, 'pending', false));
  await assert.rejects(remove(2, 'pending', true));
  await as(0);
  await query('delete from public.materials where id=$1', [uid(103)]);
  await as(2);
  assert.equal((await events('material')).length, 2);
  await service();
  await assert.rejects(remove(1, 'pending', true));
  await denied(remove(1, 'approved', true, member));
  await db.exec('begin');
  await remove(2, 'pending', true);
  await db.exec('rollback');
  await as(2);
  assert.equal((await events('material')).length, 2);
  await service();
  assert.equal(await remove(2, 'pending', true), uid(102));
  assert.equal(await remove(1, 'approved', true), uid(101));
  await assert.rejects(remove(2, 'pending', true));
  await as(2);
  assert.deepEqual(
    (await events('material')).map((x) => [x.action, x.item]),
    [
      ['material.delete', 'Evidence <Guide>'],
      ['material.reject', 'Withdrawn draft'],
      ['material.approve', 'Evidence <Guide>'],
      ['material.edit', 'Evidence <Guide>'],
    ],
  );
  console.log(
    'PASS real material UPDATE+rollback and role-checked service finalization; prepare, shared/stale rows, failed checks and retries never add a completed removal.',
  );

  await as(1);
  const target = await scalar('select public.lh_review_admin($1,$2)', [uid(1), 'reader4@example.test']);
  await scalar('select public.lh_change_admin($1,$2,$3,true,$4,$5)', [
    uid(1),
    uid(4),
    target.email,
    target.version,
    'grant ' + target.email,
  ]);
  const roster = () => scalar('select public.lh_owner_admin_emails($1)', [uid(1)]);
  assert.deepEqual(await roster(), [target.email]); // Owner-only appointments still track the original grant.
  await as(4);
  assert.deepEqual(await scalar('select public.lh_my_upload_email($1)', [uid(4)]), {
    enabled: true,
    revision: 0,
  });
  assert.equal((await read()).viewer, uid(4));
  await as(1);
  const current = await scalar('select public.lh_review_admin($1,$2)', [uid(1), target.email]);
  await scalar('select public.lh_change_admin($1,$2,$3,false,$4,$5)', [
    uid(1),
    uid(4),
    current.email,
    current.version,
    'revoke ' + current.email,
  ]);
  assert.deepEqual(await roster(), []);
  await as(4);
  await denied(read());
  await as(2);
  const roles = await events('admin');
  assert.deepEqual(
    roles.map((x) => x.action),
    ['admin.revoke', 'admin.grant'],
  );
  assert(roles.every((x) => x.item_id === null));
  assert(!JSON.stringify(roles).includes(target.email));
  assert(!JSON.stringify(roles).includes(uid(4)));
  await denied(scalar('select public.lh_owner_admin_emails($1)', [actor]));
  await scalar('select public.lh_set_my_upload_email($1,false,0)', [actor]);
  await scalar('select public.lh_set_my_upload_email($1,false,1)', [actor]);
  assert.equal((await events('upload_email')).length, 1);
  assert.equal((await events('upload_email'))[0].item_id, null);
  await as(0);
  await query("update auth.users set email='changed@example.test' where id=$1", [actor]);
  await query("update public.users set username='New name' where id=$1", [actor]);
  await as(1);
  const list = await events();
  assert(list.some((x) => x.snapshot && x.username === 'Reader 2' && x.email === 'reader2@example.test'));
  assert(list.every((x) => x.snapshot === true && x.id !== before[0].id));
  assert(!JSON.stringify(list).includes('changed@example.test'));
  assert(!JSON.stringify(list).includes('materials/'));
  assert(!JSON.stringify(list).includes('FIX-REG-'));
  console.log(
    'PASS actor snapshots survive profile changes; legacy entry never exposed, including after rename; no target roster, preference value or storage key in feed.',
  );

  await as(0);
  await query(
    "update legalhub_console.changes set at='2026-11-01T12:00:00.123456Z' where action like 'course.%'",
  );
  await as(2);
  const expected = (await events('course')).map((x) => x.id),
    seen = [];
  let result = await read('course', null, null, 2);
  for (;;) {
    seen.push(...result.rows.map((x) => x.id));
    if (!result.more) break;
    const last = result.rows.at(-1);
    assert(last.at.includes('.123456'));
    result = await read('course', last.at, last.id, 2);
  }
  assert.deepEqual(seen, expected);
  assert.equal(new Set(seen).size, 5);
  for (const args of [['unknown'], [null, null, uid(1), 1], [null, null, null, 0], [null, null, null, 51]])
    await assert.rejects(read(...args), (e) => e.code === '22023');
  for (const change of ['email_confirmed_at=null', "banned_until=now()+interval '1 day'", 'deleted_at=now()']) {
    await as(0);
    await query('update auth.users set ' + change + ' where id=$1', [actor]);
    await as(2);
    await denied(read());
    await as(0);
    await query(
      'update auth.users set email_confirmed_at=now(),banned_until=null,deleted_at=null where id=$1',
      [actor],
    );
  }
  await as(0);
  await query('update public.users set is_admin=false where id=$1', [actor]);
  await as(2);
  await denied(read('course', result.rows[0].at, result.rows[0].id, 2));
  await as(0);
  assert.deepEqual(
    await query(
      'select id,at,actor_id,subject_id,action from legalhub_console.changes where not details_recorded order by at,id',
    ),
    before,
  );
  assert.equal(await scalar('select count(*)::int from lh_mail_transport.fake_requests'), 0);
  console.log(
    'PASS bounded tie-safe cursor/filter, invalid input refusal and revocation between pages. No dispatch, external request, or new mail hook.',
  );
} finally {
  await db.close();
}
