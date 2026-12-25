import assert from 'node:assert/strict';
import { alertFixture, uid } from '../materials/alert-fixture.mjs';
import { sqlFile } from '../materials/release-fixture.mjs';
const { db, as, scalar, service } = await alertFixture();
try {
  for (const f of [
    '013-personal-upload-email.sql',
    '014-admin-activity.sql',
    '015-course-units.sql',
    '016-course-flashcards.sql',
  ])
    await db.exec(await sqlFile(f));
  const decks = () => scalar("select public.lh_flash_desks('100L','second')");
  await as(3);
  const [d, other] = await decks();
  const act = (action, revision, card = null, asset = null, course = d.course, who = uid(2)) =>
    scalar('select public.lh_flash_change($1,$2,$3,$4,$5,$6,$7,800,1200,202100)', [
      who,
      action,
      course,
      revision,
      card,
      asset,
      'Consideration in contract',
    ]);
  await assert.rejects(act('reserve', 0), (e) => e.code === '42501');
  await service();
  await assert.rejects(act('reserve', 0, null, null, d.course, uid(3)), (e) => e.code === '42501');
  const a = await act('reserve', 0);
  await assert.rejects(act('add', 0, null, a, other.course));
  await act('add', 0, null, a);
  await assert.rejects(act('reserve', 0));
  const b = await act('reserve', 1);
  await act('add', 1, null, b);
  await as(3);
  let [deck] = await decks();
  const [one, two] = deck.cards;
  assert.equal(one.asset, a);
  assert.equal(two.asset, b);
  const visible = (c, img) => scalar('select public.lh_flash_visible($1,$2)', [c, img]);
  assert.equal(await visible(one.id, a), true);
  await service();
  await act('earlier', 2, two.id);
  await act('caption', 3, two.id);
  const c = await act('reserve', 4);
  await act('replace', 4, one.id, c);
  assert.deepEqual(await act('queue', null), [a]);
  await act('ack', null, null, c);
  await as(3);
  [deck] = await decks();
  assert.equal(deck.cards[0].id, two.id);
  assert.equal(deck.cards[1].asset, c);
  assert.equal(await visible(one.id, a), false);
  await service();
  await act('delete', 5, two.id);
  assert.deepEqual(new Set(await act('queue', null)), new Set([a, b]));
  await act('ack', null, null, a);
  const orphan = await act('reserve', 6);
  await as(0);
  await db.exec(
    "update legalhub_console.flash_assets set created_at=now()-interval '2 days' where state='pending'",
  );
  await service();
  assert((await act('queue', null)).includes(orphan));
  await assert.rejects(act('replace', 6, one.id, orphan));
  await as(2);
  await scalar(
    "select public.lh_write_course_v2($1,'archive',$2,1,'100L','second',null,0,$3,'',$4,null)",
    [uid(2), d.course, d.name, 'i archive ' + d.name],
  );
  await as(3);
  assert(!(await decks()).some((x) => x.course === d.course));
  assert.equal(await visible(one.id, c), false);
  await as(2);
  const log = await scalar("select public.lh_admin_activity('course',null,null,20)");
  assert.equal(log.rows.filter((r) => r.item.includes('flashcard')).length, 6);
  console.log(
    'PASS course ownership, current admin, replace order, version conflicts, move/caption/delete, archive, retired-only cleanup, interrupted reservation and forward-only activity.',
  );
} finally {
  await db.close();
}
