// Disposable PostgreSQL. Real catalogue IDs, grants, CAS revisions, legacy projection and activity.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { alertFixture, uid } from '../materials/alert-fixture.mjs';
import { sqlFile } from '../materials/release-fixture.mjs';
import { readTerm } from '../../public/scripts/academic/desk-data.mjs';
import {
  managedDesk,
  readDeskCourses,
  defaultShortcuts,
  validShortcuts,
  cbtBase,
  casePage,
  pastPage,
} from '../../public/scripts/academic/catalog.mjs';
const f = await alertFixture(),
  { db, query, scalar, as } = f,
  actor = uid(2);
const json = async (n) =>
  JSON.parse(await readFile(new URL('../../public/data/semester-desks/' + n, import.meta.url)));
const one = { level: '100L', semester: 'second' },
  two = { level: '200L', semester: 'first' };
const rpc = {
  rpc: async (name, { p_level, p_semester }) => {
    assert.equal(name, 'lh_desk_courses');
    return { data: await scalar('select public.lh_desk_courses($1,$2)', [p_level, p_semester]) };
  },
};
const read = managedDesk(json, (l, t) => readDeskCourses(rpc, l, t));
const editor = (id, me = actor) => scalar('select public.lh_course_resource_editor($1,$2)', [me, id]);
const put = (id, rev, rows, lr = 1, me = actor) =>
  scalar('select public.lh_save_course_resources($1,$2,$3,$4,$5)', [
    me,
    id,
    lr,
    rev,
    JSON.stringify(rows),
  ]);
