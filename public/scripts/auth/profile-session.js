(() => {
  const P = window.LHSession,
    form = document.getElementById('session-options'),
    status = document.getElementById('session-status'),
    enroll = document.getElementById('enroll-reading');
  if (!P || !form) return;
  let lease,
    platformReady = false;
  // Do not advertise a device action when the platform or this origin cannot offer it.
  if (
    window.isSecureContext &&
    !/^[0-9.]+$/.test(location.hostname) &&
    !location.hostname.includes(':') &&
    navigator.credentials &&
    window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable
  ) {
    PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()
      .then((ok) => {
        platformReady = ok;
        render();
      })
      .catch(() => {});
  }
  function render() {
    if (!lease || !P.allowed(lease.id, P.offlinePage()) || P.read()?.nonce !== lease.nonce) {
      form.disabled = true;
      enroll.hidden = true;
      return;
    }
    const selected = P.mode(lease.id);
    for (const i of form.querySelectorAll('input')) i.checked = i.value === selected;
    form.disabled = false;
    enroll.hidden = !platformReady || P.offlinePage() || P.enrolled(lease.id);
  }
  function ready() {
    lease = P.read();
    document.documentElement.classList.toggle('device-local', P.offlinePage());
    render();
  }
  if (document.documentElement.dataset.sessionView) ready();
  else document.addEventListener('lh:session-ready', ready, { once: true });
  form.addEventListener('change', async (e) => {
    if (e.target.name !== 'session-window' || !lease) return;
    const m = e.target.value;
    form.disabled = true;
    try {
      const prior = lease;
      if (!P.offlinePage() && (await P.verify(supabaseClient))?.nonce !== prior.nonce)
        throw Error('Sign in to change this setting.');
      if (
        m !== 'manual' &&
        Date.now() - Math.max(prior.at, P.offlinePage() ? prior.unlocked || 0 : 0) >= Number(m) * 86400000 &&
        !confirm('This time has already passed. Sign out now and keep your downloads?')
      )
        return;
      P.setMode(prior.id, m, prior.nonce);
      status.textContent = 'Saved on this device.';
      globalThis.LHExpireReceipt?.(status);
    } catch (e) {
      status.textContent = e.message || 'Setting not saved.';
      globalThis.LHExpireReceipt?.(status, '', P.offlinePage() ? 'warning' : 'error');
    } finally {
      render();
    }
  });
  enroll.onclick = async () => {
    enroll.disabled = true;
    try {
      await P.enroll(supabaseClient);
      status.textContent = 'Device unlock enabled.';
      globalThis.LHExpireReceipt?.(status);
    } catch {
      status.textContent = 'Device unlock was not enabled. You can still sign in online.';
      globalThis.LHExpireReceipt?.(status, '', 'error');
    } finally {
      enroll.disabled = false;
      render();
    }
  };
  addEventListener('lh:session-change', render);
})();
