// Run in the flow fixture's intercepted Chromium context. These doubles test notice lifetimes,
// not authorization or delivery. No real client, uploads, account changes or network fallback.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
export async function panelReceipts({ p, go }) {
  await p.addInitScript(() => {
    const id = 'a0000000-0000-4000-8000-000000000002', other = 'a0000000-0000-4000-8000-000000000001';
    const f = window.noticeFixture = { level: '200L', path: null, calendar: null, curricula: [
      { id: other, name: 'Fixture core', description: '', count: 0, revision: 1 },
    ] };
    if (location.origin === 'https://fixture.invalid') localStorage.setItem('legalhub_login_time', String(Date.now()));
    const user = { id, email: 'reader@example.invalid', email_confirmed_at:'2026-01-01T00:00:00Z' }, ok = data => ({ data, error: null });
    window.confirm = () => true;
    window.receiptSDK = {
      auth: { getUser: async () => ok({ user }), getSession: async () => ok({ session: { user } }),
        onAuthStateChange() {}, signInWithPassword: async () => ok({}), updateUser: async () => ok({}) },
      from(table) {
        if (table !== 'users') throw Error('Unexpected fixture table');
        return { select() { return this; }, update(v) { this.change = v; return this; }, eq() {
          if (!this.change) return this;
          if (f.failProfile) return { error: { message: 'fixture refused' } };
          if ('avatar_path' in this.change) f.path = this.change.avatar_path;
          return ok(null);
        }, single: async () => ok({ email: user.email, username: 'Reader', avatar_path: f.path }) };
      },
      storage: { from: () => ({ remove: async () => ok([]), upload: async () => ok({}),
        getPublicUrl: () => ({ data: { publicUrl: 'data:,' } }) }) },
      async rpc(name, a) {
        switch (name) {
          case 'get_academic_calendar': return ok({ today: '2027-01-01', term: f.calendar, can_manage: true });
          case 'save_academic_calendar':
            f.calendar = { session_year: a.p_session_year, semester: a.p_semester, semester_start: a.p_semester_start,
              exam_start: a.p_exam_start, exam_end: a.p_exam_end, revision: 1 }; return ok(1);
          case 'lh_admin_capabilities': return ok({ admin: true, roles: true, owner: false });
          case 'lh_my_upload_email': return ok({ enabled: true, revision: 0 });
          case 'lh_review_admin': return ok({ id: other, email: a.p_email, is_admin: false, delegates: false, version: '0.1' });
          case 'lh_change_admin': return ok(true);
          case 'lh_curricula': return ok(f.curricula);
          case 'lh_course_list': return ok(f.course ? [f.course] : []);
          case 'lh_write_course_v2':
            f.course = a.p_action === 'delete' ? null : { id, name: a.p_name, key: a.p_name, code: '', units:a.p_units,
              level: a.p_level, semester: a.p_semester, slug: 'practice', archived: false, revision: 1,
              curriculum_id: other, curriculum_name: 'Fixture core' };
            f.curricula[0].count = f.course ? 1 : 0; return ok(id);
          case 'lh_write_curriculum': f.curricula = []; return ok(other);
          case 'get_my_level_context': return ok({ account_id: id, assignment_year: 2026, level: f.level });
          case 'set_my_academic_level':
            if (f.failProfile) return { error: {} };
            f.level = a.p_level; return ok(f.level);
          default: throw Error('Unexpected fixture RPC: ' + name);
        }
      },
    };
  });
  await p.route('**/scripts/auth/supabase-client.js', r => r.fulfill({ contentType: 'application/javascript',
    body: 'window.supabaseClient = window.receiptSDK;' }));
  const el = id => p.locator('#' + id), fill = (id, value) => el(id).fill(value);
  const confirm = async (prefix, button) => {
    await fill(prefix + '-confirm', await el(prefix + '-phrase').innerText());
    await el(button).click();
  };
  const read = async (id, match) => { await el(id).filter({ hasText: match }).waitFor(); };
  async function expires(id, match, after = '') {
    await read(id, match);const ink=el(id).locator('[data-lh-tone=success]');assert.equal(await ink.count(),1,id);assert.equal(await ink.evaluate(e=>getComputedStyle(e).color),p.url().includes('/profile.html')?'rgb(134, 214, 178)':'rgb(35, 102, 78)',id);await p.clock.fastForward(7000);
    assert.equal(await el(id).textContent(), after, id);
  }
  await go('pages/admin-settings.html');
  await el('panel-term').locator('summary').click();
  await fill('cal-session', '2026/2027'); await el('cal-semester').selectOption('1');
  await fill('cal-start', '2026-11-01'); await fill('cal-exams', '2027-02-01'); await fill('cal-end', '2027-02-14');
  await confirm('cal', 'cal-save'); await expires('cal-status', /Calendar saved/);
  assert.equal(await el('published-session').innerText(), '2026/2027');
  await el('panel-roles').locator('summary').click(); await fill('role-email', 'member@example.invalid');
  await el('role-review').click(); await read('role-status', /Account reviewed/); await p.clock.fastForward(8000);
  assert.match(await el('role-status').innerText(), /No permissions changed/);
  await confirm('role', 'role-apply'); await expires('role-status', /granted to/);
  await el('panel-courses').locator(':scope > summary').click(); await fill('course-name', 'Practice'); await fill('course-units','3');
  await el('course-curriculum').selectOption({ label: 'Fixture core' });
  await confirm('course', 'course-save'); await expires('course-status', /Course added: Practice/);
  assert.match(await el('course-pick').locator('option:checked').innerText(),/3 units/);
  await el('course-action').selectOption('delete'); await confirm('course', 'course-save');
  await expires('course-status', /Course deleted: Practice/);
  await el('panel-curricula').locator('summary').click();
  await el('curriculum-pick').selectOption({ label: 'Fixture core' }); await el('curriculum-action').selectOption('delete');
  await confirm('curriculum', 'curriculum-save');
  await expires('curriculum-status', /Curriculum deleted/, 'No curricula yet. Create the first one here.');
  console.log('PASS admin calendar, access, course and curriculum save receipts; dates, account review and empty-directory instructions persist.');

  await go('pages/profile.html');
  await fill('username-input', 'Reader'); await el('save-username-btn').click(); await expires('username-status', /Saved!/);
  await fill('new-email-input', 'fixture@example.invalid'); await el('save-email-btn').click();
  await fill('current-password-input', 'fixture old'); await fill('new-password-input', 'fixture new');
  await el('save-password-btn').click(); await expires('password-status', /Password updated!/);
  assert.match(await el('email-status').innerText(), /click it to finish/);
  await el('save-password-btn').click(); await p.clock.fastForward(8000);
  assert.match(await el('password-status').innerText(), /Fill in both fields/);assert.equal(await el('password-status').locator('[data-lh-tone=warning]').evaluate(e=>getComputedStyle(e).color),'rgb(233, 196, 120)');
  await el('level-select').selectOption('300L'); await el('save-level-btn').click();
  await confirm('level', 'level-apply'); await expires('level-status', /Saved 300L/);
  assert.equal(await el('display-level').innerText(), '300L');
  const png = await p.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
  const file = { name: 'fixture.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') };
  await el('avatar-input').setInputFiles(file); await expires('avatar-status', /Photo updated!/);
  await el('delete-avatar-btn').click(); await expires('avatar-status', /Photo removed/);
  await p.evaluate(() => { noticeFixture.failProfile = true; });
  await el('avatar-input').setInputFiles(file); await read('avatar-status', /not confirmed/);
  await el('level-select').selectOption('400L'); await el('save-level-btn').click(); await confirm('level', 'level-apply');
  await read('level-status', /Could not confirm/); await p.clock.fastForward(14000);
  assert.match(await el('avatar-status').innerText(), /Reload Profile to check/);assert.equal(await el('avatar-status').locator('[data-lh-tone=error]').evaluate(e=>getComputedStyle(e).color),'rgb(242, 165, 175)');assert.equal(await el('email-status').locator('[data-lh-tone]').count(),0);
  assert.match(await el('level-status').innerText(), /Check your level/);
  assert.match(await el('email-status').innerText(), /click it to finish/);
  console.log('PASS profile photo, username, level and password receipts expire; email confirmation instructions, validation and uncertain results do not.');
  await readerClocks(p.context());
}

