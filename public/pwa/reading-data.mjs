// Explicit projections: no session, profile, role, moderation row, HTML or signed URL is saved.
export const pdfData = (m) => ({
  kind: 'pdf',
  id: m.id,
  title: m.title,
  version: m.version,
  course: m.course,
  level: m.level,
  semester: m.semester,
});
export const inventory = (rows) => ({
  kind: 'library',
  title: 'Library catalogue',
  rows: rows.map((m) => ({
    id: m.id,
    title: m.material_name || m.file_name,
    course: m.course,
    level: m.level,
    semester: m.semester,
  })),
});
export const calendar = (term) => ({
  kind: 'calendar',
  title: 'Academic calendar',
  term: term
    ? {
        year: term.session_year,
        semester: term.semester,
        start: term.semester_start,
        exams: term.exam_start,
        end: term.exam_end,
      }
    : null,
});
export const scopeKey = ({ level, semester }) => level + '/' + semester;
export const deskData = (r, d) => ({
  kind: 'desk',
  title: r.level + ' · ' + r.semester + ' semester',
  level: r.level,
  semester: r.semester,
  view: d, // validated managedDesk output: public course/resource fields only, no account, roles or signed links.
  courses: (d.courses || []).map((c) => ({
    id: c.courseId,
    slug: c.id,
    name: c.listLabel || c.name,
    code: c.code || '',
    units: c.units ?? null,
    resources: c.resources.map((x) => ({
      label: x.label,
      library: x.library || null,
      target: /^\.\/(legal-method-past|method_ratio)\.html$/.test(x.href) ? x.href.slice(2) : null,
    })),
  })),
});
export const cardData = (r, d, c, n) => ({
  kind: 'image',
  id: c.id,
  title: d.name + ' · Card ' + (n + 1),
  level: r.level,
  semester: r.semester,
  course: d.course,
  name: d.name,
  position: n,
  version: c.asset,
});
export async function completePDF(r) {
  if (r.status !== 200 || r.headers.has('Content-Range'))
    throw Error('The PDF was incomplete. Reopen it online.');
  const bytes = await r.blob(),
    length = r.headers.get('Content-Length');
  if (
    (length !== null && !r.headers.get('Content-Encoding') && Number(length) !== bytes.size) ||
    !(await bytes.slice(0, 1024).text()).includes('%PDF-') ||
    !(await bytes.slice(-2048).text()).trimEnd().endsWith('%%EOF')
  )
    throw Error('A complete PDF was not received. Nothing was saved.');
  return bytes.slice(0, bytes.size, 'application/pdf');
}
export const deckIndex = (r, decks) => ({
  kind: 'deck',
  title: r.level + ' · ' + r.semester + ' semester flashcards',
  level: r.level,
  semester: r.semester,
  decks: decks
    .filter((d) => d.cards.length)
    .map((d) => ({
      course: d.course,
      name: d.name,
      curriculum: d.curriculum || null,
      cards: d.cards.map(({ id, asset, bytes }) => ({ id, asset, bytes })),
    })),
});
