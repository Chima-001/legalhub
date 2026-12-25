/* Personal upload email. The admin gate supplies the actor; the server makes the decision. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const panel = $('my-upload-email'), toggle = $('upload-email-switch'), reload = $('upload-email-reload');
  const status = $('upload-email-status'), state = $('upload-email-state');
  const writes = new Map(); // A foreground reload must not race a write already submitted by this account.
  let actor = null, sequence = 0, saved = null;
  const visible = () => actor && !$('settings-workspace').hidden && !document.hidden;
  const valid = (v) => v && typeof v.enabled === 'boolean' && Number.isSafeInteger(v.revision) && v.revision >= 0;

  function clear() {
    ++sequence;
    saved = null;
    toggle.hidden = reload.hidden = true;
    toggle.setAttribute('aria-checked', 'false');
    toggle.removeAttribute('aria-disabled');
    state.textContent = status.textContent = '';
  }

  async function save(id, enabled, revision) {
    const request = Promise.resolve(supabaseClient.rpc('lh_set_my_upload_email', {
      p_actor: id, p_enabled: enabled, p_expected_revision: revision,
    }));
    writes.set(id, request);
    try { return await request; }
    finally { if (writes.get(id) === request) writes.delete(id); }
  }

  // A missing or uncertain server response is never displayed as a saved On or Off.
  async function sync(change = false) {
    if (!visible() || (change && !saved)) return;
    const id = actor, prior = saved, next = change && !prior.enabled;
    const refocus = document.activeElement === reload || document.activeElement === toggle;
    if (change) {
      saved = null; // Ignore repeated taps while saving, but retain the focused button and last confirmed value.
      toggle.setAttribute('aria-disabled', 'true');
    } else clear();
    const ticket = ++sequence;
    const current = () => ticket === sequence && visible();
    status.textContent = change ? 'Saving your setting…' : 'Loading your setting…';
    try {
      if (navigator.onLine === false) throw { code: 'offline' };
      if (!change && writes.has(id)) {
        await writes.get(id).catch(() => {}); // Regardless of that reply, read the persisted value below.
        if (!current()) return;
      }
      const who = await supabaseClient.auth.getUser();
      if (!current()) return;
      if (who.error) throw who.error;
      if (who.data?.user?.id !== id) throw { code: '42501' };
      const { data, error } = change
        ? await save(id, next, prior.revision)
        : await supabaseClient.rpc('lh_my_upload_email', { p_actor: id });
      if (!current()) return;
      if (error || !valid(data) || (change && (data.enabled !== next || data.revision !== prior.revision + 1)))
        throw error || Error();
      saved = data;
      toggle.setAttribute('aria-checked', String(data.enabled));
      state.textContent = data.enabled ? 'On' : 'Off';
      toggle.removeAttribute('aria-disabled');
      toggle.hidden = false;
      status.textContent = change ? (data.enabled ? 'Saved. You’ll get alerts for new uploads.' : 'Saved. Your upload emails are off.') : '';
      if (change) globalThis.LHExpireReceipt?.(status);
      if (refocus && document.activeElement === document.body) toggle.focus();
    } catch (err) {
      if (!current()) return;
      clear();
      status.textContent = err?.code === 'offline' ? 'You’re offline. Reconnect to check your setting.'
        : err?.code === '42501' ? 'Your account or administrator access changed. Reload to recheck.'
        : err?.code === '40001' ? 'Your setting changed elsewhere. Reload it before changing it again.'
        : change ? 'Save not confirmed. Reload to see your current setting.' : 'Could not load your email setting.';
      globalThis.LHTone?.(status,['offline','40001','42501'].includes(err?.code)?'warning':'error');
      reload.hidden = false;
      if (refocus && document.activeElement === document.body) reload.focus();
    }
  }
  document.addEventListener('lh:admin-session', (e) => {
    clear();
    actor = typeof e.detail === 'string' && e.detail ? e.detail : null;
    panel.hidden = !actor;
    if (visible()) void sync();
  });
  document.addEventListener('visibilitychange', () => document.hidden ? clear() : void sync());
  window.addEventListener('online', () => void sync());
  window.addEventListener('offline', () => void sync());
  reload.addEventListener('click', () => void sync());
  toggle.addEventListener('click', () => void sync(true));
})();
