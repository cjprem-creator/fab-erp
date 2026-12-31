(function () {
  function apply(row) {
    const name = String((row && (row.trading_name || row.name)) || '');
    const light = (row && row.logo_light_url) || '/img/aston-logo-light.png';
    const print = (row && row.logo_url) || '/img/aston-logo.png';
    document.querySelectorAll('[data-company-logo="light"]').forEach(img => {
      img.src = light;
      if (name) img.alt = name;
    });
    document.querySelectorAll('[data-company-logo="print"]').forEach(img => {
      img.src = print;
      if (name) img.alt = name;
    });
  }

  function setKioskLogoVisible(visible) {
    document.querySelectorAll('.kiosk-logo').forEach(img => {
      img.classList.toggle('hidden', !visible);
    });
  }

  window.applyCompanyBranding = apply;
  window.setKioskLogoVisible = setKioskLogoVisible;
})();
