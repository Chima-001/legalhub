// IDs only. The current authenticated catalogue supplies every label and destination.
function savedIds(raw) {
  try {
    const ids = raw && raw.length <= 4096 ? JSON.parse(raw) : null;
    return Array.isArray(ids) ? ids : [];
  } catch {
    return [];
  }
}

export function createDeskRecents(pathname, storage = () => window.localStorage) {
  const desks = new Map();
  return function recentCourses(reader, route, listed, opened = null) {
    if (typeof reader !== 'string' || !reader || !route || !listed.size) return [];
    const key =
      'legalhub:desk-recents:v1:' + JSON.stringify([pathname, reader, route.level, route.semester]);
    if (!desks.has(key)) desks.set(key, { ids: [], memoryOnly: false });
    const desk = desks.get(key);

    // Read on restore and before each open so ordinary visits from another tab count too.
    if (!desk.memoryOnly) {
      try {
        desk.ids = savedIds(storage().getItem(key));
      } catch {
        desk.memoryOnly = true;
      }
    }
    const adding = listed.has(opened);
    const next = adding ? [opened] : [];
    for (const id of desk.ids) {
      if (listed.has(id) && !next.includes(id)) next.push(id);
      if (next.length === 4) break;
    }
    desk.ids = next;
    if (adding && !desk.memoryOnly) {
      try {
        storage().setItem(key, JSON.stringify(next));
      } catch {
        // A locked store or full quota must not break the desk or lose this document's list.
        desk.memoryOnly = true;
      }
    }
    return next;
  };
}
