import { readCatalog } from '../academic/catalog.mjs';
import { approvedChanges, reviewMaterial } from './review.mjs';
export { reportLibraryEdit } from './review.mjs';

const levels = ['100L', '200L', '300L', '400L', '500L', 'relevant'];
const terms = ['first', 'second', 'all'];
const names = new Map([
  ['relevant', 'Relevant materials'],
  ['first', 'First semester'],
  ['second', 'Second semester'],
  ['all', 'All semesters'],
]);
const pretty = (value) => names.get(value) || value || 'Not set';
const scoped = (rows, level, term) =>
  rows.filter((r) => r.level === level && (term === 'all' || r.semester === term));
function courseName(row, rows) {
  if (row.course === 'relevant materials') return 'Relevant materials';
  const list = scoped(rows, row.level, row.semester),
    key = (row.course || '').toLowerCase();
  const match = list.find((r) => r.key.toLowerCase() === key);
  if (!match) return row.course || 'Course not set';
  return list.some((r) => r.key !== match.key && r.name.toLowerCase() === match.name.toLowerCase())
    ? match.name + ' · ' + (match.curriculum_name || 'Existing desk')
    : match.name;
}
const placement = (r, rows) => [pretty(r.level), pretty(r.semester), courseName(r, rows)].join(' / ');

