/* The plain LegalHub shell has no mounted workspace, admin title, workspace scripts or live data.
   Only a verified current admin mounts the template; a denial silently replaces this navigation with Home. */
import './role-view.js';
(async () => {
  const home = new URL('../../index.html', import.meta.url).href;
  const template = document.getElementById('private-template'),
    view = document.getElementById('private-view');
  const offline = document.getElementById('private-offline');
  let admitted = null,
    mountedFor = null,
    loading,
    leaving = false;
  function conceal() {
    admitted = null;
    view.hidden = view.inert = true;
    document.title = 'LegalHub';
    offline.hidden = leaving || !mountedFor || navigator.onLine !== false;
  }
  function goHome() {
    if (leaving) return;
    leaving = true;
    conceal();
    location.replace(home); // Fixed app mount; never use referrer, query, fragment, Back or an auth return URL.
  }
  window.LHPrivateHome = goHome;
  async function mount(id) {
    mountedFor = id;
    await Promise.all(
      [...document.querySelectorAll('link[data-view-css]')].map(
        (link) =>
          new Promise((resolve, reject) => {
            link.onload = resolve;
            link.onerror = reject;
            link.rel = 'stylesheet';
            link.href = link.dataset.viewCss;
          }),
      ),
    );
    if (leaving) return;
    view.append(document.importNode(template.content, true));
    template.remove();
    // Keep classic script dependencies in their original order. Markers contain only fixed local paths.
    for (const marker of document.querySelectorAll('script[data-view-src]')) {
      if (leaving) return;
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        if (marker.hasAttribute('data-module')) script.type = 'module';
        script.onload = resolve;
        script.onerror = reject;
        script.src = marker.dataset.viewSrc;
        document.head.append(script);
      });
    }
  }
  async function change(id) {
    if (leaving || !id) {
      conceal();
      return;
    }
    if (mountedFor && mountedFor !== id) return goHome();
    admitted = id;
    try {
      loading ??= mount(id);
      await loading;
      if (leaving || admitted !== id || document.hidden || !navigator.onLine) return;
      offline.hidden = true;
      view.hidden = view.inert = false;
      document.title = document.getElementById('settings-workspace')
        ? 'Admin workspace · LegalHub'
        : document.getElementById('register')?.hidden
          ? 'LegalHub'
          : 'Activity history · LegalHub Admin';
    } catch {
      goHome();
    }
  }
  // An already-verified reader can wait for reconnection, without leaving any private content visible.
  window.addEventListener('offline', () => {
    if (mountedFor) conceal();
    else goHome();
  });
  try {
    // Keep the existing classic client binding shared by all page controllers.
    for (const file of ['session-policy.js', 'supabase-client.js'])
      await new Promise((ok, fail) => {
        const script = document.createElement('script');
        script.onload = ok;
        script.onerror = fail;
        script.src = new URL(file, import.meta.url).href;
        document.head.append(script);
      });
    window.LHRoleView.watch({ change, deny: goHome, privatePage: true });
  } catch {
    goHome();
  }
})();