// Only the Case output handlers and Semester toast writer, in a blank DOM. No reader database,
// password service, or legacy route required. The frozen clock also covers identical-text replacement.
async function readerClocks(context) {
  const p = await context.newPage(), errors = [];
  p.on('pageerror', e => errors.push(e.message));
  const src = name => readFile(new URL('../../../' + name, import.meta.url), 'utf8');
  const part = (s, from, to) => {
    const i = s.indexOf(from), j = s.indexOf(to, i);
    assert(i >= 0 && j > i); return s.slice(i, j);
  };
  try {
    await p.clock.install({ time: new Date('2030-01-01T00:00:00Z') });
    await p.clock.pauseAt(new Date('2030-01-01T00:00:01Z'));
    await p.setContent('<div id="toast"></div><p id="replacement"></p>');
    await p.addScriptTag({ content: await src('public/scripts/flash-receipt.js') });
    await p.evaluate(() => {
      const n = document.getElementById('replacement');
      n.textContent = 'Same words'; LHExpireReceipt(n); n.textContent = 'Same words'; // now persistent
    });
    const semester = await src('public/scripts/academic/semester-desk.mjs');
    await p.addScriptTag({ content: `(() => {const $=id=>document.getElementById(id); let toastClock;
      ${part(semester, 'function toast(msg', 'let dropCards')} window.deskToast=toast; })();` });
    await p.evaluate(() => deskToast('First')); await p.clock.fastForward(1200);
    await p.evaluate(() => deskToast('Second')); await p.clock.fastForward(1799);
    assert(await p.locator('#toast').evaluate(n => n.classList.contains('show')));
    await p.clock.fastForward(1);
    assert(!(await p.locator('#toast').evaluate(n => n.classList.contains('show'))));
    await p.clock.fastForward(7000);
    assert.equal(await p.locator('#replacement').textContent(), 'Same words');
    for (const file of ['public/scripts/cases.js', 'src/js/cus.js']) {
      await p.setContent('<button id="change"></button><p id="adminPassMsg"></p>' +
        ['oldAdminPass', 'newAdminPass', 'confirmAdminPass'].map(id => `<input id="${id}">`).join(''));
      await p.addScriptTag({ content: await src('public/scripts/flash-receipt.js') });
      const s = await src(file);
      await p.addScriptTag({ content: `(() => {
        const changeAdminPassBtn=document.getElementById('change'), adminPassMsg=document.getElementById('adminPassMsg');
        const updateAdminPassword=async()=>({success:true,message:'Fixture saved'});
        ${part(s, 'function showToast(msg', 'function renderPublicCases(')} window.caseToast=showToast;
        ${part(s, "changeAdminPassBtn.addEventListener('click'", "addNewCaseBtn.addEventListener('click'")} })();` });
      await p.evaluate(() => { caseToast('Fixture toast'); document.getElementById('change').click(); });
      const toast = p.getByText('Fixture toast', { exact: true }), note = p.locator('#adminPassMsg');
      await p.clock.fastForward(4999); assert.equal(await toast.count(), 1);
      await p.clock.fastForward(1); assert.equal(await toast.count(), 0);
      await p.clock.fastForward(1999); assert.equal(await note.textContent(), 'Fixture saved');
      await p.clock.fastForward(1); assert.equal(await note.textContent(), '');
      await p.evaluate(() => document.getElementById('change').click());
      await p.evaluate(() => { document.getElementById('newAdminPass').value = 'different'; document.getElementById('change').click(); });
      await p.clock.fastForward(14000); assert.match(await note.textContent(), /mismatch/);
    }
    assert.deepEqual(errors, []);
    console.log('PASS Case inline receipts expire at 7000ms, not 6999; replacement validation survives. Existing Case 5s and Semester 1.8s toasts are unchanged.');
  } finally { await p.close(); }
}
