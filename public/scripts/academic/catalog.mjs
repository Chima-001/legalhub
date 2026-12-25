import { LEVELS, TERMS, readIndex, readTerm } from './desk-data.mjs';
const fail = () => {
  throw Error('Invalid course catalogue.');
};
const id = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const text = (s, n, min = 1) =>
  typeof s === 'string' &&
  s.length >= min &&
  s.length <= n &&
  s === s.trim() &&
  !/[\u0000-\u001f\u007f]/u.test(s);
export async function readCatalog(client, level = null, semester = null, includeArchived = false) {
  return requestRows(
    client,
    'lh_course_list',
    { p_level: level, p_semester: semester, p_include_archived: includeArchived },
    level,
    semester,
    includeArchived,
  );
}
// Only a complete, signed-in read can replace a previously saved desk. Directory clients stay on their original RPC.
export async function readDeskCourses(client, level, semester) {
  const rows = await requestRows(
    client,
    'lh_desk_courses',
    { p_level: level, p_semester: semester },
    level,
    semester,
    false,
  );
  if (rows.some((r) => r.resource_rows !== null && !validShortcuts(r.resource_rows))) fail();
  return rows;
}
async function requestRows(client, name, args, level, semester, includeArchived) {
  const abort = new AbortController(),
    timer = setTimeout(() => abort.abort(), 12000);
  try {
    const q = client.rpc(name, args);
    const { data, error } = await (q.abortSignal ? q.abortSignal(abort.signal) : q);
    if (error) throw error;
    if (!Array.isArray(data)) fail();
    const seen = new Set(),
      keys = new Set();
    for (const row of data) {
      if (
        !row ||
        typeof row.id !== 'string' ||
        !id.test(row.id) ||
        !LEVELS.includes(row.level) ||
        !TERMS.includes(row.semester) ||
        (level && row.level !== level) ||
        (semester && row.semester !== semester) ||
        typeof row.slug !== 'string' ||
        !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(row.slug) ||
        !text(row.name, 120) ||
        !text(row.code, 32, 0) ||
        !text(row.key, 120) ||
        !(
          (row.curriculum_id === null && row.curriculum_name === null) ||
          (typeof row.curriculum_id === 'string' &&
            id.test(row.curriculum_id) &&
            text(row.curriculum_name, 100))
        ) ||
        (row.units != null && (typeof row.units !== 'string' || !/^[1-9][0-9]*$/.test(row.units))) ||
        typeof row.archived !== 'boolean' ||
        (!includeArchived && row.archived) ||
        !Number.isSafeInteger(row.revision) ||
        row.revision < 1
      )
        fail();
      const k = [row.level, row.semester, row.key.toLowerCase()].join(':');
      if (seen.has(row.id) || keys.has(k)) fail();
      seen.add(row.id);
      keys.add(k);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}
// Typed destinations only. A PDF shortcut contains its Library ID, never a file key, signed URL or bytes.
export const casePage = './method_ratio.html',
  pastPage = './legal-method-past.html',
  cbtBase = 'https://legalhub-law.web.app/';
export const pdfTarget = (s) =>
  typeof s === 'string' && s.startsWith('pdf:') && id.test(s.slice(4)) && s === s.toLowerCase();
export const cbtTarget = (s) =>
  typeof s === 'string' &&
  (s === cbtBase ||
    (/^https:\/\/legalhub-law\.web\.app\/\?course=[A-Za-z0-9_-]{1,100}&mode=course$/.test(s) &&
      !/\s/.test(s)));
export function validShortcuts(rows) {
  return (
    Array.isArray(rows) &&
    rows.length <= 40 &&
    rows.every(
      (r) =>
        r &&
        typeof r === 'object' &&
        !Array.isArray(r) &&
        Object.keys(r).every((k) => ['label', 'target', 'count', 'copy', 'live'].includes(k)) &&
        text(r.label, 160) &&
        [...r.label].length <= 80 &&
        (['library', 'note', casePage, pastPage].includes(r.target) ||
          pdfTarget(r.target) ||
          cbtTarget(r.target)) &&
        (!('count' in r) || (Number.isInteger(r.count) && r.count >= 0 && r.count <= 999999)) &&
        (!('copy' in r) || typeof r.copy === 'boolean') &&
        (!r.copy || r.target !== 'note') &&
        (!('live' in r) || typeof r.live === 'boolean') &&
        (!r.live || r.count !== undefined),
    )
  );
}
export function defaultShortcuts(original) {
  return (
    original?.resources?.map(({ library, href, ...fields }) => ({
      ...fields,
      target: library ? 'library' : href || 'note',
    })) ?? [{ label: 'Course materials', target: 'library' }]
  );
}
function resourceView({ target, ...fields }, key) {
  if (target === 'library') return { ...fields, library: key };
  if (target === 'note') return fields;
  return {
    ...fields,
    href: pdfTarget(target) ? './pdf.html?level=all&material=' + target.slice(4) : target,
  };
}
// Inherit only the actual listing's authored rows. An explicit [] must never restore a removed shortcut.
export function managedDesk(readJSON, readRows) {
  const files = new Map();
  function file(name, check) {
    if (!files.has(name))
      files.set(
        name,
        Promise.resolve()
          .then(() => readJSON(name))
          .then((v) => {
            check(v);
            return v;
          })
          .catch((e) => {
            files.delete(name);
            throw e;
          }),
      );
    return files.get(name);
  }
  return async (route) => {
    const { level, semester } = route;
    if (!LEVELS.includes(level) || !TERMS.includes(semester)) fail();
    const [idx, rows] = await Promise.all([file('index.json', readIndex), readRows(level, semester)]);
    const entry = idx[level];
    if (!rows.length) return { intro: entry.intro, published: false };
    const base = entry.published.includes(semester)
      ? await file(`${level.toLowerCase()}-${semester}.json`, (v) => readTerm(v, route))
      : { ...route, courses: [] };
    const previous = new Map(base.courses.map((c) => [c.id, c]));
    const counts = new Map();
    for (const r of rows) counts.set(r.name.toLowerCase(), (counts.get(r.name.toLowerCase()) || 0) + 1);
    const courses = rows.map((r) => {
      const orig = previous.get(r.slug),
        c = { ...orig, id: r.slug, name: r.name, courseId: r.id, units: r.units ?? null };
      if (!orig || orig.name !== r.name) c.title = r.name;
      if (r.curriculum_name) {
        c.curriculumId = r.curriculum_id;
        c.curriculumName = r.curriculum_name;
      }
      if (counts.get(r.name.toLowerCase()) > 1) {
        c.listLabel = r.name + ' · ' + (r.curriculum_name || 'Existing desk');
        c.title = c.listLabel;
      }
      if (r.code) c.code = r.code;
      else delete c.code;
      if (orig && r.code !== (orig.code || '')) delete c.tileCode;
      const shortcuts = r.resource_rows ?? defaultShortcuts(orig);
      if (!validShortcuts(shortcuts)) fail();
      c.resources = shortcuts.map((row) => resourceView(row, r.key));
      if (r.resource_rows != null) {
        // A static template tally or “nothing uploaded” message no longer describes this edited list.
        delete c.badge;
        delete c.badgeActive;
        delete c.request;
      }
      return c;
    });
    const active = new Set(courses.map((c) => c.id));
    const indexOrder = [
      ...new Set([...(base.indexOrder || []).filter((k) => active.has(k)), ...active]),
    ];
    return {
      intro: entry.intro,
      published: true,
      ...readTerm({ ...base, courses, indexOrder }, route, true),
    };
  };
}
