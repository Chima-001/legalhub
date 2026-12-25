// Actual Library + disposable PostgreSQL. No test connects to the project or performs a real file/mail action.
import assert from 'node:assert/strict';
import { uid, sqlFile } from '../release-fixture.mjs';

export async function checkApprovedEdits({ admin, student, fixture: f, isolated, files, requestCounts }) {
  const { as, db, query, scalar } = f;
  const id = uid(131),
    twin = uid(132),
    oldTitle = 'Tutorial pack',
    title = 'Advocacy <Readings> & Notes';
  const snap = async (n) => (await query('SELECT * FROM public.materials WHERE id=$1', [n]))[0];
  const inspect = (fn) =>
    isolated(async () => {
      await as(0);
      return fn();
    });
  const read = (n) => inspect(() => snap(n));
  const edits = () =>
    inspect(() =>
      query(
        "SELECT actor_id,subject_id,subject_label FROM legalhub_console.changes WHERE action='material.edit' AND subject_id=$1",
        [id],
      ),
    );
  const setAdmin = (yes) =>
    inspect(() => query('UPDATE public.users SET is_admin=$1 WHERE id=$2', [yes, uid(2)]));
  const targetCourse = await inspect(async () => {
    await db.exec(await sqlFile('013-personal-upload-email.sql'));
    await db.exec(await sqlFile('014-admin-activity.sql'));
    await f.add(31, oldTitle, f.key(31), 'approved');
    await f.add(32, oldTitle, f.key(32), 'approved');
    files.set(f.key(31), Buffer.from('edition 31'));
    files.set(f.key(32), Buffer.from('edition 32'));
    await as(2);
    let last;
    for (const name of ['Core programme', 'Practice programme']) {
      const cur = await scalar("SELECT public.lh_write_curriculum($1,'add',NULL,0,$2,'',$3)", [
        uid(2),
        name,
        'i add ' + name,
      ]);
      last = await scalar(
        "SELECT public.lh_write_course($1,'add',NULL,0,'300L','first',$2,1,'Advocacy','','i add Advocacy')",
        [uid(2), cur],
      );
    }
    return last;
  });
  const baseline = await read(id),
    neighbour = await read(twin),
    key = 'lh-course-' + targetCourse;
  const source = 'pages/pdf.html?level=100L&semester=second&course=Legal%20Method&material=' + id;
  const a = admin.p,
    dlg = a.getByRole('dialog'),
    open = async () => {
      await a.getByRole('button', { name: 'Material actions' }).click();
    await a.evaluate(() => window.dispatchEvent(new Event('resize')));
    await a.clock.fastForward(450);
    assert.equal(await a.locator('.material-kebab').getAttribute('aria-expanded'), 'true');
      await a.getByRole('button', { name: 'Edit', exact: true }).click();
      await dlg.waitFor();
    };
  const review = () => dlg.getByRole('button', { name: 'Review changes', exact: true }).click();
  const save = () => dlg.getByRole('button', { name: 'Save changes', exact: true }).click();
  await admin.go(source);
  await open();
  await review();
  await dlg.getByText('There are no changes to save.').waitFor();
  await dlg.getByLabel('Title', { exact: true }).fill('Discard me');
  await review();
  await dlg.getByRole('button', { name: 'Back', exact: true }).click();
  assert.equal(await dlg.getByLabel('Title', { exact: true }).inputValue(), 'Discard me');
  await a.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual(await read(id), baseline);
  assert.deepEqual(await edits(), []);
  await open();
  await dlg.getByLabel('Title', { exact: true }).fill('Not saved');
  await review();
  await inspect(() => query("UPDATE public.materials SET material_name='Another edit' WHERE id=$1", [id]));
  await save();
  await dlg.getByText(/item changed or is unavailable/).waitFor();
  assert.equal(await dlg.getByRole('button', { name: 'Save changes' }).count(), 0);
  assert.equal((await read(id)).material_name, 'Another edit');
  assert.deepEqual(await edits(), []);
  await dlg.getByRole('button', { name: 'Close' }).click();
  await inspect(() => query('UPDATE public.materials SET material_name=$1 WHERE id=$2', [oldTitle, id]));
  await admin.go(source);
  await open();
  await dlg.getByLabel('Title', { exact: true }).fill('Revoked');
  await review();
  await setAdmin(false);
  await save();
  await dlg.waitFor({ state: 'detached' });
  assert.equal(
    await a.locator('[data-book-action=edit],[data-book-action=delete],[data-book-action=menu]').count(),
    0,
  );
  assert(await a.getByRole('button', { name: 'Share material' }).isVisible());
  assert.deepEqual(await read(id), baseline);
  await setAdmin(true);
  await a.evaluate(() => window.dispatchEvent(new Event('focus')));
  await open();
  const prior = requestCounts();
  await dlg.getByLabel('Title', { exact: true }).fill(title);
  await dlg.getByLabel('Change course, level or semester').check();
  await dlg.getByRole('combobox', { name: 'Level', exact: true }).selectOption('relevant');
  assert.equal(
    await dlg.getByRole('combobox', { name: 'Course', exact: true }).inputValue(),
    'relevant materials',
  );
  assert(await dlg.getByRole('combobox', { name: 'Semester', exact: true }).isDisabled());
  await dlg.getByRole('combobox', { name: 'Level', exact: true }).selectOption('300L');
  await dlg.getByRole('combobox', { name: 'Semester', exact: true }).selectOption('first');
  const course = dlg.getByRole('combobox', { name: 'Course', exact: true });
  await course.selectOption(key);
  assert.equal(
    await course.locator('option:checked').evaluate((n) => n.parentElement.label),
    'Practice programme',
  );
  await review();
  const diff = await dlg.locator('.le-summary').innerText();
  for (const v of [
    oldTitle,
    title,
    '100L / Second semester / Legal Method',
    '300L / First semester / Advocacy · Practice programme',
  ])
    assert(diff.includes(v));
  assert.deepEqual(await read(id), baseline);
  assert.deepEqual(await edits(), []);
  await save();
  await dlg.waitFor({ state: 'detached' });
  const receipt = a.locator('#lh-moderation-result');
  await receipt.getByText(/no longer matches the current filters/).waitFor();
  assert.equal(await a.locator('#levelFilter').inputValue(), '100L');
  assert.equal(await a.locator('#semesterFilter').inputValue(), 'second');
  assert.equal(await a.locator('.filter-chip.active').getAttribute('data-filter'), 'Legal Method');
  assert.equal(await a.locator('.book-card').count(), 0);
  assert.deepEqual(requestCounts(), { ...prior, approvedWrites: prior.approvedWrites + 1 });
  const now = await read(id);
  assert.deepEqual(now, {
    ...baseline,
    material_name: title,
    course: key,
    level: '300L',
    semester: 'first',
    catalog_course_id: targetCourse,
  });
  assert.deepEqual(await read(twin), neighbour);
  assert.deepEqual(await edits(), [{ actor_id: uid(2), subject_id: id, subject_label: title }]);
  assert.equal(files.get(f.key(31)).toString(), 'edition 31');
  assert.equal(files.get(f.key(32)).toString(), 'edition 32');
  await a.clock.fastForward(7000);
  assert.equal(await receipt.textContent(), '');
  await a.getByRole('button', { name: 'Show all', exact: true }).click();
  await a.locator('.book-title').getByText(title, { exact: true }).waitFor();
  assert.equal(await a.locator('.course-tag').innerText(), 'Advocacy · Practice programme');
  await a.getByRole('button', { name: 'Share material' }).click();
  const link = new URL(await a.evaluate(() => localUI.shared.url));
  assert.equal(link.search, '?level=all&material=' + id);
  await student.go('pages/pdf.html' + link.search);
  await student.p.locator('.book-title').getByText(title, { exact: true }).waitFor();
  assert.equal(
    await student.p
      .locator('.material-kebab,[data-book-action=edit],[data-book-action=delete],.library-editor')
      .count(),
    0,
  );
  await student.p.getByRole('button', { name: /Read/ }).click();
  await student.p.locator('dialog.offline-pdf[open]').getByRole('heading',{name:title,exact:true}).waitFor();
  await student.p.getByRole('button',{name:'Close PDF'}).click();
  await isolated(async () => {
    await as(3);
    assert.deepEqual(
      await query(
        "UPDATE public.materials SET material_name='No' WHERE id=$1 AND status='approved' RETURNING id",
        [id],
      ),
      [],
    );
  });
  assert.deepEqual(await read(id), now);
  assert.equal((await edits()).length, 1);
  assert.equal(await inspect(() => scalar('select count(*)::int from lh_mail_transport.fake_requests')), 2);
  console.log(
    'PASS approved Edit: no-op/Back/Escape, stale and revoked saves refused; one ID-bound update, correct namesake course, old filters retained, same PDF/twin/share, one real activity event, no second upload or mail.',
  );
}
