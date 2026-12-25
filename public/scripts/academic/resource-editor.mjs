import {
  casePage,
  pastPage,
  cbtBase,
  pdfTarget,
  cbtTarget,
  validShortcuts,
  defaultShortcuts,
} from './catalog.mjs';
import { readTerm, deskHref } from './desk-data.mjs';

// Private-page module. Drafts and PDF choices stay in this document; never queue a write.
const $ = (name) => document.getElementById('resource-' + name),
  panel = $('panel');
if (panel) mount();
function mount() {
  let context = null,
    seq = 0,
    model = null,
    selected = -1,
    busy = false;
  const visible = () =>
    panel.open &&
    document.getElementById('panel-courses').open &&
    !document.getElementById('settings-workspace').hidden;
  const current = (t) =>
    t === seq && visible() && !!context && !context.row.archived && navigator.onLine !== false;
  const same = (a, b) =>
    a &&
    b &&
    a.label === b.label &&
    a.target === b.target &&
    a.count === b.count &&
    !!a.copy === !!b.copy &&
    !!a.live === !!b.live;
  const say = (text, tone) => {
    $('status').textContent = text;
    if (tone === 'success') globalThis.LHExpireReceipt?.($('status'));
    else globalThis.LHTone?.($('status'), tone);
  };
  function clear() {
    seq++;
    model = null;
    busy = false;
    selected = -1;
    $('fields').hidden = $('fields').disabled = true;
    $('list').replaceChildren();
    $('pdf').replaceChildren();
    $('form').reset();
    $('save').disabled = true;
    $('reload').hidden = true;
    $('reload').disabled = false;
    say('');
    const r = context?.row;
    $('desk').hidden = !r || r.archived;
    if (!$('desk').hidden) $('desk').href = deskHref(r) + '#courses';
    else $('desk').removeAttribute('href');
    $('context').textContent = !r
      ? 'Choose an existing course above to manage its shortcuts.'
      : r.archived
        ? 'Restore this course before editing its resources.'
        : [r.name, r.code, r.curriculum_name, r.level, r.semester + ' semester']
            .filter(Boolean)
            .join(' · ');
  }
  async function rpc(name, args) {
    const stop = new AbortController(),
      timer = setTimeout(() => stop.abort(), 12000);
    try {
      const q = supabaseClient.rpc(name, args),
        { data, error } = await (q.abortSignal ? q.abortSignal(stop.signal) : q);
      if (error) throw error;
      return data;
    } finally {
      clearTimeout(timer);
    }
  }
  async function defaults(r) {
    if (r.level !== '100L' || r.semester !== 'second') return defaultShortcuts();
    const stop = new AbortController(),
      timer = setTimeout(() => stop.abort(), 12000);
    try {
      const res = await fetch(new URL('../../data/semester-desks/100l-second.json', import.meta.url), {
        cache: 'no-cache',
        credentials: 'omit',
        redirect: 'error',
        signal: stop.signal,
      });
      if (!res.ok) throw Error('Course defaults unavailable.');
      const data = await res.json();
      readTerm(data, r);
      return defaultShortcuts(data.courses.find((c) => c.id === r.slug));
    } finally {
      clearTimeout(timer);
    }
  }
  function failed(err, writing) {
    model = null;
    busy = false;
    $('fields').disabled = true;
    $('reload').disabled = false;
    $('reload').hidden = false;
    const code = err?.code;
    say(
      code === '40001'
        ? 'These shortcuts or the course changed. Reload resources before editing again.'
        : code === '42501'
          ? 'Administrator access or account changed. Recheck access before editing.'
          : ['PGRST202', '42883', '42703'].includes(code)
            ? 'Course resource saving is not enabled on this database. Contact the site owner.'
            : code === '22023'
              ? 'A destination or value is no longer valid. Reload resources and review your choice.'
              : writing
                ? 'Could not confirm the save. Reload resources to see what was saved before trying again.'
                : 'Could not load resources. Reconnect and reload resources.',
      'warning',
    );
  }
  async function load() {
    clear();
    if (!visible() || !context || context.row.archived) return;
    if (navigator.onLine === false) {
      say('Connect to manage resources. No changes are queued.', 'warning');
      return;
    }
    const { actor, row } = context,
      t = seq;
    say('Loading resources…');
    try {
      const data = await rpc('lh_course_resource_editor', { p_actor: actor, p_course: row.id });
      if (!current(t)) return;
      if (data?.course !== row.id || data.listing_revision !== row.revision) throw { code: '40001' };
      const rows = data.rows === null ? await defaults(row) : data.rows;
      if (!current(t)) return;
      if (
        !Number.isSafeInteger(data.revision) ||
        data.revision < 0 ||
        (data.revision === 0) !== (data.rows === null) ||
        !validShortcuts(rows) ||
        !Array.isArray(data.materials) ||
        !data.materials.every(
          (m) => m && pdfTarget('pdf:' + m.id) && typeof m.title === 'string' && m.title.length > 0,
        )
      )
        throw Error('Incomplete resources');
      model = { rows, revision: data.revision, materials: data.materials };
      $('fields').disabled = $('fields').hidden = false;
      $('reload').hidden = false;
      select(-1);
      say('');
    } catch (e) {
      if (current(t)) failed(e, false);
    }
  }
  function select(i, focus = false) {
    if (!model) return;
    selected = i;
    const r = model.rows[i],
      target = r?.target ?? 'library';
    const buttons = model.rows.map((item, n) => {
      const li = document.createElement('li'),
        b = document.createElement('button'),
        index = document.createElement('span'),
        name = document.createElement('span');
      b.type = 'button';
      index.className = 'resource-index';
      index.textContent = String(n + 1).padStart(2, '0');
      name.textContent = item.label;
      b.append(index, name);
      b.setAttribute('aria-pressed', String(i === n));
      b.addEventListener('click', () => {
        if (!busy) {
          say('');
          select(n, true);
        }
      });
      li.append(b);
      return li;
    });
    $('list').replaceChildren(...buttons);
    $('empty').hidden = buttons.length !== 0;
    $('new').disabled = model.rows.length >= 40;
    $('new').textContent = $('new').disabled
      ? '40 shortcuts listed · edit or remove one first'
      : '+ Add a resource';
    $('heading').textContent = r ? 'Edit resource ' + (i + 1) : 'New resource';
    $('kind').value = pdfTarget(target) ? 'pdf' : cbtTarget(target) ? 'cbt' : target;
    const matches = model.materials.some((m) => 'pdf:' + m.id === target);
    $('pdf').replaceChildren(
      new Option('Choose an approved PDF', ''),
      ...model.materials.map((m) => new Option(m.title, 'pdf:' + m.id)),
    );
    if (pdfTarget(target) && !matches)
      $('pdf').options.add(new Option('Previously linked PDF · no longer available', target));
    $('pdf').value = pdfTarget(target) ? target : '';
    $('cbt').value = cbtTarget(target) ? target : '';
    $('label').value = r?.label ?? '';
    $('count').value = r?.count ?? '';
    $('copy').checked = r?.copy === true;
    $('ops').hidden = !r;
    reflect();
    if (focus) $('label').focus();
  }
  function normalizeTest(value) {
    const raw = value.trim();
    if (raw === cbtBase.slice(0, -1)) return cbtBase;
    if (cbtTarget(raw)) return raw;
    const m = /^https:\/\/legalhub-law\.web\.app\/\?mode=course&course=([A-Za-z0-9_-]{1,100})$/.exec(
      raw,
    );
    return m ? cbtBase + '?course=' + m[1] + '&mode=course' : '';
  }
  function draft() {
    const k = $('kind').value,
      raw = $('count').value.trim(),
      target = k === 'pdf' ? $('pdf').value : k === 'cbt' ? normalizeTest($('cbt').value) : k;
    const r = { label: $('label').value.trim(), target };
    if (raw !== '') {
      if (!/^\d{1,6}$/.test(raw)) return null;
      r.count = Number(raw);
      // Keep legacy emphasis when its count is unchanged. New positive counts are emphasized.
      if (model.rows[selected]?.count === r.count ? model.rows[selected].live : r.count > 0)
        r.live = true;
    }
    if (k !== 'note' && $('copy').checked) r.copy = true;
    if (
      (k === 'pdf' && !model.materials.some((m) => 'pdf:' + m.id === target)) ||
      (k === 'cbt' && !cbtTarget(target))
    )
      return null;
    return validShortcuts([r]) ? r : null;
  }
  function reflect() {
    if (!model) return;
    const k = $('kind').value,
      r = model.rows[selected];
    $('pdf-field').hidden = k !== 'pdf';
    $('cbt-field').hidden = k !== 'cbt';
    $('copy').disabled = k === 'note';
    $('help').textContent =
      k === 'pdf'
        ? model.materials.length
          ? 'Choose an approved Library item assigned to this course.'
          : 'No approved PDFs found for this course. Use Upload Material, choose this course, then approve the upload.'
        : k === 'cbt'
          ? 'Paste a LegalHub CBT link you have opened and checked: the practice home or a course test.'
          : k === 'library'
            ? 'Opens the Library filtered to this course, level and semester.'
            : k === 'note'
              ? 'Students see the label and optional count, without a link.'
              : 'Opens the named Legal Method study page. Choose it only if it belongs in this course.';
    const d = draft(),
      dirty = !same(r, d);
    $('save').textContent = r ? 'Save changes' : 'Add resource';
    $('save').disabled = busy || !d || !dirty || (!r && model.rows.length >= 40);
    $('up').disabled = busy || selected <= 0 || dirty;
    $('down').disabled = busy || !r || selected >= model.rows.length - 1 || dirty;
    // A withdrawn PDF must still be removable even though its draft is no longer publishable.
    $('remove').disabled = busy || !r;
  }
  async function write(action) {
    const t = seq;
    if (!current(t) || busy || !model) return;
    const { actor, row } = context,
      next = [...model.rows],
      old = next[selected];
    let pick = selected;
    if (action === 'save') {
      if ($('save').disabled) return;
      const d = draft();
      if (!d) return;
      if (old) next[selected] = d;
      else {
        pick = next.length;
        next.push(d);
      }
    } else if (action === 'remove') {
      if (
        !old ||
        !confirm(
          `Remove “${old.label}” from ${row.name}? Only the shortcut is removed; its content is kept.`,
        )
      )
        return;
      next.splice(selected, 1);
      pick = -1;
    } else {
      if (!old || !['up', 'down'].includes(action) || $(action).disabled) return;
      pick += action === 'up' ? -1 : 1;
      [next[selected], next[pick]] = [next[pick], next[selected]];
    }
    if (!validShortcuts(next)) return;
    busy = true;
    $('fields').disabled = true;
    $('reload').disabled = true;
    say('Saving resources…');
    try {
      const who = await supabaseClient.auth.getUser();
      if (!current(t)) return;
      if (who.error || who.data?.user?.id !== actor) throw { code: '42501' };
      const rev = await rpc('lh_save_course_resources', {
        p_actor: actor,
        p_course: row.id,
        p_listing_revision: row.revision,
        p_revision: model.revision,
        p_rows: next,
      });
      if (!current(t)) return;
      if (
        rev !== model.revision + 1 &&
        !(
          rev === model.revision &&
          next.length === model.rows.length &&
          next.every((v, i) => same(v, model.rows[i]))
        )
      )
        throw Error('Unconfirmed revision');
      model.rows = next;
      model.revision = rev;
      busy = false;
      $('fields').disabled = false;
      $('reload').disabled = false;
      select(pick);
      say(
        action === 'remove'
          ? 'Shortcut removed. Its content was kept.'
          : action === 'save'
            ? old
              ? 'Resource updated.'
              : 'Resource added.'
            : 'Resource order saved.',
        'success',
      );
    } catch (e) {
      if (current(t)) failed(e, true);
    }
  }
  $('new').onclick = () => {
    if (model && !busy) {
      say('');
      select(-1, true);
    }
  };
  for (const n of ['kind', 'pdf', 'copy']) $(n).addEventListener('change', reflect);
  for (const n of ['count', 'cbt', 'label']) $(n).addEventListener('input', reflect);
  $('form').onsubmit = (e) => {
    e.preventDefault();
    void write('save');
  };
  for (const n of ['up', 'down', 'remove']) $(n).onclick = () => void write(n);
  $('reload').onclick = () => {
    if (!busy) document.getElementById('course-reload').click();
  };
  panel.addEventListener('toggle', () => void load());
  document.addEventListener('lh:resource-course', (e) => {
    context = e.detail;
    void load();
  });
  document.addEventListener('lh:admin-session', () => {
    context = null;
    panel.open = false;
    clear();
  });
  addEventListener('offline', () => {
    clear();
    say('Connect to manage resources. No changes are queued.', 'warning');
  });
  addEventListener('online', () => {
    if (visible()) void load();
  });
}
