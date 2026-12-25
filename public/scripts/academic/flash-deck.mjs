// Semester course-image directory and member-authorized image reads.
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export async function readDecks(client, { level, semester }) {
  const abort = new AbortController(),
    timer = setTimeout(() => abort.abort(), 12000);
  let data, error;
  try {
    const q = client.rpc('lh_flash_desks', { p_level: level, p_semester: semester });
    ({ data, error } = await (q.abortSignal ? q.abortSignal(abort.signal) : q));
  } finally {
    clearTimeout(timer);
  }
  if (error) throw error;
  if (
    error ||
    !Array.isArray(data) ||
    !data.every(
      (d) =>
        uuid.test(d.course) &&
        typeof d.name === 'string' &&
        Number.isInteger(d.revision) &&
        Array.isArray(d.cards) &&
        d.cards.every(
          (c) =>
            uuid.test(c.id) &&
            uuid.test(c.asset) &&
            Number.isInteger(c.bytes) &&
            c.bytes > 0 &&
            c.bytes <= 307200,
        ),
    )
  )
    throw Error('Card list unavailable.');
  return data;
}
export async function fetchCard(client, card, { signal, check = () => {} } = {}) {
  // Signing and fetching are separate requests. A stale selection or a departing page must not start the second one.
  const io = new AbortController(),
    abort = () => io.abort(),
    guard = () => {
      if (signal?.aborted || io.signal.aborted) throw new DOMException('Image request ended.', 'AbortError');
      check();
    };
  const timer = setTimeout(abort, 15000);
  signal?.addEventListener('abort', abort, { once: true });
  for (const e of ['beforeunload', 'pagehide', 'lh:live-exit']) globalThis.addEventListener?.(e, abort);
  try {
    guard();
    const { data, error } = await client.functions.invoke('flashcards', {
      body: { action: 'image', card: card.id, asset: card.asset },
      signal: io.signal,
    });
    guard();
    if (error || !data?.url) throw Error('Card unavailable.');
    const r = await fetch(data.url, {
      signal: io.signal,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
    });
    if (r.status !== 200 || r.headers.has('Content-Range')) throw Error('Incomplete image.');
    const blob = await r.blob();
    guard();
    if (blob.size !== card.bytes || blob.type.split(';')[0] !== 'image/jpeg')
      throw Error('Incomplete image.');
    return blob;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    for (const e of ['beforeunload', 'pagehide', 'lh:live-exit']) globalThis.removeEventListener?.(e, abort);
  }
}
// Nothing photographic is emitted until this exact desk's directory has been confirmed.
export function mountCards(host, decks, read) {
  host.hidden = true;
  host.replaceChildren();
  const frames = decks.flatMap((d) => d.cards.map((c, i) => ({ d, c, i })));
  if (!frames.length) return () => {};
  const make = (tag, cl, text) => {
    const el = document.createElement(tag);
    if (cl) el.className = cl;
    if (text != null) el.textContent = text;
    return el;
  };
  const stage = make('div', 'flash-stage'),
    track = make('div', 'flash-track'),
    back = make('button', 'flash-arrow prev', '‹'),
    next = make('button', 'flash-arrow next', '›');
  track.id = 'carouselTrack';
  back.id = 'carouselPrev';
  next.id = 'carouselNext';
  back.type = next.type = 'button';
  back.hidden = next.hidden = true;
  stage.append(track, back, next);
  host.append(stage);
  host.toggleAttribute('data-wide-rail', frames.length >= 4);
  track.setAttribute('role', 'region');
  track.tabIndex = 0;
  track.setAttribute('aria-label', 'Course images. Scroll horizontally or use the arrow keys.');
  back.setAttribute('aria-label', 'Previous images');
  next.setAttribute('aria-label', 'Next images');
  back.setAttribute('aria-controls', track.id);
  next.setAttribute('aria-controls', track.id);
  const head = make('div', 'flash-head'),
    title = make('h2', null, 'Course flashcards'),
    count = make('output', 'flash-count');
  count.setAttribute('aria-live', 'off');
  head.append(title, count);
  host.prepend(head);
  const dialog = make('dialog', 'flash-zoom'),
    mh = make('div', 'flash-modal-head'),
    ident = make('div'),
    mt = make('h2'),
    mc = make('p', 'flash-code'),
    close = make('button', 'flash-close', 'Close'),
    view = make('div', 'flash-view'),
    full = make('img'),
    modalState = make('p', 'flash-state');
  mt.id = 'flash-image-title';
  dialog.setAttribute('aria-labelledby', mt.id);
  close.type = 'button';
  close.autofocus = true;
  modalState.setAttribute('role', 'status');
  ident.append(mt, mc);
  mh.append(ident, close);
  view.append(full, modalState);
  dialog.append(mh, view);
  host.append(dialog);
  const life = new AbortController(),
    listen = (el, name, f, options = {}) => el.addEventListener(name, f, { ...options, signal: life.signal });
  let dead = false,
    raf = 0,
    inFlight = 0,
    opened = null,
    observer,
    resize;
  const queue = [],
    records = [],
    urls = new Map();
  const label = ({ d, i }) => `${d.name}${d.code ? ' · ' + d.code : ''}, image ${i + 1} of ${d.cards.length}`;
  function releaseDistant() {
    if (urls.size <= 12) return;
    for (const [rec, url] of urls) {
      if (rec.visible || rec === opened || rec.state !== 'ready') continue;
      rec.img.hidden = true;
      rec.img.removeAttribute('src');
      URL.revokeObjectURL(url);
      urls.delete(rec);
      rec.state = 'idle';
      rec.note.textContent = 'Loading image…';
      rec.note.hidden = false;
      if (urls.size <= 12) break;
    }
  }
  // The image itself sets the viewer's aspect. Reserve precisely the real (possibly wrapped)
  // header height before calculating the width budget. No object-fit gutters or clipped corners.
  let headerFrame = 0;
  function measureHeader() {
    headerFrame = 0;
    if (!dialog.open) return;
    const value = Math.ceil(mh.getBoundingClientRect().height) + 'px';
    if (value !== dialog.style.getPropertyValue('--head-h')) dialog.style.setProperty('--head-h', value);
  }
  function scheduleFit() {
    if (dialog.open && !headerFrame) headerFrame = requestAnimationFrame(measureHeader);
  }
  const headerObserver = 'ResizeObserver' in window ? new ResizeObserver(scheduleFit) : null;
  headerObserver?.observe(mh);
  listen(window, 'resize', scheduleFit);
  function zoomState(rec) {
    if (opened !== rec || !dialog.open) return;
    const url = rec.state === 'ready' && urls.get(rec);
    dialog.toggleAttribute('data-image-ready', !!url);
    full.hidden = !url;
    modalState.hidden = !!url;
    if (url) {
      const { naturalWidth: w, naturalHeight: h } = rec.img;
      full.width = w;
      full.height = h;
      dialog.style.setProperty('--photo-ratio', String(w / h));
      full.src = url;
      full.alt = label(rec.f);
      measureHeader();
    } else {
      full.removeAttribute('src');
      modalState.textContent = rec.note.textContent;
      if (rec.note.dataset.lhTone) modalState.dataset.lhTone = rec.note.dataset.lhTone;
      else delete modalState.dataset.lhTone;
    }
  }
  function pump() {
    while (!dead && inFlight < 3 && queue.length) {
      const rec = queue.shift();
      if (!rec.visible && opened !== rec) {
        rec.state = 'idle';
        continue;
      }
      rec.state = 'loading';
      inFlight++;
      Promise.resolve()
        .then(() => read(rec.f.c, rec.f.d, life.signal))
        .then(async (blob) => {
          if (dead) return;
          if (!blob) throw Error();
          const url = URL.createObjectURL(blob);
          urls.set(rec, url);
          rec.img.src = url;
          await rec.img.decode();
          if (dead) return;
          rec.state = 'ready';
          rec.img.hidden = false;
          rec.note.hidden = true;
          zoomState(rec);
          releaseDistant();
        })
        .catch(() => {
          if (dead) return;
          const bad = urls.get(rec);
          if (bad) {
            URL.revokeObjectURL(bad);
            urls.delete(rec);
          }
          rec.img.removeAttribute('src');
          rec.img.hidden = true;
          rec.note.hidden = false;
          rec.state = 'failed';
          rec.note.textContent = globalThis.LHSession?.offlinePage()
            ? 'Connect to view this image.'
            : 'Image unavailable. Select to retry.';
          rec.note.dataset.lhTone = globalThis.LHSession?.offlinePage() ? 'warning' : 'error';
          zoomState(rec);
        })
        .finally(() => {
          inFlight--;
          pump();
        });
    }
  }
  function load(rec, retry = false) {
    if (rec.state !== 'idle' && !(retry && rec.state === 'failed')) return;
    rec.state = 'queued';
    rec.note.textContent = 'Loading image…';
    delete rec.note.dataset.lhTone;
    queue.push(rec);
    pump();
  }
  function enlarge(rec) {
    opened = rec;
    mt.textContent = rec.f.d.name;
    mc.textContent = rec.f.d.code || '';
    mc.hidden = !mc.textContent;
    dialog.showModal();
    load(rec, true);
    zoomState(rec);
  }
  frames.forEach((f, i) => {
    const btn = make('button', 'flash-tile'),
      pic = make('span', 'flash-picture'),
      img = make('img'),
      note = make('span', 'flash-state', 'Loading image…'),
      footprint = make('span', 'flash-footprint'),
      cue = make('span', 'flash-cue', 'View image');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'View image: ' + label(f));
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.dataset.card = f.c.id;
    btn.dataset.index = String(i);
    img.alt = '';
    img.hidden = true;
    img.decoding = 'async';
    img.draggable = false;
    // Preserve the previous tile's height, including wrapped names and optional codes at any font size.
    // The photographic face covers its entire sizing footprint. Only the dialog renders course details.
    footprint.setAttribute('aria-hidden', 'true');
    footprint.dataset.name = f.d.name;
    if (f.d.code) footprint.dataset.code = f.d.code;
    cue.setAttribute('aria-hidden', 'true'); // The single native button already has a course-specific name.
    pic.append(img, note, cue);
    btn.append(footprint, pic);
    track.append(btn);
    const rec = { f, btn, img, note, state: 'idle', visible: false };
    records.push(rec);
    listen(btn, 'click', () => enlarge(rec));
  });
  function draw() {
    raf = 0;
    if (dead) return;
    const rect = track.getBoundingClientRect(),
      max = Math.max(0, track.scrollWidth - track.clientWidth);
    back.hidden = next.hidden = max <= 2;
    back.setAttribute('aria-disabled', String(track.scrollLeft < 2));
    next.setAttribute('aria-disabled', String(track.scrollLeft >= max - 2));
    let first = 0,
      last = 0;
    records.forEach((r, i) => {
      const b = r.btn.getBoundingClientRect(),
        intersection = Math.min(rect.right, b.right) - Math.max(rect.left, b.left);
      if (intersection >= Math.min(b.width * 0.51, 100)) {
        if (!first) first = i + 1;
        last = i + 1;
      }
      if (!observer) {
        r.visible = intersection > 1;
        if (r.visible) load(r);
      }
    });
    count.hidden = frames.length < 2;
    count.textContent =
      first === last ? `${first || 1} of ${frames.length}` : `${first}–${last} of ${frames.length}`;
  }
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(draw);
  };
  const behavior = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');
  const step = (n) => {
    const el = n < 0 ? back : next;
    if (el.hidden || el.getAttribute('aria-disabled') === 'true') return;
    track.scrollBy({
      left:
        n *
        (records[0].btn.getBoundingClientRect().width + (parseFloat(getComputedStyle(track).columnGap) || 0)),
      behavior: behavior(),
    });
  };
  listen(back, 'click', () => step(-1));
  listen(next, 'click', () => step(1));
  // Native taps still activate on release; do not capture pointers or prevent horizontal/vertical panning.
  let pressed = null,
    pointer = null;
  const releasePress = (e) => {
    if (e?.pointerId != null && e.pointerId !== pointer) return;
    pressed?.removeAttribute('data-pressed');
    pressed = null;
    pointer = null;
  };
  listen(
    track,
    'pointerdown',
    (e) => {
      if (!e.isPrimary || e.pointerType === 'mouse') return;
      releasePress();
      pressed = e.target.closest('.flash-tile');
      pointer = e.pointerId;
      pressed?.setAttribute('data-pressed', '');
    },
    { passive: true },
  );
  for (const e of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur'])
    listen(window, e, releasePress);
  listen(track, 'scroll', schedule, { passive: true });
  listen(track, 'keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key))
      return;
    e.preventDefault();
    const d = e.key === 'ArrowLeft' ? -1 : 1;
    if (e.target === track && !['Home', 'End'].includes(e.key)) {
      step(d);
      return;
    }
    const from = Number(e.target.closest('button')?.dataset.index) || 0,
      i =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? records.length - 1
            : Math.max(0, Math.min(records.length - 1, from + d));
    const btn = records[i].btn;
    btn.focus({ preventScroll: true });
    track.scrollTo({
      left: track.scrollLeft + btn.getBoundingClientRect().left - track.getBoundingClientRect().left,
      behavior: behavior(),
    });
  });
  listen(close, 'click', () => dialog.close());
  listen(dialog, 'click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dialog.close();
  });
  listen(dialog, 'close', () => {
    const old = opened;
    opened = null;
    dialog.removeAttribute('data-image-ready');
    full.removeAttribute('src');
    if (!dead) old?.btn.focus({ preventScroll: true });
  });
  if ('IntersectionObserver' in window) {
    observer = new IntersectionObserver(
      (es) => {
        for (const e of es) {
          const rec = records[Number(e.target.dataset.index)];
          rec.visible = e.isIntersecting;
          if (rec.visible) load(rec);
        }
      },
      { root: track, threshold: 0.01 },
    );
    records.forEach((r) => observer.observe(r.btn));
  }
  if ('ResizeObserver' in window) {
    resize = new ResizeObserver(schedule);
    resize.observe(track);
  } else listen(window, 'resize', schedule);
  host.hidden = false;
  draw();
  return () => {
    dead = true;
    life.abort();
    observer?.disconnect();
    resize?.disconnect();
    headerObserver?.disconnect();
    cancelAnimationFrame(headerFrame);
    cancelAnimationFrame(raf);
    queue.length = 0;
    if (dialog.open) dialog.close();
    host.hidden = true;
    host.replaceChildren();
    host.removeAttribute('data-wide-rail');
    for (const u of urls.values()) URL.revokeObjectURL(u);
    urls.clear();
  };
}
