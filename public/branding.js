(function () {
  function apply(row) {
    const name = String((row && (row.trading_name || row.name)) || 'Aston Precision');
    const light = (row && row.logo_light_url) || '/img/aston-logo-light.png';
    const print = (row && row.logo_url) || '/img/aston-logo.png';
    document.querySelectorAll('[data-company-logo="light"]').forEach(img => {
      img.src = light;
      img.alt = name;
    });
    document.querySelectorAll('[data-company-logo="print"]').forEach(img => {
      img.src = print;
      img.alt = name;
    });
  }

  function load() {
    fetch('/api/company/branding').then(res => res.ok ? res.json() : null).then(row => {
      if (row) apply(row);
    }).catch(() => {});
  }

  window.applyCompanyBranding = apply;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();
})();