// Created only after the current admin opens Edit. The review and the form are two states of
// one native dialog. No private controls, form values or permissions are stored on the device.
export function editApprovedMaterial(client, { actor, item, catalog, visible }) {
  if (!visible() || item?.status !== 'approved') return null;
  const d = document.createElement('dialog');
  if (typeof d.showModal !== 'function')
    throw Error('Use a browser with dialog support to edit this material.');
  d.className = 'library-editor';
  d.setAttribute('aria-labelledby', 'library-edit-heading');
  // All record and catalogue strings are assigned with textContent, value or new Option below.
  d.innerHTML = `<form novalidate>
    <p class="le-kicker">Course Library · Approved material</p>
    <h2 id="library-edit-heading" tabindex="-1">Edit material</h2>
    <p class="le-file"></p>
    <div class="le-fields">
      <label class="le-field">Title<input name="title" type="text" maxlength="240" autocomplete="off" required></label>
      <div class="le-placement"><strong>Current placement</strong><p class="le-current"></p>
        <label class="le-switch"><input type="checkbox" name="move" aria-controls="library-edit-placement">Change course, level or semester</label></div>
      <div id="library-edit-placement" class="le-selects" hidden>
        <label class="le-field">Level<select name="level"></select></label>
        <label class="le-field">Semester<select name="semester"></select></label>
        <label class="le-field le-full">Course<select name="course"></select></label>
        <p class="le-hint le-full" role="status"></p><button class="le-retry" type="button" hidden>Retry course list</button>
      </div>
    </div>
    <div class="le-summary" hidden></div>
    <p class="le-note">Only the details change. The PDF stays approved and its share link stays the same.</p>
    <p class="le-message" role="status" aria-live="polite"></p>
    <div class="le-actions"><button type="button" class="le-cancel">Cancel</button><button type="button" class="le-back" hidden>Back</button><button type="submit" class="le-primary">Review changes</button></div>
  </form>`;
  const $ = (s) => d.querySelector(s),
    form = $('form'),
    { title, move, level, semester, course } = form.elements;
  const heading = $('h2'),
    fields = $('.le-fields'),
    summary = $('.le-summary'),
    controls = $('.le-selects');
  const message = $('.le-message'),
    hint = $('.le-hint'),
    retry = $('.le-retry');
  const back = $('.le-back'),
    submit = $('.le-primary'),
    cancel = $('.le-cancel');
  const initialTitle = item.material_name || item.file_name.replace(/\.pdf$/i, '');
  title.value = initialTitle;
  $('.le-file').textContent = 'File: ' + item.file_name;
  let rows = catalog,
    listState = 'idle',
    phase = 'edit',
    answer,
    ended = false,
    resolve;
  const result = new Promise((r) => {
    resolve = r;
  });
  const active = () => !ended && d.open && visible();
  const finish = (value) => {
    if (ended) return;
    ended = true;
    answer?.(false);
    answer = null;
    if (d.open) d.close();
    d.remove();
    resolve(value);
  };
  $('.le-current').textContent = placement(item, rows);
  for (const [select, options, blank, current] of [
    [level, levels, 'Choose level', item.level],
    [semester, terms, 'Choose semester', item.semester],
  ]) {
    select.replaceChildren(new Option(blank, ''), ...options.map((v) => new Option(pretty(v), v)));
    select.value = options.includes(current) ? current : '';
  }
  function courses(keep = '') {
    retry.hidden = true;
    const general = level.value === 'relevant';
    if (general) semester.value = 'all';
    semester.disabled = general || !level.value;
    course.disabled = true;
    if (general) {
      course.replaceChildren(new Option('Relevant materials', 'relevant materials'));
      hint.textContent = 'Available across all levels and semesters.';
      return;
    }
    if (!level.value || !semester.value || listState !== 'ready') {
      const failed = listState === 'failed';
      course.replaceChildren(new Option('Choose course', ''));
      hint.textContent = failed
        ? 'Could not load courses. Retry, or keep the current placement.'
        : listState === 'loading'
          ? 'Loading courses…'
          : 'Choose a level and semester first.';
      if(failed)globalThis.LHTone?.(hint,'error');
      retry.hidden = !failed;
      return;
    }
    const list = scoped(rows, level.value, semester.value),
      groups = new Map(),
      counts = new Map();
    for (const r of list) {
      const k = r.key.toLowerCase();
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    for (const r of list) {
      if (counts.get(r.key.toLowerCase()) !== 1) continue; // ambiguous all-semester key
      const label = r.curriculum_name || 'Existing desk courses';
      if (!groups.has(label)) {
        const g = document.createElement('optgroup');
        g.label = label;
        groups.set(label, g);
      }
      groups.get(label).append(new Option(r.name, r.key));
    }
    const original = level.value === item.level && semester.value === item.semester ? item.course : '';
    course.replaceChildren(new Option('Choose course', ''), ...groups.values());
    if (original && !Array.from(course.options).some((o) => o.value === original))
      course.add(new Option(original + ' (current placement)', original));
    course.value = keep || original || '';
    if (course.selectedIndex < 0) course.selectedIndex = 0;
    course.disabled = course.options.length === 1;
    hint.textContent = [...counts.values()].some((n) => n > 1)
      ? 'Choose a specific semester for courses shared by both semesters.'
      : course.disabled
        ? 'No published courses for this selection.'
        : '';
  }
  async function loadCourses() {
    listState = 'loading';
    courses();
    try {
      const fresh = await readCatalog(client);
      if (!active()) return;
      rows = fresh;
      listState = 'ready';
    } catch {
      if (!active()) return;
      listState = 'failed';
    }
    if (phase === 'edit') courses();
  }
  move.onchange = () => {
    controls.hidden = !move.checked;
    message.textContent = '';
    if (move.checked && listState === 'idle') void loadCourses();
    else if (move.checked) courses(course.value);
  };
  level.onchange = () => {
    semester.value = level.value === 'relevant' ? 'all' : '';
    courses();
  };
  semester.onchange = () => courses();
  retry.onclick = () => void loadCourses();
  const diffLine = (label, before, after) => {
    const group = document.createElement('section'),
      h = document.createElement('h3');
    h.textContent = label;
    group.append(h);
    for (const [key, text] of [
      ['Before', before],
      ['After', after],
    ]) {
      const p = document.createElement('p'),
        caption = document.createElement('strong');
      caption.textContent = key;
      p.append(caption, document.createTextNode(text));
      group.append(p);
    }
    summary.append(group);
  };
  const focusHeading = () => heading.focus({ preventScroll: true });
  const resume = () => {
    phase = 'edit';
    heading.textContent = 'Edit material';
    fields.hidden = false;
    summary.hidden = true;
    back.hidden = true;
    submit.textContent = 'Review changes';
    message.textContent = '';
    if (move.checked) courses(course.value);
    focusHeading();
  };
  cancel.onclick = () => finish(null);
  back.onclick = () => {
    if (phase === 'review' && answer) {
      answer(false);
      answer = null;
    }
  };
  d.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (phase !== 'saving') finish(null);
  });
  d.addEventListener('close', () => finish(null));
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!active()) return finish(null);
    if (phase === 'review') {
      if (!answer) return;
      phase = 'saving';
      back.hidden = true;
      cancel.disabled = submit.disabled = true;
      submit.textContent = 'Saving…';
      message.textContent = 'Saving the reviewed details…';
      answer(true);
      answer = null;
      return;
    }
    if (phase !== 'edit') return;
    try {
      const values = {};
      if (title.value !== initialTitle) values.material_name = title.value;
      if (move.checked) {
        if (level.value !== 'relevant' && (course.disabled || !course.value))
          throw Error('Choose a published course or keep the current placement.');
        if (level.value !== item.level || semester.value !== item.semester || course.value !== item.course)
          Object.assign(values, { level: level.value, semester: semester.value, course: course.value });
      }
      const patch = approvedChanges(item, values),
        next = { ...item, ...patch };
      const saved = await reviewMaterial(
        client,
        { actor, item, action: 'editApproved', values, visible: active },
        () => {
          phase = 'review';
          message.textContent = '';
          heading.textContent = 'Review changes';
          fields.hidden = true;
          summary.hidden = false;
          summary.replaceChildren();
          if ('material_name' in patch) diffLine('Title', initialTitle, next.material_name);
          if (['level', 'semester', 'course'].some((k) => k in patch))
            diffLine('Placement', placement(item, rows), placement(next, rows));
          back.hidden = false;
          submit.textContent = 'Save changes';
          focusHeading();
          return new Promise((r) => {
            answer = r;
          });
        },
      );
      if (!active()) return finish(null);
      if (saved) finish({ row: saved, catalog: listState === 'ready' ? rows : null });
      else resume();
    } catch (err) {
      if (!active()) return finish(null);
      if (phase === 'saving') {
        phase = 'unconfirmed';
        heading.textContent = 'Save not confirmed';
        back.hidden = submit.hidden = true;
        cancel.disabled = false;
        cancel.textContent = 'Close';
        focusHeading();
        message.textContent = /reload/i.test(err.message || '')
          ? err.message
          : (err.message || 'The request did not finish.') +
            ' Reload the Library to check before trying again.';
        globalThis.LHTone?.(message,'error');
      } else {message.textContent = err.message || 'Check the material details.';globalThis.LHTone?.(message,'warning');}
    }
  };
  document.body.append(d);
  try {
    d.showModal();
    focusHeading();
  } catch (err) {
    finish(null);
    throw err;
  }
  return result;
}