const refused = (p, code) => assert.rejects(p, (e) => e.code === code);
try {
  for (const name of [
    '013-personal-upload-email',
    '014-admin-activity',
    '015-course-units',
    '016-course-flashcards',
    '017-course-resources',
  ])
    await db.exec(await sqlFile(name + '.sql'));
  const authored = await json('100l-second.json');
  await as(3);
  const legacy = await read(one),
    rows = readTerm(authored, one);
  assert.deepEqual(
    legacy.courses.map(({ courseId, units, ...r }) => r),
    rows.courses,
  );
  assert.deepEqual(legacy.filters, rows.filters);
  assert.equal(legacy.courses.flatMap((c) => c.resources).length, 26);
  const legal = legacy.courses[0].courseId,
    def = defaultShortcuts(authored.courses[0]);
  assert.equal(def[3].target, 'note');
  assert.equal(legacy.courses[0].resources[3].href, undefined);
  console.log('PASS all 26 original rows, counts, copy flags, real destinations and badges unchanged.');
  await as(0);
  await f.add(11, 'Case reading worksheet', f.key(11), 'approved');
  await f.add(12, 'Second worksheet', f.key(12), 'approved');
  await f.add(13, 'Pending');
  await as(2);
  const a = await editor(legal);
  assert.deepEqual(a.rows, null);
  assert.equal(a.revision, 0);
  assert.deepEqual(
    a.materials.map((m) => m.id),
    [uid(111), uid(112)],
  );
  const A = await scalar("select public.lh_write_curriculum($1,'add',null,0,'Core','','i add Core')", [
      actor,
    ]),
    B = await scalar(
      "select public.lh_write_curriculum($1,'add',null,0,'Extended','','i add Extended')",
      [actor],
    );
  const make = (id) =>
    scalar(
      "select public.lh_write_course_v2($1,'add',null,0,'200L','first',$2,1,'Reading seminar','','i add Reading seminar',null)",
      [actor, id],
    );
  const x = await make(A),
    y = await make(B),
    seen = (await read(two)).courses;
  assert.equal(seen.length, 2);
  assert(seen.every((c) => c.resources.length === 1 && !c.badge));
  assert.notEqual(seen[0].resources[0].href, seen[1].resources[0].href);
  const sets = [
    ...def,
    { label: 'Worksheet', target: 'pdf:' + uid(111), count: 1, copy: true, live: true },
    { label: 'Second worksheet', target: 'pdf:' + uid(112) },
  ];
  assert.equal(await put(legal, 0, sets), 1);
  assert.equal(await put(legal, 1, sets), 1);
  await refused(put(legal, 0, [], 1), '40001');
  await refused(put(legal, 1, [], 2), '40001');
  const list = [
    { label: 'My test', target: cbtBase + '?course=verified_id&mode=course', count: 0, copy: true },
    { label: 'Read the case', target: casePage },
    { label: 'Study questions', target: pastPage },
  ];
  assert.equal(await put(y, 0, list), 1);
  await as(3);
  const view = (await read(two)).courses;
  assert.deepEqual(
    view.find((c) => c.courseId === y).resources.map((r) => r.label),
    list.map((r) => r.label),
  );
  assert.deepEqual(
    view.find((c) => c.courseId === x).resources,
    seen.find((c) => c.courseId === x).resources,
  );
  const edited = (await read(one)).courses[0];
  assert.equal(edited.badge, undefined);
  assert.equal(edited.resources.at(-2).href, './pdf.html?level=all&material=' + uid(111));
  await refused(editor(y, uid(3)), '42501');
  await refused(put(y, 1, [], 1, uid(3)), '42501');
  await refused(put(y, 1, []), '42501');
  await as(0, 'anon');
  await refused(editor(y), '42501');
  await refused(put(y, 1, []), '42501');
  await refused(read(two), '42501');
  await as(2);
  await refused(put(y, 1, [], 1, uid(1)), '42501');
  await refused(query('select * from legalhub_console.resource_pdfs'), '42501');
  await refused(editor(uid(999)), '40001');
  for (const v of [
    null,
    {},
    [null],
    [{ label: '', target: 'library' }],
    [{ label: 'Bad type', target: 'library', count: '2' }],
    [{ label: 'Fraction', target: 'library', count: 1.5 }],
    [{ label: 'Bad', target: 'note', copy: true }],
    [{ label: 'Unknown destination', target: 'https://example.org/test' }],
    [{ label: 'Extra fields', target: 'library', extra: 'x' }],
    Array.from({ length: 41 }, () => list[0]),
  ]) {
    assert(!validShortcuts(v));
    await refused(put(y, 1, v), '22023');
  }
  await refused(put(y, 1, [sets.at(-1)]), '22023');
  await refused(put(legal, 1, [{ label: 'Pending', target: 'pdf:' + uid(113) }]), '22023');
  await refused(put(legal, 1, [{ label: 'Unknown', target: 'pdf:' + uid(999) }]), '22023');
  console.log(
    'PASS separate UUIDs for equal names; server rejects stale revisions, invalid destinations, wrong-course/unapproved PDFs, wrong actor, students and anonymous roles.',
  );
  await as(0);
  await query("update public.materials set status='rejected' where id in ($1,$2)", [uid(111), uid(112)]);
  await as(2);
  assert.deepEqual((await editor(legal)).materials, []);
  assert.equal((await read(one)).courses[0].resources.length, 4);
  await refused(put(legal, 1, [...sets, sets.at(-1)]), '22023');
  assert.equal(await put(legal, 1, sets.slice(0, -1)), 2);
  assert.equal(await put(legal, 2, def), 3);
  const rearr = [list[2], list[0]];
  assert.equal(await put(y, 1, rearr), 2);
  assert.deepEqual(
    (await read(two)).courses.find((c) => c.courseId === y).resources.map((r) => r.label),
    rearr.map((r) => r.label),
  );
  const change = (action, rev) =>
    scalar("select public.lh_write_course($1,$2,$3,$4,'200L','first',$5,1,'Reading seminar','',$6)", [
      actor,
      action,
      y,
      rev,
      B,
      'i ' + action + ' Reading seminar',
    ]);
  await refused(change('delete', 1), '23503');
  await change('archive', 1);
  assert.equal((await read(two)).courses.length, 1);
  await refused(put(y, 2, []), '40001');
  await refused(editor(y), '40001');
  await change('restore', 2);
  assert.equal((await editor(y)).revision, 2);
  await refused(put(y, 2, [], 1), '40001');
  assert.equal(await put(y, 2, [], 3), 3);
  assert.equal((await read(two)).courses.find((c) => c.courseId === y).resources.length, 0);
  const events = (await scalar("select public.lh_admin_activity('course',null,null,50)")).rows.filter(
    (r) => r.item.startsWith('Resources · '),
  );
  assert.equal(events.length, 6);
  assert(events.every((r) => r.action === 'course.edit' && [y, legal].includes(r.item_id)));
  await change('delete', 3);
  // Revocation is checked in the write transaction, not only when the editor was opened.
  await as(0);
  await query("update auth.users set banned_until=now()+interval '1 day' where id=$1", [actor]);
  await as(2);
  await refused(editor(legal), '42501');
  await refused(put(legal, 3, def), '42501');
  await as(0);
  await query('update auth.users set banned_until=null where id=$1', [actor]);
  await query('update public.users set is_admin=false where id=$1', [actor]);
  await as(2);
  await refused(put(legal, 3, def), '42501');
  await as(0);
  assert.equal(
    await scalar('select count(*)::int from public.materials where id in ($1,$2,$3)', [
      uid(111),
      uid(112),
      uid(113),
    ]),
    3,
  );
  console.log(
    'PASS removal never deletes source content; withdrawn PDFs hidden on fresh reads; ordering, explicitly empty overrides, archive/restore/delete protection and one audit event per real edit.',
  );
} finally {
  await db.close();
}
