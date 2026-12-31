(function () {
  const TOKEN_KEY = 'faberx-clock-token';
  const names = document.getElementById('clock-names');
  const pinBox = document.getElementById('clock-pin');
  const actions = document.getElementById('clock-actions');
  const signin = document.getElementById('clock-signin');
  const logoutBtn = document.getElementById('clock-logout');
  const error = document.getElementById('clock-error');
  const nowLabel = document.getElementById('clock-now');
  let employee = null;
  let pin = '';
  let kioskToken = localStorage.getItem(TOKEN_KEY) || '';
  let token = '';
  let status = null;
  let pinBusy = false;

  function show(which) {
    signin.classList.toggle('hidden', which !== 'signin');
    names.classList.toggle('hidden', which !== 'names');
    pinBox.classList.toggle('hidden', which !== 'pin');
    actions.classList.toggle('hidden', which !== 'actions');
    logoutBtn.classList.toggle('hidden', which === 'signin');
    if (typeof setKioskLogoVisible === 'function') setKioskLogoVisible(which !== 'signin');
  }

  async function loadClockBranding() {
    if (!kioskToken) return;
    try {
      const res = await fetch('/api/clock/branding', { headers: { Authorization: 'Bearer ' + kioskToken } });
      const row = res.ok ? await res.json() : null;
      if (row && typeof applyCompanyBranding === 'function') applyCompanyBranding(row);
    } catch (err) { /* keep the default logo after sign-in if branding cannot be read */ }
  }

  function setError(message) {
    error.textContent = message || '';
  }

  function tick() {
    nowLabel.textContent = new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Melbourne',
      weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date());
  }

  function signOut() {
    kioskToken = '';
    token = '';
    employee = null;
    pin = '';
    localStorage.removeItem(TOKEN_KEY);
    names.innerHTML = '';
    document.getElementById('clock-user').value = '';
    document.getElementById('clock-pass').value = '';
    setError('');
    show('signin');
  }

  function authHeaders(extra) {
    return Object.assign({ Authorization: 'Bearer ' + kioskToken }, extra || {});
  }

  async function loadNames() {
    const res = await fetch('/api/clock/employees', { headers: authHeaders() });
    if (res.status === 401 || res.status === 403) {
      signOut();
      return;
    }
    const rows = await res.json();
    names.innerHTML = '<div class="name-grid">' + (rows || []).map(row =>
      '<button type="button" data-id="' + row.id + '">' + escapeHtml(row.name) + '</button>'
    ).join('') + '</div>' || '<p>No employees yet.</p>';
    if (!(rows || []).length) names.innerHTML = '<p>No employees yet.</p>';
    show('names');
  }

  function escapeHtml(value) {
    return String(value || '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function renderPin() {
    document.getElementById('clock-pin-dots').textContent = '•'.repeat(pin.length);
  }

  function fillJobs() {
    const wo = document.getElementById('clock-wo');
    const op = document.getElementById('clock-op');
    const works = (status && status.works) || [];
    wo.innerHTML = works.map(row => '<option value="' + row.id + '">' + escapeHtml(row.number + ' ' + (row.part_number || '')) + '</option>').join('');
    const chosen = works.find(row => String(row.id) === wo.value) || works[0];
    op.innerHTML = chosen ? (chosen.operations || []).map(row => '<option value="' + row.id + '">' + escapeHtml(row.description || 'Operation') + '</option>').join('') : '';
  }

  function renderActions() {
    document.getElementById('clock-action-who').textContent = employee.name;
    const state = status.state === 'in' ? 'Clocked in' : status.state === 'break' ? 'On break' : 'Clocked out';
    const job = status.job ? (' Job: ' + status.job.works_number + ' · ' + status.job.operation + (status.job.paused ? ' (paused)' : '')) : '';
    document.getElementById('clock-state').textContent = state + job;
    fillJobs();
    show('actions');
  }

  function pinVisible() {
    return !pinBox.classList.contains('hidden');
  }

  function goBack() {
    if (pinBusy) return;
    employee = null;
    pin = '';
    loadNames();
  }

  function addDigit(digit) {
    if (pinBusy || !pinVisible()) return;
    if (pin.length < 4) pin += digit;
    renderPin();
    if (pin.length === 4) login();
  }

  function clearPin() {
    if (pinBusy) return;
    pin = '';
    renderPin();
  }

  function submitPin() {
    if (pinBusy || pin.length !== 4) return;
    login();
  }

  async function login() {
    if (pinBusy) return;
    pinBusy = true;
    setError('');
    try {
      const res = await fetch('/api/clock/login', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ employee_id: employee.id, pin }),
      });
      const data = await res.json();
      pin = '';
      renderPin();
      if (res.status === 401 && data.error === 'Sign in to continue') {
        signOut();
        return;
      }
      if (!res.ok) {
        setError(data.error || 'PIN is not correct');
        return;
      }
      token = data.token;
      status = data.status;
      renderActions();
    } finally {
      pinBusy = false;
    }
  }

  async function act(action) {
    setError('');
    const body = { action };
    if (action === 'start') {
      body.works_order_id = Number(document.getElementById('clock-wo').value);
      body.operation_id = Number(document.getElementById('clock-op').value);
    }
    if (action === 'finish') body.finished_qty = document.getElementById('clock-qty').value;
    const res = await fetch('/api/clock/action', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json', 'X-Clock-Session': token }),
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    token = '';
    status = null;
    if (res.status === 401 && data.error === 'Sign in to continue') {
      signOut();
      return;
    }
    if (!res.ok) setError(data.error || 'Could not save that');
    employee = null;
    await loadNames();
  }

  names.addEventListener('click', event => {
    const button = event.target.closest('button[data-id]');
    if (!button) return;
    employee = { id: Number(button.dataset.id), name: button.textContent };
    pin = '';
    document.getElementById('clock-who').textContent = employee.name;
    renderPin();
    setError('');
    show('pin');
  });

  const pad = document.getElementById('clock-pad');
  ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', 'OK'].forEach(label => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {
      if (label === 'Clear') clearPin();
      else if (label === 'OK') submitPin();
      else addDigit(label);
    });
    pad.appendChild(button);
  });

  document.getElementById('clock-cancel').addEventListener('click', goBack);
  logoutBtn.addEventListener('click', signOut);

  const clockSignError = document.getElementById('clock-signin-error');
  function setClockSignError(message) {
    if (clockSignError) clockSignError.textContent = message || '';
    setError('');
  }
  if (typeof SignIn !== 'undefined') {
    SignIn.bindPasswordToggle(document.getElementById('clock-pass'), document.getElementById('clock-pass-toggle'));
    SignIn.bindClearOnType([
      document.getElementById('clock-user'),
      document.getElementById('clock-pass'),
    ], () => setClockSignError(''));
  }
  document.getElementById('clock-signin-btn').addEventListener('click', async () => {
    const button = document.getElementById('clock-signin-btn');
    if (button.disabled) return;
    button.disabled = true;
    setClockSignError('');
    try {
      const res = await fetch('/api/clock/signin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: document.getElementById('clock-user').value,
          password: document.getElementById('clock-pass').value,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data.error || '');
        err.status = res.status;
        throw err;
      }
      kioskToken = data.token;
      localStorage.setItem(TOKEN_KEY, kioskToken);
      document.getElementById('clock-pass').value = '';
      document.getElementById('clock-user').value = '';
      await loadClockBranding();
      await loadNames();
    } catch (err) {
      const text = typeof SignIn !== 'undefined'
        ? SignIn.signInErrorText(err.status, err.message, SignIn.isNetworkError(err) && !err.status)
        : (err.message || 'Incorrect username or password');
      setClockSignError(text);
    } finally {
      button.disabled = false;
    }
  });

  document.addEventListener('keydown', event => {
    if (!pinVisible()) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const digit = event.key >= '0' && event.key <= '9' ? event.key
      : (/^Numpad[0-9]$/.test(event.code) ? event.code.slice(6) : '');
    if (digit) {
      event.preventDefault();
      addDigit(digit);
      return;
    }
    if (event.key === 'Backspace') {
      event.preventDefault();
      if (!pinBusy) {
        pin = pin.slice(0, -1);
        renderPin();
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      goBack();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      submitPin();
    }
  });

  document.getElementById('clock-wo').addEventListener('change', fillJobs);
  actions.addEventListener('click', event => {
    const button = event.target.closest('button[data-clock]');
    if (button) act(button.dataset.clock);
  });

  tick();
  setInterval(tick, 30000);
  if (kioskToken) {
    loadClockBranding();
    loadNames().catch(() => setError('Could not load names'));
  } else show('signin');
})();
