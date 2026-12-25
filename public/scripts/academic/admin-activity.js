/* A private, read-only feed. No activity rows in URLs, storage, console output or offline caches. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id),
    list = $('history-list'),
    filter = $('history-filter'),
    more = $('history-more'),
    tail = $('history-tail'),
    tailNote = $('history-tail-note'),
    summary = $('history-summary');
  const groups = {
    material: 'Materials',
    calendar: 'Calendar',
    course: 'Courses',
    curriculum: 'Curricula',
    admin: 'Admin access',
    upload_email: 'Email settings',
  };
  const verbs = {
    'material.approve': 'Approved a material',
    'material.edit': 'Edited material details',
    'material.reject': 'Rejected a pending material',
    'material.delete': 'Removed a Library material',
    'calendar.publish': 'Published the calendar',
    'calendar.update': 'Updated the calendar',
    'course.add': 'Added a course',
    'course.edit': 'Updated a course',
    'course.archive': 'Archived a course',
    'course.restore': 'Restored a course',
    'course.delete': 'Deleted a course',
    'curriculum.add': 'Added a curriculum',
    'curriculum.edit': 'Updated a curriculum',
    'curriculum.delete': 'Deleted a curriculum',
    'admin.grant': 'Granted administrator access',
    'admin.revoke': 'Revoked administrator access',
    'upload_email.changed': 'Changed an email setting',
  };
  const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const size = 20,
    textOrNull = (v, n) => v === null || (typeof v === 'string' && v.length <= n * 2);
  const shown = new Set(); // Only event IDs in the currently visible list. Never persisted.
  let seq = 0,
    active = null,
    actor = null,
    shownCategory = null,
    next = null;
  const node = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  function rowView(r) {
    const li = node('li', 'reg-row'),
      meta = node('div', 'reg-meta'),
      subject = node('div', 'reg-subject'),
      who = node('div', 'reg-person');
    const t = node('time', null, clock.format(new Date(r.at)));
    t.dateTime = r.at;
    meta.append(node('span', 'reg-tag', groups[r.action.split('.')[0]]), t);
    subject.append(node('h3', null, verbs[r.action]), node('p', null, r.item || 'Item name not recorded'));
    if (r.item_id) subject.append(node('p', 'reg-ref', 'Item ref · ' + r.item_id));
    who.append(
      node('span', 'reg-who-label', 'Acting admin'),
      node('b', null, r.username || 'Admin · ' + r.actor_ref),
      node('span', 'reg-email', r.email || 'Email unavailable'),
    );
    li.append(meta, subject, who);
    return li;
  }
  function validate(result, id, category, limit, append) {
    if (
      result?.viewer !== id ||
      typeof result.more !== 'boolean' ||
      !Array.isArray(result.rows) ||
      result.rows.length > limit ||
      (result.more && result.rows.length !== limit)
    )
      throw Error();
    const ids = new Set();
    for (const r of result.rows) {
      if (
        !r ||
        !uuid.test(r.id) ||
        ids.has(r.id) ||
        (append && shown.has(r.id)) ||
        typeof r.at !== 'string' ||
        !Number.isFinite(Date.parse(r.at)) ||
        !Object.hasOwn(verbs, r.action) ||
        (category && r.action.split('.')[0] !== category) ||
        r.snapshot !== true ||
        !/^[\da-f]{8}$/i.test(r.actor_ref) ||
        !textOrNull(r.username, 120) ||
        !textOrNull(r.email, 320) ||
        !textOrNull(r.item, 320) ||
        (r.item_id !== null && !uuid.test(r.item_id))
      )
        throw Error();
      ids.add(r.id);
    }
  }
  function clearList() {
    list.replaceChildren();
    list.removeAttribute('aria-busy');
    shown.clear();
    shownCategory = null;
    next = null;
    summary.textContent = tailNote.textContent = '';
    tail.hidden = more.hidden = true;
    $('history-more-label').textContent = 'Load more';
    more.removeAttribute('aria-disabled');
  }
  // The role-verified shell owns Back. Only a successful history read for this session may reveal rows.
  // A missing API, timeout or empty result must not strand an administrator on this page.
  function showHistory(allowed) {
    for (const id of ['history-heading', 'register', 'history-about']) $(id).hidden = !allowed;
    if (allowed) $('activity-back').hidden = false;
    $('history-gate').hidden = allowed;
    document.title =
      allowed && !$('private-view').hidden && !document.hidden
        ? 'Activity history · LegalHub Admin'
        : 'LegalHub';
  }
  function reset(msg, retry=false,tone=retry?'error':'') {
    ++seq;
    active?.controller.abort();
    active = null;
    actor = null;
    clearList();
    filter.value = '';
    showHistory(false);
    $('history-about').open = false;
    $('history-message').textContent = msg;globalThis.LHTone?.($('history-message'),tone);
    $('history-retry').hidden = !retry;
  }
  // 'first' deliberately starts a fresh list. Only a click can request 'more'. A 'check' verifies
  // the same account/role with a one-row read; it cannot add, replace or collapse visible entries.
  async function load(kind = 'first') {
    if (document.hidden) {
      reset('Rechecking access when you return…');
      return;
    }
    if (!navigator.onLine) {
      reset('You’re offline. Reconnect to view activity history.',false,'warning');
      return;
    }
    const append = kind === 'more',
      probe = kind === 'check',
      category = filter.value || null;
    if ((append || probe) && (!actor || $('register').hidden || shownCategory !== category)) return;
    if ((probe && active) || (append && (!next || (active && active.kind !== 'check')))) return;
    const cursor = append ? next : null,
      limit = probe ? 1 : size;
    const ticket = ++seq;
    active?.controller.abort();
    const controller = new AbortController();
    active = { kind, controller };
    const current = () => ticket === seq && !document.hidden && navigator.onLine;
    const timeout = setTimeout(() => {
      if (ticket === seq) reset('The activity request timed out. Try again.', true);
    }, 15000);
    if (!probe) {
      $('history-retry').hidden = true;
      if (append) {
        // Keep the list (and its reading position) intact while waiting for the next batch.
        more.setAttribute('aria-disabled', 'true');
        $('history-more-label').textContent = 'Loading…';
      } else {
        clearList();
        summary.textContent = 'Loading entries…';
        $('history-refresh').setAttribute('aria-disabled', 'true');
        if ($('register').hidden) $('history-message').textContent = 'Opening LegalHub…';
      }
      list.setAttribute('aria-busy', 'true');
    }
    try {
      const { data: identity, error: identityError } = await supabaseClient.auth.getUser();
      if (!current()) return;
      if (identityError || !identity?.user) {
        reset('');
        window.LHPrivateHome();
        return;
      }
      const id = identity.user.id;
      if (actor && actor !== id) {
        reset('Checking the new account…');
        void load();
        return;
      }
      actor = id;
      const { data, error } = await supabaseClient
        .rpc('lh_admin_activity', {
          p_category: category,
          p_before_at: cursor?.at || null,
          p_before_id: cursor?.id || null,
          p_limit: limit,
        })
        .abortSignal(controller.signal);
      if (!current()) return;
      if (error) throw error;
      const session = await supabaseClient.auth.getSession();
      if (!current()) return;
      if (session.error || session.data?.session?.user?.id !== id) {
        reset('');
        window.LHPrivateHome();
        return;
      }
      if (data?.viewer !== id) {
        $('activity-back').hidden = true; // Identity ambiguity: keep private navigation concealed until reverified.
        reset('Your account changed. Recheck access.', true);
        return;
      }
      validate(data, id, category, limit, append);
      if (probe) return;
      const fragment = document.createDocumentFragment();
      for (const r of data.rows) fragment.append(rowView(r));
      const firstNew = fragment.firstElementChild,
        follow = append && document.activeElement === more;
      // No replacement on append, even for keyboard users. Focus the first added row without scrolling past it.
      list.append(fragment);
      for (const r of data.rows) shown.add(r.id);
      shownCategory = category;
      const last = data.rows.at(-1);
      next = data.more ? { at: last.at, id: last.id } : null; // Keep PostgreSQL microseconds.
      const n = shown.size,
        units = n === 1 ? 'entry' : 'entries';
      summary.textContent = n
        ? `Showing ${n} ${units} · Newest first`
        : category
          ? 'No entries for this activity type.'
          : 'No activity recorded yet. New admin changes will appear here.';
      tailNote.textContent = n ? (next ? `${n} ${units} shown` : `No older entries · ${n} shown`) : '';
      if (follow) {
        const target = firstNew || tailNote;
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      tail.hidden = !n;
      more.hidden = !next;
      $('history-more-label').textContent = 'Load more';
      more.removeAttribute('aria-disabled');
      list.removeAttribute('aria-busy');
      $('history-refresh').removeAttribute('aria-disabled');
      showHistory(true);
    } catch (e) {
      if (!current()) return;
      if (e?.code === '42501' || e?.status === 401 || e?.status === 403) {
        reset('');
        window.LHPrivateHome();
      } else
        reset(
          ['PGRST202', '42883'].includes(e?.code)
            ? 'Activity history is not enabled on this server yet.'
            : 'Could not load activity history. Check your connection and try again.',
          true,
        );
    } finally {
      clearTimeout(timeout);
      if (ticket === seq) active = null;
    }
  }
  // Navigate the tab, not the referrer. Cross-origin predecessors are hidden from the Navigation API.
  $('activity-back').addEventListener('click', () => {
    const nav = window.navigation;
    // history.length includes forward entries. If the entire stack is visible, the browser knows
    // whether there is a predecessor. Otherwise prefer native Back even for a pasted address.
    const hasPrevious =
      history.length > 1 && !(nav?.canGoBack === false && nav.entries().length === history.length);
    if (hasPrevious) history.back();
    else location.replace(new URL('admin-settings.html', document.baseURI).href);
  });
  filter.addEventListener('change', () => void load());
  $('history-refresh').addEventListener('click', () => {
    if (active?.kind !== 'first') void load();
  });
  $('history-retry').addEventListener('click', () => void load());
  more.addEventListener('click', () => void load('more'));
  window.addEventListener('pagehide', () => reset('Rechecking administrator access…'));
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) void load();
  });
  window.addEventListener('offline', () => reset('You’re offline. Reconnect to view activity history.',false,'warning'));
  window.addEventListener('online', () => void load());
  document.addEventListener('visibilitychange', () =>
    document.hidden ? reset('Rechecking access when you return…') : void load(),
  );
  const recheck = () => {
    if (actor && !active && !document.hidden) void load('check');
  };
  window.addEventListener('focus', recheck);
  setInterval(recheck, 60000);
  if (typeof supabaseClient === 'undefined' || !supabaseClient) {
    reset('Activity history is unavailable. Reload the page to try again.',false,'error');
    return;
  }
  supabaseClient.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') reset('Your session ended. Sign in to view activity history.');
    else if (
      ['SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED'].includes(event) &&
      session?.user?.id !== actor
    ) {
      reset('Opening LegalHub…');
      const ticket = seq;
      setTimeout(() => {
        if (ticket === seq && !document.hidden) void load();
      }, 0); // Outside the SDK’s auth callback.
    }
  });
  void load();
})();
