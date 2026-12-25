// These are mixed reader pages: keep reading available. The older Directors challenge is still required.
(() => {
  'use strict';
  const elements = [...document.querySelectorAll('[data-case-private]')];
  const modal = document.getElementById('adminModal');
  const trigger = document.getElementById('mobileMenuBtn'),
    menu = document.getElementById('mobileMenu');
  trigger.addEventListener('click', () =>
    queueMicrotask(() =>
      trigger.setAttribute('aria-expanded', String(!menu.hidden && !menu.classList.contains('hidden'))),
    ),
  );
  let grant = null;
  window.LHCaseGrant = () => grant; // Identity token for this foreground view only; never a write credential.
  window.LHRoleView?.watch({
    change(id) {
      grant = id ? {} : null;
      for (const el of elements) el.hidden = !id;
      if (id) return;
      modal.classList.add('hidden');
      menu.classList.add('hidden');
      trigger.setAttribute('aria-expanded', 'false');
      document.getElementById('adminDashboardArea').classList.add('hidden');
      document.getElementById('adminLoginArea').classList.remove('hidden');
      document.getElementById('adminAddForm').classList.add('hidden');
      for (const el of modal.querySelectorAll('input,textarea')) el.value = '';
      for (const key of ['adminCasesTableBody', 'adminPassMsg', 'loginError'])
        document.getElementById(key).replaceChildren();
      document.dispatchEvent(new Event('lh:directors-closed'));
    },
  });
})();
