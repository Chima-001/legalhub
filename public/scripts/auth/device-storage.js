// Local management only. No cloud object keys, deletes, sign-outs or storage-policy changes.
(() => {
  const byId = (id) => document.getElementById(id),
    panel = byId('device-files');
  if (!panel) return;
  const S = window.LHShelf,
    P = window.LHSession,
    list = byId('saved-files'),
    size = byId('saved-size'),
    result = byId('storage-result'),
    clear = byId('clear-saved');
  const kinds = {
    pdf: 'PDF',
    image: 'Course image',
    deck: 'Flashcard index',
    calendar: 'Calendar',
    desk: 'Semester desk',
    library: 'Library index',
    questions: 'Past questions',
  };
  let generation = 0,
    rendered = null,
    leaving = false;
  const bytes = (n) =>
    n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KiB` : `${(n / 1048576).toFixed(1)} MiB`;
  function reset() {
    ++generation;
    rendered = null;
    clear.disabled = true;
    list.replaceChildren();
    size.textContent = '';
    result.textContent = '';
  }
  const current = (n) => !leaving && panel.open && n === generation;
  async function refresh() {
    reset();
    const n = generation;
    if (!current(n) || !document.documentElement.dataset.sessionView) return;
    size.textContent = 'Checking saved reading…';
    try {
      if (!S || !P) throw Error();
      const t = P.offlinePage() ? S.fence() : await window.LHReading?.ticket();
      if (!current(n)) return;
      S.check(t);
      const rows = await S.list(t);
      S.check(t);
      if (!current(n)) return;
      const content = document.createDocumentFragment();
      for (const r of rows) {
        const li = document.createElement('li'),
          label = document.createElement('span'),
          meta = document.createElement('small'),
          btn = document.createElement('button');
        label.className = 'storage-label';
        label.textContent = r.title;
        meta.textContent = (kinds[r.kind] || 'Reading item') + ' · ' + bytes(r.size);
        label.append(meta);
        btn.type = 'button';
        btn.textContent = 'Remove';
        btn.setAttribute('aria-label', 'Remove ' + r.title);
        btn.onclick = () => void change(t, r);
        li.append(label, btn);
        content.append(li);
      }
      list.replaceChildren(content);
      rendered = t;
      clear.disabled = !rows.length;
      size.textContent = rows.length
        ? `${rows.length} saved ${rows.length === 1 ? 'item' : 'items'} · ${bytes(rows.reduce((n, r) => n + r.size, 0))} used`
        : 'No reading saved for this account on this device.';
    } catch {
      if (current(n))
        size.textContent =
          'Saved reading is unavailable. Reopen this setting after signing in or unlocking your reading.';
    }
  }
  async function change(t, row) {
    const n = generation;
    if (!t || t !== rendered || !current(n)) return;
    try {
      S.check(t);
      const message = row
        ? `Remove the local copy of “${row.title}”? The online original will not change.`
        : 'Clear all saved reading for your account on this device? Online files and other accounts will not change.';
      if (!confirm(message) || !current(n)) return;
      S.check(t);
      rendered = null;
      clear.disabled = true;
      list.querySelectorAll('button').forEach((b) => (b.disabled = true));
      const removed = row ? await S.remove(t, row.key, row.stamp) : (await S.forget(t), true);
      if (!current(n)) return;
      S.check(t);
      await refresh();
      if (t !== rendered || !panel.open || leaving) return;
      result.textContent = removed
        ? row
          ? 'Local copy removed.'
          : 'Your saved reading was cleared.'
        : 'That copy changed. Review the updated list.';
      if (removed) window.LHExpireReceipt?.(result);
      else window.LHTone?.(result, 'warning');
      (list.querySelector('button') || panel.querySelector('summary')).focus({ preventScroll: true });
    } catch {
      if (current(n)) {
        await refresh();
        if (rendered === t) {
          result.textContent = 'Removal was not confirmed. Check the list before trying again.';
          window.LHTone?.(result, 'error');
        }
      }
    }
  }
  clear.onclick = () => void change(rendered, null);
  panel.addEventListener('toggle', refresh);
  document.addEventListener('lh:session-ready', refresh);
  for (const e of ['lh:session-change', 'lh:shelf-change']) addEventListener(e, refresh);
  for (const e of ['lh:live-exit', 'lh:closing-device', 'pagehide'])
    addEventListener(e, () => {
      leaving = true;
      reset();
    });
  addEventListener('pageshow', (e) => {
    if (e.persisted) {
      leaving = false;
      void refresh();
    }
  });
})();
