// Real migrations, auth roles, queue, sender and receipts; transport and mail provider are local doubles.
import assert from 'node:assert/strict';
import { alertFixture, uid } from './alert-fixture.mjs';
import { sqlFile } from './release-fixture.mjs';
const f = await alertFixture();
const { db, as, query, scalar } = f;
const A = uid(1), B = uid(2);
const value = (enabled, revision) => ({ enabled, revision });
const get = (actor) => scalar('select public.lh_my_upload_email($1)', [actor]);
const set = (actor, enabled, revision) => scalar('select public.lh_set_my_upload_email($1,$2,$3)', [actor, enabled, revision]);
const plan = async (id) => (await f.rpc('lh_upload_alert_plan', { p_id: id })).data;
const targets = async (id) => {
  await as(0);
  return query('select admin_id,outcome,lease,provider_id from legalhub_console.upload_alert_targets where material_id=$1 order by admin_id', [id]);
};
const upload = async (n) => {
  await as(3);
  await f.add(n);
  const id = uid(n + 100);
  assert.equal(await f.record(id), undefined, 'pending upload commits before any dispatch');
  return id;
};
const capture = async (id) => { await f.tick(); const event = await f.record(id); assert(event); return event; };
const calls = [], receipts = new Map();
let reject = B;
const provider = async (url, opts) => {
  assert.equal(url, 'https://api.resend.com/emails');
  const k = opts.headers['Idempotency-Key'], admin = k.split('/')[2];
  assert([A, B].includes(admin));
  assert.deepEqual(JSON.parse(opts.body).to, [admin === A ? 'reader1@example.test' : 'reader2@example.test']);
  calls.push(k);
  if (admin === reject) return Response.json({}, { status: 429 });
  if (!receipts.has(k)) receipts.set(k, 'fake-' + (receipts.size + 1));
  return Response.json({ id: receipts.get(k) });
};
const send = async (event, fake = provider, overrides) => {
  const r = await f.sendEvent(event, fake, overrides);
  return [r.status, await r.json()];
};
const done = (accepted, paused = 0, revoked = 0) => [200, { accepted, pending: 0, noLongerAdmin: revoked, ...(paused && { paused }) }];
const expectCode = (code) => (e) => e.code === code;
try {
  // Upgrade over a real partial 012 event. Do not synthesize receipts or reset leases on installation.
  const old = await upload(1), original = await capture(old);
  assert.equal((await send(original))[0], 502);
  const before = await targets(old);
  assert.deepEqual(before.map((t) => t.outcome), ['accepted', 'waiting']);
  const migration = await sqlFile('013-personal-upload-email.sql');
  await db.exec(migration);
  assert.deepEqual(await targets(old), before);
  await assert.rejects(db.exec(migration), /no prior personal settings migration/);
  await db.exec('ROLLBACK');
  assert.equal(await scalar('select count(*)::int from cron.job'), 1);
  assert.equal(await scalar("select count(*)::int from pg_trigger where tgrelid='public.materials'::regclass and not tgisinternal and (tgtype::int & 4)=4 and (tgtype::int & 2)=0"), 1);
  assert.equal(await scalar('select count(*)::int from lh_mail_transport.fake_requests'), 1);
  console.log('PASS additive cutover keeps the old receipt and outstanding lease, one hook and one job; no replay.');

  // Appoint a confirmed member after the migration. No Settings visit or preference row should be needed.
  const newcomer = uid(4), mailbox = 'reader4@example.test';
  const appoint = async (grant) => {
    await as(1);
    const reviewed = await scalar('select public.lh_review_admin($1,$2)', [A, mailbox]);
    assert.equal(reviewed.id, newcomer);
    assert.equal(await scalar('select public.lh_change_admin($1,$2,$3,$4,$5,$6)',
      [A, newcomer, mailbox, grant, reviewed.version, (grant ? 'grant ' : 'revoke ') + mailbox]), true);
  };
  await appoint(true);
  assert.equal((await plan(old)).total, 2, 'an appointment cannot add a recipient to an older upload');
  const fresh = await upload(9), recipients = [];
  const freshEvent = await capture(fresh);
  const firstUpload = await send(freshEvent, async (url, opts) => {
    assert.equal(url, 'https://api.resend.com/emails');
    recipients.push(...JSON.parse(opts.body).to);
    return Response.json({ id: 'fixture-default-' + recipients.length });
  });
  assert.deepEqual(firstUpload, done(3));
  assert.deepEqual(recipients, ['reader1@example.test', 'reader2@example.test', mailbox]);
  await as(0);
  assert.equal(await scalar('select count(*)::int from legalhub_console.upload_email_settings'), 0);
  await as(4);
  assert.deepEqual(await get(newcomer), value(true, 0));
  assert.deepEqual(await set(newcomer, false, 0), value(false, 1));
  await appoint(false); await appoint(true);
  await as(4);
  assert.deepEqual(await get(newcomer), value(false, 1), 'reappointment must not override a saved opt-out');
  await appoint(false); // restore the original two admins before exercising the retry cases below
  console.log('PASS current and newly appointed admins get new alerts by default without opening Settings; an explicit Off survives reappointment.');

  await as(0, 'anon');
  await assert.rejects(get(A), expectCode('42501'));
  await assert.rejects(set(A, false, 0), expectCode('42501'));
  await as(3);
  await assert.rejects(get(uid(3)), expectCode('42501'));
  await assert.rejects(set(uid(3), false, 0), expectCode('42501'));
  await as(1);
  assert.deepEqual(await get(A), value(true, 0));
  await assert.rejects(get(B), expectCode('42501'));
  await assert.rejects(set(B, false, 0), expectCode('42501'));
  await assert.rejects(query('select * from legalhub_console.upload_email_settings'), expectCode('42501'));
  await assert.rejects(scalar('select public.lh_upload_alert_claim($1,$2)', [old,A]), expectCode('42501'));
  await as(2); // ordinary admin, not a role manager
  assert.deepEqual(await get(B), value(true, 0));
  await assert.rejects(set(B, null, 0), expectCode('22023'));
  assert.deepEqual(await set(B, false, 0), value(false, 1));
  assert.deepEqual(await set(B, false, 1), value(false, 1));
  await assert.rejects(set(B, true, 0), expectCode('40001'));
  assert.deepEqual(await get(B), value(false, 1));
  reject = null;
  let n = calls.length;
  assert.deepEqual(await send(original), done(1, 1));
  assert.equal(await f.retry(old), null);
  assert.equal(calls.length, n, 'no provider call for the suppressed retry');
  assert.deepEqual((await targets(old))[0], before[0]);
  console.log('PASS self-only defaults, ordinary admin opt-out, stale-tab conflict, queued retry suppressed; other receipt intact.');

  const during = await upload(2), duringEvent = await capture(during);
  assert.deepEqual(await plan(during), { total: 2, accepted: 0, revoked: 0, paused: 1, waiting: [A] });
  assert.deepEqual(await send(duringEvent), done(1, 1));
  assert.deepEqual(calls.slice(n), [`lh-upload/${during}/${A}`]);
  await as(1);
  assert.deepEqual(await get(A), value(true, 0));
  assert.deepEqual(await set(A, false, 0), value(false, 1));
  const silent = await upload(3);
  assert.deepEqual(await plan(silent), { total: 2, accepted: 0, revoked: 0, paused: 2, waiting: [] });
  assert.equal(await f.tick(), 0);
  assert.equal(await f.record(silent), undefined);
  assert.equal(await scalar('select next_attempt_at is null from legalhub_console.upload_alerts where material_id=$1', [silent]), true);
  await as(2);
  assert.deepEqual(await set(B, true, 1), value(true, 2));
  assert.deepEqual(await get(B), value(true, 2));
  n = calls.length;
  assert.deepEqual(await send(original), done(1, 1));
  assert.deepEqual(await send(duringEvent), done(1, 1));
  assert.equal(await f.retry(silent), null);
  assert.equal(calls.length, n);
  const resumed = await upload(4), resumedEvent = await capture(resumed);
  const loseAck = (name, args) => name === 'lh_upload_alert_ack' ? { error: { code: 'fixture' } } : f.rpc(name, args);
  assert.equal((await send(resumedEvent, provider, { rpc: loseAck }))[0], 502);
  await as(0);
  await query("update legalhub_console.upload_alert_targets set lease_until=now()-interval '1 second' where material_id=$1 and admin_id=$2", [resumed,B]);
  assert.deepEqual(await send(resumedEvent), done(1, 1));
  assert.deepEqual(await send(resumedEvent), done(1, 1));
  assert.deepEqual(calls.slice(n), Array(2).fill(`lh-upload/${resumed}/${B}`));
  assert.equal((await targets(resumed))[1].provider_id, receipts.get(calls.at(-1)));
  console.log('PASS opposite settings, both paused with no dispatch, resume on new uploads only, lost ACK retries the same provider key once.');

  // Hold a verified plan while the ordinary admin changes their own setting. Claim, not just capture, decides.
  const race = await upload(5), raceEvent = await capture(race);
  let pausedBetween = false;
  const beforeClaim = async (name, args) => {
    if (name === 'lh_upload_alert_claim' && !pausedBetween) {
      pausedBetween = true;
      await as(2); await set(B, false, 2); await set(B, true, 3);
    }
    return f.rpc(name, args);
  };
  n = calls.length;
  assert.deepEqual(await send(raceEvent, provider, { rpc: beforeClaim }), done(0, 2));
  assert.equal(pausedBetween, true);
  assert.equal(calls.length, n);
  // Model a concurrent INSERT whose old snapshot was not visible to the pause's UPDATE.
  await as(0);
  await query("update legalhub_console.upload_alert_targets set outcome='waiting' where material_id=$1 and admin_id=$2 and mail_revision=2", [race,B]);
  assert.deepEqual((await plan(race)).waiting, [B]);
  assert.deepEqual(await send(raceEvent), done(0, 2));
  assert.equal(calls.length, n);
  console.log('PASS pause/resume between plan and claim; an old capture revision cannot start a new attempt.');

  const flight = await upload(6), flightEvent = await capture(flight);
  const alreadySending = async (url, opts) => {
    const response = await provider(url, opts);
    // The provider accepted before the preference changed, but the worker has not yet recorded its receipt.
    await as(2); await set(B, false, 4);
    const wrong = await f.rpc('lh_upload_alert_ack', { p_id: flight, p_admin: B, p_lease: uid(67), p_provider_id: 'fixture-wrong' });
    assert.equal(wrong.data, false);
    return response;
  };
  assert.deepEqual(await send(flightEvent, alreadySending), done(1, 1));
  assert.deepEqual(await send(flightEvent), done(1, 1));
  assert.equal(calls.length, n + 1);
  assert.equal((await targets(flight))[1].provider_id, receipts.get(`lh-upload/${flight}/${B}`));
  console.log('PASS a matching in-flight lease can record actual provider acceptance after pause, without a duplicate.');

  await as(1); await set(A, true, 1);
  await as(2); await set(B, true, 5);
  const last = await upload(7), lastEvent = await capture(last);
  await query('update public.users set is_admin=false where id=$1', [B]);
  await as(2);
  await assert.rejects(get(B), expectCode('42501'));
  await assert.rejects(set(B, false, 6), expectCode('42501'));
  n = calls.length;
  assert.deepEqual(await send(lastEvent), done(1, 0, 1));
  assert.deepEqual(calls.slice(n), [`lh-upload/${last}/${A}`]);
  await as(0);
  await query('update auth.users set email_confirmed_at=null where id=$1', [A]);
  const blocked = await upload(8), blockedEvent = await capture(blocked);
  assert.equal((await send(blockedEvent))[0], 409);
  assert.equal(calls.length, n + 1);
  assert.deepEqual((await plan(blocked)).waiting, [A]);
  console.log('PASS revoked admin cannot read, save or receive; unconfirmed address never reaches provider.');
} finally {
  await db.close();
}
