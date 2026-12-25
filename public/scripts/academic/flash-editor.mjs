import { readDecks, fetchCard } from './flash-deck.mjs';
// Never send the original. Fit without upscaling; preserve detail before reducing quality.
export async function prepareImage(file) {
  if (!file || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 16 * 1024 * 1024)
    throw Error('Choose a JPEG, PNG or WebP image under 16 MiB.');
  const img = new Image(),
    url = URL.createObjectURL(file);
  try {
    img.src = url;
    await img.decode();
    const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let best;
    for (const quality of [0.9, 0.84, 0.78, 0.72, 0.66, 0.6]) {
      const b = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', quality));
      if (!b || b.type !== 'image/jpeg') throw Error('JPEG preparation unavailable.');
      if (b.size <= 300 * 1024 && !best) best = b;
      if (b.size <= 200 * 1024) {
        best = b;
        break;
      }
    }
    if (!best) throw Error('This card cannot fit 300 KiB clearly. Crop or split it, then try again.');
    return { blob: best, width: canvas.width, height: canvas.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}
function init() {
  const $ = (s) => document.getElementById('flash-' + s),
    panel = document.getElementById('panel-flashcards');
  if (!panel) return;
  let actor = null,
    serial = 0,
    picSeq = 0,
    currentRead = null,
    decks = [],
    prepared = null,
    preview = null,
    busy = false;
  const msg = (m, tone) => {
    $('status').textContent = m;
    globalThis.LHTone?.($('status'), tone);
  };
  const valid = (t) =>
    t === serial &&
    !!actor &&
    panel.open &&
    !panel.hidden &&
    !document.getElementById('settings-workspace').hidden;
  const selected = () => decks.find((x) => x.course === $('course').value);
  function release() {
    ++picSeq;
    currentRead?.abort();
    currentRead = null;
    prepared = null;
    $('save').disabled = true;
    $('file').value = '';
    $('preview').hidden = true;
    $('preview').removeAttribute('src');
    if (preview) URL.revokeObjectURL(preview);
    preview = null;
  }
  function clear() {
    ++serial;
    busy = false;
    decks = [];
    release();
    $('course').replaceChildren();
    $('card').replaceChildren();
    $('fields').disabled = true;
    msg('');
  }
  function pick() {
    release();
    const d = selected(),
      c = d?.cards.find((x) => x.id === $('card').value);
    if (c) {
      const generation = picSeq,
        t = serial;
      currentRead = new AbortController();
      fetchCard(supabaseClient, c, { signal: currentRead.signal })
        .then((blob) => {
          if (!valid(t) || generation !== picSeq) return;
          preview = URL.createObjectURL(blob);
          $('preview').src = preview;
          $('preview').alt = 'Current course image';
          $('preview').hidden = false;
        })
        .catch(() => {
          if (valid(t) && generation === picSeq) msg('The current image could not be loaded.', 'error');
        });
    }
    const idx = d?.cards.indexOf(c);
    $('save').textContent = c ? 'Replace image' : 'Add card';
    $('earlier').disabled = !c || idx === 0;
    $('later').disabled = !c || idx === d.cards.length - 1;
    $('delete').disabled = !c;
    $('fields').disabled = !d;
    msg(
      d
        ? `${d.cards.length} card${d.cards.length === 1 ? '' : 's'} in this course deck.`
        : 'No published courses. Add a course first.',
    );
  }
  function course(card = '') {
    const d = selected();
    $('card').replaceChildren(
      new Option('+ New card', ''),
      ...(d?.cards || []).map((c, i) => new Option(`Image ${i + 1}`, c.id)),
    );
    if (d?.cards.some((c) => c.id === card)) $('card').value = card;
    pick();
  }
  async function load(want = '', card = '', receipt = '', tone = '') {
    clear();
    const t = serial;
    msg('Loading course decks…');
    try {
      const route = { level: $('level').value, semester: $('term').value };
      $('desk').href =
        `./semester.html?level=${encodeURIComponent(route.level)}&semester=${encodeURIComponent(route.semester)}#desk-flashcards`;
      // The deck RPC already returns ALL published courses, including those with zero cards.
      // No second catalogue dependency can strand the picker after a successful deck read.
      const next = await readDecks(supabaseClient, route);
      if (!valid(t)) return;
      decks = next;
      $('course').replaceChildren(
        ...decks.map((d) => new Option(d.name + (d.curriculum ? ' · ' + d.curriculum : ''), d.course)),
      );
      if (decks.some((d) => d.course === want)) $('course').value = want;
      course(card);
      if (receipt) {
        const summary = $('status').textContent;
        msg(receipt);
        if (tone === 'warning') globalThis.LHTone?.($('status'), 'warning');
        else globalThis.LHExpireReceipt?.($('status'), summary);
      }
    } catch (e) {
      if (valid(t))
        msg(
          ['PGRST202', '42883'].includes(e.code)
            ? 'The flashcard directory is not installed on this database. Ask the site owner to enable the flashcards migration.'
            : e.code === '42501'
              ? 'Sign in again to view this course directory.'
              : 'The course directory could not be reached. No image was uploaded.',
          'error',
        );
    }
  }
  $('file').onchange = async () => {
    const f = $('file').files[0];
    release();
    if (!f) return;
    const t = serial,
      i = picSeq;
    $('save').disabled = true; // Publish only the currently prepared image.
    msg('Preparing image…');
    try {
      const p = await prepareImage(f);
      if (!valid(t) || picSeq !== i) return;
      prepared = p;
      $('save').disabled = false;
      preview = URL.createObjectURL(p.blob);
      $('preview').alt = 'New image preview';
      $('preview').src = preview;
      $('preview').hidden = false;
      msg(`${p.width} × ${p.height} · ${Math.ceil(p.blob.size / 1024)} KiB. Check legibility before saving.`);
    } catch (e) {
      if (valid(t) && picSeq === i) msg(e.message, 'error');
    }
  };
  async function write(action) {
    const d = selected(),
      card = $('card').value,
      p = prepared,
      t = serial;
    if (busy || !valid(t)) return;
    if (!navigator.onLine) {
      msg('Reconnect to change course images. Nothing was submitted.', 'warning');
      return;
    }
    if (action !== 'cleanup' && !d) return;
    if (action === 'save') {
      if (!p) {
        msg('Choose a finished image first.', 'warning');
        return;
      }
      action = card ? 'replace' : 'add';
    }
    if (
      action === 'delete' &&
      !confirm('Delete this card from the course deck? Its old image will be retired.')
    )
      return;
    busy = true;
    $('controls').disabled = true;
    msg('Checking and saving…');
    try {
      const who = await supabaseClient.auth.getUser();
      if (!valid(t) || who.error || who.data?.user?.id !== actor) throw Error();
      const body = { action, course: d?.course, revision: d?.revision, card };
      // Older installed endpoints require a nonempty label; the author only supplies an image.
      if (['add', 'replace'].includes(action)) body.caption = 'Flashcard for ' + d.name;
      if (p && ['add', 'replace'].includes(action)) {
        const bytes = new Uint8Array(await p.blob.arrayBuffer());
        let s = '';
        for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
        body.image = btoa(s);
      }
      if (!valid(t)) return;
      const { data, error } = await supabaseClient.functions.invoke('flashcards', { body });
      if (!valid(t)) return;
      if (error) {
        let detail = '';
        try {
          detail = (await error.context?.clone().json())?.error || '';
        } catch {}
        const known = [
          'Sign in online.',
          'New image storage not confirmed. Existing card unchanged.',
          'Use a complete JPEG no larger than 1600 pixels / 300 KiB.',
        ];
        throw Error(
          known.includes(detail)
            ? detail
            : error.context?.status === 404
              ? 'The flashcard upload service is not installed. Ask the site owner to deploy flashcards.'
              : error.context?.status === 403
                ? 'Administrator access is required to change this deck.'
                : 'The server did not confirm this change. Check the current deck before sending it again.',
        );
      }
      if (
        !data ||
        (action === 'cleanup' ? !Number.isInteger(data.removed) : data.revision !== d.revision + 1)
      )
        throw Error();
      await load(
        d?.course,
        card,
        action === 'cleanup'
          ? `Cleanup checked. ${data.removed} retired image(s) released.${data.more ? ' Run again to continue.' : ''}`
          : data.cleanupPending
            ? 'Deck saved. Retired image cleanup is pending; use Retry cleanup.'
            : 'Course deck saved.',
        data.cleanupPending || data.more ? 'warning' : 'success',
      );
    } catch (e) {
      if (valid(t)) msg(e.message || 'Could not verify your sign-in or confirm the change.', 'error');
    } finally {
      if (valid(t)) busy = false;
      $('controls').disabled = false;
    }
  }
  for (const a of ['save', 'earlier', 'later', 'delete', 'cleanup']) $(a).onclick = () => void write(a);
  $('reload').onclick = () => void load($('course').value, $('card').value);
  $('course').onchange = () => course();
  $('card').onchange = pick;
  for (const k of ['level', 'term']) $(k).onchange = () => void load();
  panel.addEventListener('toggle', () => {
    if (panel.open && actor) void load();
    else clear();
  });
  document.addEventListener('lh:admin-session', (e) => {
    actor = typeof e.detail === 'string' ? e.detail : null;
    panel.open = false;
    panel.hidden = !actor;
    clear();
  });
}
init();
