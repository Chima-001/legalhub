// In-memory PostgreSQL only. Use the real owner, catalogue and activity fixtures.
import assert from 'node:assert/strict';
import { alertFixture, uid } from '../materials/alert-fixture.mjs';
import { sqlFile } from '../materials/release-fixture.mjs';
const { db, as, scalar } = await alertFixture();
try {
  for (const f of ['013-personal-upload-email.sql', '014-admin-activity.sql', '015-course-units.sql'])
    await db.exec(await sqlFile(f));
  const actor = uid(2),
    list = () => scalar("select public.lh_course_list('100L','second',false)");
  await as(2);
  const [first] = await list();
  assert.equal(first.units, null);
  const edit = (n, rev = first.revision) =>
    scalar("select public.lh_write_course_v2($1,'edit',$2,$3,'100L','second',null,0,$4,$5,$6,$7)", [
      actor,
      first.id,
      rev,
      first.name,
      first.code,
      'i edit ' + first.name,
      n,
    ]);
  for (const n of [0, -1, 1.5, 'NaN', 'Infinity'])
    await assert.rejects(edit(n), (e) => e.code === '22023');
  await edit('9007199254740993');
  await assert.rejects(edit(3), (e) => e.code === '40001');
  assert.equal((await list())[0].units, '9007199254740993');
  const cur = await scalar("select public.lh_write_curriculum($1,'add',null,0,'Core','','i add Core')", [
    actor,
  ]);
  const id = await scalar(
    "select public.lh_write_course_v2($1,'add',null,0,'100L','second',$2,1,'New seminar','','i add New seminar',3)",
    [actor, cur],
  );
  assert.equal((await list()).find((r) => r.id === id).units, '3');
  await scalar(
    "select public.lh_write_course($1,'edit',$2,1,'100L','second',$3,1,'Renamed','','i edit New seminar')",
    [actor, id, cur],
  );
  assert.equal((await list()).find((r) => r.id === id).units, '3');
  await edit(null, first.revision + 1);
  await as(3);
  assert.equal((await list())[0].units, null);
  await assert.rejects(edit(4), (e) => e.code === '42501');
  await as(2);
  assert.equal((await scalar("select public.lh_admin_activity('course',null,null,20)")).rows.length, 4);
  console.log(
    'PASS nullable legacy units, new unit loads, old client preservation, positive whole units without a programme ceiling, identity/revision/scope and atomic activity.',
  );
} finally {
  await db.close();
}
