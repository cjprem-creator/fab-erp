let token = localStorage.getItem('token');
const state = {
  parts: [],
  stock: [],
  groups: [],
  productGroups: [],
  rates: [],
  customers: [],
  suppliers: [],
  editingCustomerId: null,
  editingSupplierId: null,
  recordModal: null,
  quote: null,
  partDraft: null,
  editingStockId: null,
};

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function aud(value) {
  const n = Costing.round2(value);
  return 'AUD ' + n.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function listMoney(value) {
  const n = Costing.round2(value);
  return n.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function byId(list) {
  const map = {};
  (list || []).forEach(row => { map[row.id] = row; map[String(row.id)] = row; });
  return map;
}

function groupOf(id) {
  return state.groups.find(row => row.id === Number(id)) || null;
}

function stockOf(id) {
  return state.stock.find(row => row.id === Number(id)) || null;
}

function stockLabel(item) {
  if (!item) return '';
  return ((item.sku ? item.sku + ' ' : '') + (item.name || '')).trim();
}

function supplierById(id) {
  return (state.suppliers || []).find(row => row.id === Number(id)) || null;
}

function rateValue(name) {
  const rate = state.rates.find(row => row.name === name);
  return rate ? Number(rate.value) : null;
}

function formatWhen(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-AU', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC',
  }).format(date);
}

function status(message, isError) {
  const el = document.getElementById('status');
  if (!el) return;
  el.textContent = message || '';
  el.className = isError ? 'status error' : 'status';
  if (message && !isError) markClean();
}

const DELETE_PAGE = {
  'delete-customer': 'customers', 'delete-supplier': 'suppliers', 'delete-part': 'parts',
  'delete-quote': 'quotes', 'delete-order': 'orders', 'delete-works': 'works',
  'delete-docket': 'dockets', 'delete-invoice': 'invoices', 'delete-stock': 'stock',
  'delete-po': 'procurement', 'delete-bill': 'bills', 'delete-mo': 'production',
};

function canDeleteRecords() {
  const role = currentRole();
  if (role === 'admin' || role === 'office') return true;
  return PAGE_GROUPS.some(group => group.pages.some(page => !pageAtDefault(page) && canEdit(page.id)));
}

function deleteButtonHtml(action, id) {
  const page = DELETE_PAGE[action];
  if (!id) return '';
  if (page && pageAtDefault(page)) {
    if (currentRole() !== 'admin' && currentRole() !== 'office') return '';
  } else if (page ? !canEdit(page) : !canDeleteRecords()) return '';
  return `<button type="button" class="btn-danger" data-action="${action}" data-id="${id}">Delete</button>`;
}

function confirmDeleteRecord(kind, number, name) {
  const head = [kind, number].filter(Boolean).join(' ');
  const label = name ? head + ' (' + name + ')' : head;
  return confirm('Delete ' + label + '?');
}

function showDeleteError(err) {
  const el = document.getElementById('status');
  if (!el) return;
  el.className = 'status error';
  const linked = (err && err.linked) || [];
  let html = esc((err && err.message) || 'Could not delete');
  linked.forEach(item => {
    if (!item.hash || !item.label) return;
    const label = esc(item.label);
    const anchor = `<a class="record-link" href="${esc(item.hash)}">${label}</a>`;
    html = html.split(label).join(anchor);
  });
  el.innerHTML = html;
  el.scrollIntoView({ block: 'nearest' });
}

async function deleteRecord(path, after) {
  try {
    const result = await api(path, { method: 'DELETE' });
    if (after) await after(result);
  } catch (err) {
    showDeleteError(err);
  }
}

async function api(path, options = {}) {
  const headers = Object.assign({}, options.headers);
  const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (!isForm && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch('/api' + path, Object.assign({}, options, { headers }));
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login' && path !== '/me/password') { logout(); throw new Error('Unauthorized'); }
  if (!res.ok) {
    const err = new Error(data.error || ('Request failed (' + res.status + ')'));
    err.fields = data.fields || {};
    err.status = res.status;
    err.confirm = !!data.confirm;
    err.needs_finish = !!data.needs_finish;
    err.unfinished = data.unfinished || [];
    err.allowed = data.allowed;
    err.order_item_id = data.order_item_id;
    err.linked = data.linked || [];
    throw err;
  }
  return data;
}

function setLoginError(message) {
  const error = document.getElementById('login-error');
  if (error) error.textContent = message || '';
}

function loginErrorFrom(err) {
  const signIn = typeof SignIn !== 'undefined' ? SignIn : null;
  if (!signIn) return (err && err.message) || 'Incorrect username or password';
  return signIn.signInErrorText(err && err.status, err && err.message, signIn.isNetworkError(err) && !(err && err.status));
}

async function login() {
  const button = document.getElementById('login-submit');
  if (button && button.disabled) return;
  if (button) button.disabled = true;
  setLoginError('');
  try {
    const data = await api('/login', {
      method: 'POST',
      body: JSON.stringify({
        username: document.getElementById('username').value,
        password: document.getElementById('password').value,
      }),
    });
    token = data.token;
    sessionUser = data.user || null;
    localStorage.setItem('token', token);
    setLoginError('');
    clearLoginFields();
    if (showKioskBlock(sessionUser)) return;
    applyRoleNav();
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('app').classList.remove('hidden');
    await loadSignedInBranding();
    await reloadRefs();
    if (!location.hash) history.replaceState(null, '', location.pathname + location.search + '#dashboard');
    await applyRoute();
  } catch (err) {
    setLoginError(loginErrorFrom(err));
  } finally {
    if (button) button.disabled = false;
  }
}

function currentRole() {
  if (sessionUser && sessionUser.role) return sessionUser.role;
  if (!token) return '';
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = part + '='.repeat((4 - part.length % 4) % 4);
    const json = JSON.parse(atob(padded));
    return json.role || '';
  } catch (err) {
    return '';
  }
}

const PAGE_GROUPS = [
  { id: 'sales', label: 'Sales', pages: [
    { id: 'orders', label: 'Orders' }, { id: 'customers', label: 'CRM' }, { id: 'quotes', label: 'Quotes', money: true },
    { id: 'dockets', label: 'Delivery dockets' }, { id: 'invoices', label: 'Invoices', money: true },
  ] },
  { id: 'production', label: 'Production', pages: [
    { id: 'works', label: 'Works orders' }, { id: 'parts', label: 'Parts' }, { id: 'boms', label: 'BOMs' },
    { id: 'routings', label: 'Routings' }, { id: 'production', label: 'Production' },
  ] },
  { id: 'purchasing', label: 'Purchasing', pages: [
    { id: 'procurement', label: 'Purchase orders' }, { id: 'suppliers', label: 'Suppliers' },
    { id: 'stock', label: 'Stock' }, { id: 'bills', label: 'Supplier bills', money: true },
  ] },
  { id: 'attendance', label: 'Time & attendance', pages: [{ id: 'attendance', label: 'Time & attendance' }] },
  { id: 'settings', label: 'Settings', pages: [
    { id: 'rates', label: 'Rates', money: true }, { id: 'company', label: 'Company settings' },
    { id: 'xero', label: 'Xero' }, { id: 'pickup', label: 'Pickup' },
  ] },
];
const MONEY_PAGES = { quotes: true, invoices: true, bills: true, rates: true };
const MENU_ROLES = {
  dashboard: ['admin', 'office', 'workshop'],
  customers: ['admin', 'office'],
  suppliers: ['admin', 'office'],
  parts: ['admin', 'office', 'workshop'],
  boms: ['admin', 'office', 'workshop'],
  routings: ['admin', 'office', 'workshop'],
  quotes: ['admin', 'office'],
  orders: ['admin', 'office', 'workshop'],
  works: ['admin', 'office', 'workshop'],
  dockets: ['admin', 'office', 'workshop'],
  invoices: ['admin', 'office'],
  stock: ['admin', 'office'],
  procurement: ['admin', 'office', 'workshop'],
  bills: ['admin', 'office'],
  production: ['admin'],
  attendance: ['admin'],
  rates: ['admin'],
  company: ['admin'],
  xero: ['admin'],
  pickup: ['admin'],
  users: ['admin'],
  password: ['admin', 'office', 'workshop'],
};
const ROLE_PAGE_DEFAULTS = {
  office: {
    orders: { view: true, edit: true }, customers: { view: true, edit: true }, quotes: { view: true, edit: true },
    dockets: { view: true, edit: true }, invoices: { view: true, edit: true }, works: { view: true, edit: true },
    parts: { view: true, edit: true }, boms: { view: true, edit: true }, routings: { view: true, edit: true },
    production: { view: false, edit: false }, procurement: { view: true, edit: true }, suppliers: { view: true, edit: true },
    stock: { view: true, edit: true }, bills: { view: true, edit: true }, attendance: { view: false, edit: false },
    rates: { view: true, edit: false }, company: { view: false, edit: false }, xero: { view: false, edit: false },
    pickup: { view: false, edit: false },
  },
  workshop: {
    orders: { view: true, edit: false }, customers: { view: false, edit: false }, quotes: { view: false, edit: false },
    dockets: { view: true, edit: false }, invoices: { view: false, edit: false }, works: { view: true, edit: true },
    parts: { view: true, edit: false }, boms: { view: true, edit: false }, routings: { view: true, edit: false },
    production: { view: false, edit: false }, procurement: { view: true, edit: false }, suppliers: { view: false, edit: false },
    stock: { view: false, edit: false }, bills: { view: false, edit: false }, attendance: { view: false, edit: false },
    rates: { view: false, edit: false }, company: { view: false, edit: false }, xero: { view: false, edit: false },
    pickup: { view: false, edit: false },
  },
};

let sessionUser = null;
let accessCatalog = null;

function roleLabel(role) {
  return { admin: 'Admin', office: 'Office', workshop: 'Workshop', clock: 'Clock', pickup: 'Pickup' }[role] || role || '';
}

function isKioskRole(role) {
  return role === 'clock' || role === 'pickup';
}

function showKioskBlock(user) {
  const role = user && user.role;
  if (!isKioskRole(role)) return false;
  const loginScreen = document.getElementById('login-screen');
  const appRoot = document.getElementById('app');
  const block = document.getElementById('kiosk-block');
  if (loginScreen) loginScreen.classList.add('hidden');
  if (appRoot) appRoot.classList.add('hidden');
  if (block) block.classList.remove('hidden');
  const clock = role === 'clock';
  const message = document.getElementById('kiosk-block-message');
  const link = document.getElementById('kiosk-block-link');
  if (message) {
    message.textContent = clock
      ? 'This account is for the time clock. It cannot open the main Faber-X app.'
      : 'This account is for pickup signing. It cannot open the main Faber-X app.';
  }
  if (link) {
    link.href = clock ? '/clock' : '/pickup';
    link.textContent = clock ? 'Open the time clock' : 'Open pickup signing';
  }
  return true;
}

function currentAccess() {
  return sessionUser && sessionUser.access ? sessionUser.access : null;
}

function canSeePrices() {
  const access = currentAccess();
  if (access) return !!access.see_prices;
  return currentRole() === 'admin' || currentRole() === 'office';
}

function isAdmin() {
  const access = currentAccess();
  return !!(access && access.admin) || currentRole() === 'admin';
}

function hideMoney() {
  return !canSeePrices();
}

function pageAtDefault(page) {
  const role = currentRole();
  if (role === 'admin') return true;
  const access = currentAccess();
  const defaults = ROLE_PAGE_DEFAULTS[role] && ROLE_PAGE_DEFAULTS[role][page];
  const current = access && access.pages && access.pages[page];
  if (!defaults || !current) return true;
  return !!current.view === !!defaults.view && !!current.edit === !!defaults.edit;
}

function canView(page) {
  if (page === 'dashboard' || page === 'password') return true;
  if (page === 'users' || page === 'company') return currentRole() === 'admin';
  const access = currentAccess();
  if (access && access.admin) return true;
  if (pageAtDefault(page)) {
    const allowed = MENU_ROLES[page] || ['admin'];
    return allowed.includes(currentRole() || 'admin');
  }
  if (MONEY_PAGES[page] && !canSeePrices()) return false;
  if (access && access.pages && access.pages[page]) return !!access.pages[page].view;
  return false;
}

function canEdit(page) {
  if (page === 'users' || page === 'company') return currentRole() === 'admin';
  const access = currentAccess();
  if (access && access.admin) return true;
  if (pageAtDefault(page)) {
    if (currentRole() === 'office') return canView(page) && page !== 'rates';
    return false;
  }
  if (MONEY_PAGES[page] && !canSeePrices()) return false;
  if (access && access.pages && access.pages[page]) return !!access.pages[page].edit;
  return false;
}

function workshopActions() {
  const access = currentAccess();
  return !!(access && access.workshop_actions) || currentRole() === 'workshop';
}

function canCreateDocket() {
  return canEdit('dockets') || (workshopActions() && canView('dockets'));
}

function canInvoiceFromDocket() {
  return canSeePrices() && (pageAtDefault('dockets') ? currentRole() !== 'workshop' : canEdit('invoices'));
}

function invoiceHasXeroMarker(row) {
  return !!(row && (row.xero_invoice_id || String(row.xero_status || '').trim() || String(row.last_synced_at || '').trim()));
}

function canUpdateWorks() {
  return canEdit('works') || (workshopActions() && canView('works'));
}

function canReceiveGoods() {
  return canEdit('procurement') || (workshopActions() && canView('procurement'));
}

function applyRoleNav() {
  const role = currentRole() || 'admin';
  document.body.classList.toggle('role-workshop', role === 'workshop' || hideMoney());
  document.body.classList.toggle('hide-money', hideMoney());
  document.querySelectorAll('.app-header [data-menu]').forEach(item => {
    const allowed = canView(item.dataset.menu);
    item.classList.toggle('hidden', !allowed);
    item.classList.toggle('role-hidden', !allowed);
  });
  document.querySelectorAll('.top-cats [data-group]').forEach(group => {
    const any = [...document.querySelectorAll('#page-row [data-cat="' + group.dataset.group + '"]')]
      .some(item => !item.classList.contains('hidden') && !item.classList.contains('role-hidden'));
    group.classList.toggle('hidden', !any);
  });
  document.querySelectorAll('[data-edit]').forEach(item => {
    item.classList.toggle('hidden', !canEdit(item.dataset.edit));
  });
  syncMenu((location.hash || '#dashboard').replace(/^#/, '').split('/')[0]);
  const who = document.getElementById('signed-in');
  if (who) {
    who.textContent = sessionUser
      ? (sessionUser.full_name || sessionUser.username) + ' · ' + (sessionUser.role_label || roleLabel(sessionUser.role))
      : '';
  }
}

function clearLoginFields() {
  const username = document.getElementById('username');
  const password = document.getElementById('password');
  if (username) username.value = '';
  if (password) password.value = '';
}

function logout() {
  token = null;
  sessionUser = null;
  state.refsLoaded = false;
  state.refsLoading = null;
  localStorage.removeItem('token');
  const who = document.getElementById('signed-in');
  if (who) who.textContent = '';
  clearLoginFields();
  document.getElementById('app').classList.add('hidden');
  const kioskBlock = document.getElementById('kiosk-block');
  if (kioskBlock) kioskBlock.classList.add('hidden');
  document.getElementById('login-screen').classList.remove('hidden');
}

async function changePassword() {
  const error = document.getElementById('pw-error');
  const current = document.getElementById('pw-current').value;
  const next = document.getElementById('pw-new').value;
  const confirm = document.getElementById('pw-confirm').value;
  if (error) error.textContent = '';
  if (next.length < 10) {
    if (error) error.textContent = 'New password must be at least 10 characters.';
    return;
  }
  if (next !== confirm) {
    if (error) error.textContent = 'New password and confirmation do not match.';
    return;
  }
  const button = document.getElementById('pw-save');
  if (button) button.disabled = true;
  try {
    await api('/me/password', {
      method: 'POST',
      body: JSON.stringify({ current_password: current, new_password: next, confirm_password: confirm }),
    });
    document.getElementById('pw-current').value = '';
    document.getElementById('pw-new').value = '';
    document.getElementById('pw-confirm').value = '';
    const message = document.getElementById('login-message');
    if (message) message.textContent = 'Password changed. Log in with your new password.';
    const loginError = document.getElementById('login-error');
    if (loginError) loginError.textContent = '';
    const loginPassword = document.getElementById('password');
    if (loginPassword) loginPassword.value = '';
    logout();
  } catch (err) {
    if (error) error.textContent = err.message || 'Could not change password';
  } finally {
    if (button) button.disabled = false;
  }
}

const SECTIONS = ['dashboard', 'customers', 'suppliers', 'parts', 'boms', 'routings', 'quotes', 'orders', 'works', 'dockets', 'invoices', 'stock', 'procurement', 'bills', 'production', 'attendance', 'rates', 'company', 'xero', 'pickup', 'users', 'password'];
const scrollMemory = {};
let routeHash = '';

function revealSection(id) {
  document.querySelectorAll('.section').forEach(section => section.classList.toggle('hidden', section.id !== id));
  syncMenu(id);
}

function syncMenu(sectionId) {
  const topLink = document.querySelector('.top-cats [data-menu="' + sectionId + '"]');
  const page = document.querySelector('#page-row [data-menu="' + sectionId + '"]');
  const cat = (topLink && topLink.dataset.cat) || (page && page.dataset.cat) || '';
  document.querySelectorAll('.top-cats [data-cat]').forEach(item => {
    item.classList.toggle('active', item.dataset.cat === cat);
  });
  document.querySelectorAll('#page-row [data-menu]').forEach(link => {
    link.hidden = link.dataset.cat !== cat;
    link.classList.toggle('active', link.dataset.menu === sectionId);
  });
  const row = document.getElementById('page-row');
  if (row) row.hidden = !cat || !!topLink;
  const header = document.querySelector('.app-header');
  if (header) document.documentElement.style.setProperty('--app-header-h', header.offsetHeight + 'px');
  if (phoneLayout()) {
    document.querySelectorAll('#page-row [data-menu]').forEach(link => {
      if (!link.classList.contains('role-hidden') && !link.classList.contains('hidden')) link.hidden = false;
    });
    if (row) row.hidden = false;
  }
  labelStackedTables();
  layoutTableScrolls();
}

function phoneLayout() {
  return window.matchMedia && window.matchMedia('(max-width: 600px)').matches;
}

function setNavOpen(open) {
  document.body.classList.toggle('nav-open', !!open);
  const toggle = document.getElementById('nav-toggle');
  const scrim = document.getElementById('nav-scrim');
  if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (scrim) scrim.hidden = !open;
  if (open) {
    const cats = document.querySelector('.top-cats');
    if (cats) document.documentElement.style.setProperty('--phone-cats-h', cats.offsetHeight + 'px');
  }
}

function labelStackedTables(root) {
  (root || document).querySelectorAll('table').forEach(table => {
    const heads = [...table.querySelectorAll('thead tr:first-child th')].map(th => String(th.textContent || '').replace(/[▲▼]/g, '').trim());
    table.querySelectorAll('tbody tr').forEach(tr => {
      [...tr.cells].forEach((cell, index) => {
        if (heads[index]) cell.setAttribute('data-label', heads[index]);
      });
    });
  });
}

function stickyTopFor(table, headerBottom) {
  let top = headerBottom;
  const host = table.closest('.section, .modal') || document;
  host.querySelectorAll('.record-top').forEach(bar => {
    if (!bar.getClientRects().length) return;
    const position = getComputedStyle(bar).position;
    if (position !== 'sticky' && position !== 'fixed') return;
    if (!(bar.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    const rect = bar.getBoundingClientRect();
    if (rect.height < 1) return;
    const stuckBottom = headerBottom + rect.height;
    if (stuckBottom > top) top = stuckBottom;
  });
  return top;
}

function layoutTableScrolls() {
  const app = document.getElementById('app');
  const header = document.querySelector('.app-header');
  if (!app || app.classList.contains('hidden') || !header) return;
  if (phoneLayout()) labelStackedTables(app);
  const headerBottom = header.getBoundingClientRect().bottom;
  document.querySelectorAll('#app .table-scroll').forEach(wrap => {
    const table = wrap.querySelector('table');
    if (!table || table.offsetParent === null) return;
    const thead = table.tHead;
    if (thead) {
      thead.style.transform = '';
      thead.classList.remove('is-stuck');
    }
    const wide = table.scrollWidth > wrap.clientWidth + 1;
    wrap.classList.toggle('is-wide', wide);
    const stickTop = wide ? 0 : stickyTopFor(table, headerBottom);
    wrap.style.setProperty('--table-stick-top', stickTop + 'px');
    const firstRow = thead && thead.rows[0];
    wrap.style.setProperty('--table-head-h', (firstRow ? firstRow.getBoundingClientRect().height : 0) + 'px');
  });
}

function installTableHeadStick() {
  if (installTableHeadStick.done) return;
  installTableHeadStick.done = true;
  let queued = false;
  const queue = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      layoutTableScrolls();
    });
  };
  window.addEventListener('resize', queue);
  const root = document.getElementById('app') || document.body;
  new MutationObserver(queue).observe(root, { childList: true, subtree: true });
}

function firstVisiblePage(cat) {
  const link = [...document.querySelectorAll('#page-row [data-cat="' + cat + '"]')]
    .find(item => !item.classList.contains('hidden'));
  return link ? link.dataset.menu : '';
}

function setRecordMode(id, on) {
  const section = document.getElementById(id);
  if (section) section.classList.toggle('record-mode', !!on);
}

function hideEl(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('hidden');
}

function sectionAllowed(id) {
  return canView(id);
}

function showSection(id, options) {
  const keep = options && (options.keep || options.keepPartEditor);
  if (!SECTIONS.includes(id)) id = 'dashboard';
  if (!sectionAllowed(id)) {
    status('You do not have access to that page.', true);
    id = 'dashboard';
  }
  revealSection(id);
  setRecordMode(id, false);
  if (id === 'customers') { if (!keep) cancelCustomerForm(); loadCustomers(); }
  if (id === 'suppliers') { if (!keep) cancelSupplierForm(); loadSuppliers(); }
  if (id === 'quotes') {
    if (!keep) { state.quote = null; hideEl('quote-editor'); }
    loadQuotes();
  }
  if (id === 'rates') loadRates();
  if (id === 'company') loadCompany();
  if (id === 'users') {
    if (!keep) {
      editingUserId = null;
      hideEl('user-form');
    }
    loadUsers();
  }
  if (id === 'attendance') loadAttendance();
  if (id === 'xero') {
    if (!canView('xero')) { revealSection('dashboard'); return; }
    loadXero();
  }
  if (id === 'pickup') {
    if (!canView('pickup')) { revealSection('dashboard'); return; }
    loadPickupSettings();
  }
  if (id === 'dashboard') loadDashboard();
  if (id === 'bills') loadBills();
  if (id === 'orders') {
    if (!keep) { state.order = null; hideEl('order-editor'); }
    loadOrders();
  }
  if (id === 'works') {
    if (!keep) hideEl('works-detail');
    loadWorks();
  }
  if (id === 'dockets') {
    if (!keep) hideEl('docket-detail');
    loadDockets();
  }
  if (id === 'invoices') {
    if (!keep) {
      hideEl('invoice-detail');
      hideEl('add-invoice-form');
    }
    loadInvoices();
  }
  if (id === 'stock') {
    if (!keep) {
      hideEl('stock-record');
      hideEl('add-stock-form');
    }
    loadStock();
  }
  if (id === 'procurement') {
    if (!keep) { hideEl('po-detail'); hideEl('add-po-form'); }
    loadPOs();
  }
  if (id === 'production') {
    if (!keep) { hideEl('mo-detail'); hideEl('add-mo-form'); }
    loadMOs();
  }
  if (id === 'parts') {
    if (!keep) closePart();
    loadParts();
  }
  if (id === 'boms') loadBoms();
  if (id === 'routings') loadRoutings();
  restoreScroll(id, false);
}

function captureScroll() {
  const section = document.querySelector('.section:not(.hidden)');
  if (!section) return;
  const record = /^#(order|quote|part|bom|routing|customer|supplier|stock|po|mo|invoice|wo|docket)\/(\d+|new)$/.test(routeHash);
  scrollMemory[section.id + (record ? ':record' : ':list')] = window.scrollY;
}

function restoreScroll(sectionId, record) {
  const y = scrollMemory[sectionId + (record ? ':record' : ':list')] || 0;
  requestAnimationFrame(() => window.scrollTo(0, y));
}

let formDirty = false;
let viewDirty = false;
const RECORD_LIST = { order: 'orders', quote: 'quotes', part: 'parts', bom: 'boms', routing: 'routings', customer: 'customers', supplier: 'suppliers', stock: 'stock', po: 'procurement', mo: 'production', invoice: 'invoices', bill: 'bills', wo: 'works', docket: 'dockets', user: 'users' };

function markClean() { formDirty = false; viewDirty = false; }

function markFormDirty() {
  if (pageViews().length) viewDirty = true;
  else formDirty = true;
}

function visibleFormRoot(target) {
  const open = pageViews();
  if (open.length) {
    const modal = open[open.length - 1];
    if (!target || modal.contains(target)) return modal;
    return null;
  }
  const section = (target && target.closest && target.closest('.section')) || document.querySelector('#app .section:not(.hidden)');
  if (!section || section.classList.contains('hidden') || section.id === 'dashboard') return null;
  if (target) {
    const form = target.closest('.form-box, .editor, .po-editor, .record-page, #quote-editor, #order-editor, #part-editor, #invoice-detail, #docket-detail, #works-detail, #bill-detail, #stock-record, #po-detail, #mo-detail, #add-po-form');
    if (form && !form.classList.contains('hidden') && !form.closest('.hidden')) return form;
    if (['rates', 'company', 'xero', 'pickup', 'attendance', 'password'].includes(section.id)) return section;
    return null;
  }
  const form = [...section.querySelectorAll('.form-box, .editor, .po-editor, .record-page, #quote-editor, #order-editor, #part-editor, #invoice-detail, #docket-detail, #works-detail, #bill-detail, #stock-record, #po-detail, #mo-detail, #add-po-form')]
    .find(el => !el.classList.contains('hidden') && !el.closest('.hidden'));
  if (form) return form;
  if (['rates', 'company', 'xero', 'pickup', 'attendance', 'password'].includes(section.id)) return section;
  return null;
}

function confirmLeave() {
  const root = visibleFormRoot();
  const dirty = !!root && (pageViews().length ? viewDirty : formDirty);
  if (!dirty) return true;
  if (!confirm('Leave this page and lose unsaved changes?')) return false;
  if (pageViews().length) viewDirty = false;
  else formDirty = false;
  return true;
}

function noteFormEvent(event) {
  if (!token || !event.target || !event.target.closest || !event.target.closest('#app')) return;
  if (event.isTrusted === false) return;
  const root = visibleFormRoot(event.target);
  if (!Dirty.countsAsFormEdit(event.target, root)) return;
  markFormDirty();
}

function pageViews() {
  return ['customer-modal', 'supplier-modal', 'create-modal', 'flow-modal', 'convert-modal', 'record-modal', 'view-modal', 'docket-warn-modal', 'docket-finished-modal']
    .map(id => document.getElementById(id))
    .filter(el => el && !el.classList.contains('hidden'));
}

function syncPageView() {
  const open = pageViews().length > 0;
  if (open && !document.body.classList.contains('page-view')) viewDirty = false;
  if (!open) viewDirty = false;
  document.body.classList.toggle('page-view', open);
}

let leftStartPage = false;

function navigate(hash) {
  const next = hash.startsWith('#') ? hash : '#' + hash;
  if (!confirmLeave()) return;
  if ((location.hash || '#dashboard') === next) return applyRoute();
  leftStartPage = true;
  location.hash = next;
}

function listHashFor(hash) {
  const match = String(hash || '').match(/^#([a-z]+)\//);
  return match && RECORD_LIST[match[1]] ? '#' + RECORD_LIST[match[1]] : '#dashboard';
}

function goBack() {
  if (!confirmLeave()) return;
  if (pageViews().length) {
    const open = pageViews();
    open[open.length - 1].classList.add('hidden');
    syncPageView();
    if (history.state && history.state.faber) history.back();
    return;
  }
  const here = location.hash || '#dashboard';
  const fromApp = leftStartPage || (history.state && history.state.faber);
  if (fromApp && window.history.length > 1) {
    history.back();
    return;
  }
  if (/^#[a-z]+\/(\d+|new)$/.test(here)) navigate(listHashFor(here));
  else navigate('#dashboard');
}

function installBackButtons() {
  document.querySelectorAll('.section > h1').forEach(heading => {
    if (heading.closest('.page-head') || heading.closest('#dashboard')) return;
    const bar = document.createElement('div');
    bar.className = 'page-head';
    heading.parentNode.insertBefore(bar, heading);
    bar.appendChild(heading);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn-secondary page-back';
    button.textContent = 'Back';
    button.addEventListener('click', goBack);
    bar.insertBefore(button, heading);
  });
}

function listApi() {
  return {
    list: moduleName => api('/saved-views?module=' + encodeURIComponent(moduleName)),
    save: body => api('/saved-views', { method: 'POST', body: JSON.stringify(body) }),
    update: (id, body) => api('/saved-views/' + id, { method: 'PUT', body: JSON.stringify(body) }),
    remove: id => api('/saved-views/' + id, { method: 'DELETE' }),
  };
}

function statusPillHtml(status) {
  const text = statusLabel(status || '');
  return typeof Lists !== 'undefined' && Lists.statusPill ? Lists.statusPill(text) : `<span class="pill neutral">${esc(text)}</span>`;
}

function backButtonHtml(action) {
  return `<button type="button" class="btn-secondary record-back" data-action="${esc(action || 'go-back')}">Back</button>`;
}

function statusLabel(value) {
  const labels = {
    confirmed: 'Confirmed',
    in_production: 'In production',
    ready: 'Ready for delivery',
    part_delivered: 'Partly delivered',
    delivered: 'Delivered',
    invoiced: 'Invoiced',
    not_started: 'Not started',
    in_progress: 'In progress',
    finished: 'Finished',
    cancelled: 'Cancelled',
    draft: 'Draft',
    accepted: 'Accepted',
    dispatched: 'Dispatched',
    sent: 'Sent',
    paid: 'Paid',
    unpaid: 'Unpaid',
    partially_received: 'Partially received',
    received: 'Received',
  };
  return labels[value] || value || '';
}

function todayInput() {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
}

function formatDateAU(value) {
  if (!value) return '';
  const day = String(value).slice(0, 10);
  const match = day.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) return match[3] + '/' + match[2] + '/' + match[1];
  return formatDay(value);
}

function listHelpers() {
  return {
    aud: listMoney,
    date: formatDateAU,
    status: statusLabel,
    orderLink: row => row.order_id ? `<a href="#order/${row.order_id}">${esc(row.order_number)}</a>` : '',
    quoteLink: row => {
      const label = row.quote_number || '';
      if (!label) return '';
      if (!canView('quotes')) return esc(label);
      return row.quote_id ? `<a href="#quote/${row.quote_id}">${esc(label)}</a>` : esc(label);
    },
    customerLink: (row, field) => customerPageLink(row && row.customer_id, row && row[field]),
    recordLink: (kind, id, label) => id && label ? recordAnchor(kind, id, label) : esc(label || ''),
    partLink: (row, field) => row && row.part_id && row[field] ? recordAnchor('part', row.part_id, row[field]) : esc((row && row[field]) || ''),
    stockLink: (row, field) => row && row.stock_id && row[field] ? recordAnchor('stock', row.stock_id, row[field]) : esc((row && row[field]) || ''),
    supplierLink: (row, field) => supplierPageLink(row && row.supplier_id, row && row[field]),
    poAttached: row => hideMoney() ? '' : ((row.po_files && row.po_files.length) ? '<span class="tag" title="PO attached">📎 Yes</span>' : 'No'),
  };
}

async function documentListMode(moduleName) {
  const session = typeof Lists !== 'undefined' ? Lists.readSession(moduleName) : null;
  if (session && session.touched) return session.settings && session.settings.mode === 'lines' ? 'lines' : 'collated';
  try {
    const modes = await api('/list-modes');
    if (modes[moduleName] === 'lines') return 'lines';
  } catch (err) { /* collated until the preference is available */ }
  return 'collated';
}

function documentListPath(moduleName, mode) {
  const base = moduleName === 'purchase-orders' ? '/purchase-orders' : '/' + moduleName;
  return mode === 'lines' ? base + '/lines' : base;
}

function withoutMoneyColumns(columns) {
  return (columns || []).filter(column => column.key !== 'yet_to_invoice' && !/price|cost|total|gst|margin|markup|discount/i.test(column.key || ''));
}

function withoutPoColumns(columns) {
  return (columns || []).filter(column => column.key !== 'po_attached');
}

function visibleColumns(columns) {
  let next = columns || [];
  if (hideMoney()) next = withoutMoneyColumns(next);
  if (hideMoney()) next = withoutPoColumns(next);
  return next;
}

function mountDocumentList(table, moduleName, columnSets, rows, openHash, mode, views) {
  if (!table || typeof Lists === 'undefined') return;
  if (columnSets) {
    columnSets = {
      collated: visibleColumns(columnSets.collated),
      lines: visibleColumns(columnSets.lines),
    };
  }
  Lists.mount(table, {
    module: moduleName,
    columnSets,
    columns: columnSets[mode] || columnSets.collated,
    rows,
    mode,
    openHash,
    onOpen: navigate,
    onStatus: status,
    api: listApi(),
    views,
    fetchRows: next => api(documentListPath(moduleName, next)),
    onMode: next => api('/list-modes', { method: 'PUT', body: JSON.stringify({ module: moduleName, mode: next }) }).catch(() => {}),
  });
  const section = table.closest('.section');
  if (section) restoreScroll(section.id, false);
}

function mountRows(table, moduleName, columns, rows, openHash, views) {
  columns = visibleColumns(columns);
  if (!table || typeof Lists === 'undefined') return;
  Lists.mount(table, {
    module: moduleName,
    columns,
    rows,
    openHash,
    onOpen: navigate,
    onStatus: status,
    api: listApi(),
    views,
  });
  const section = table.closest('.section');
  if (section) restoreScroll(section.id, false);
}

async function listViews(moduleName) {
  try { return await api('/saved-views?module=' + encodeURIComponent(moduleName)); }
  catch (err) { return []; }
}

async function loadDocumentList(moduleName) {
  const base = moduleName === 'purchase-orders' ? '/purchase-orders' : '/' + moduleName;
  const [mode, rows, lines, views] = await Promise.all([
    documentListMode(moduleName),
    api(base),
    api(base + '/lines'),
    listViews(moduleName),
  ]);
  return { mode, rows, shown: mode === 'lines' ? lines : rows, views };
}

const RECORD_SECTION = {
  order: 'orders', quote: 'quotes', part: 'parts', bom: 'parts', routing: 'parts',
  customer: 'customers', supplier: 'suppliers', stock: 'stock', po: 'procurement', mo: 'production', invoice: 'invoices', bill: 'bills',
  wo: 'works', docket: 'dockets', user: 'users',
};

function syncNewDraftKeep(hash) {
  const record = /^#(order|quote|part|bom|routing|customer|supplier|stock|po|mo|invoice|bill|wo|docket|user)\//.test(hash || '');
  if (hash !== '#quote/new' && !record) newDraftKeep.quote = false;
  if (hash !== '#order/new' && !record) newDraftKeep.order = false;
  if (hash !== '#part/new' && !record) newDraftKeep.part = false;
}

async function applyRoute() {
  if (location.hash === '#clock' || location.pathname === '/clock') {
    location.replace('/clock');
    return;
  }
  if (!token || isEmbed()) return;
  try {
    const me = await api('/me');
    sessionUser = me.user;
    if (showKioskBlock(sessionUser)) return;
    applyRoleNav();
  } catch (err) { return; }
  captureScroll();
  const hash = location.hash || '#dashboard';
  if (routeHash && routeHash !== hash) markClean();
  routeHash = hash;
  syncNewDraftKeep(hash);
  if (showKioskBlock(sessionUser)) return;
  if (hash === '#quote/new') return canEdit('quotes') ? openNewQuote() : showSection(sectionAllowed('quotes') ? 'quotes' : 'dashboard');
  if (hash === '#order/new') {
    if (!canEdit('orders')) return showSection('orders');
    return sectionAllowed('orders') ? openNewOrder() : showSection('dashboard');
  }
  if (hash === '#part/new') return canEdit('parts') ? openNewPart() : showSection('parts');
  const record = hash.match(/^#(order|quote|part|bom|routing|customer|supplier|stock|po|mo|invoice|bill|wo|docket|user)\/(\d+)$/);
  if (record) {
    if (!sectionAllowed(RECORD_SECTION[record[1]])) return showSection('dashboard');
    revealSection(RECORD_SECTION[record[1]]);
    restoreScroll(RECORD_SECTION[record[1]], true);
    return openRecordPage(record[1], record[2]);
  }
  const section = hash.slice(1);
  showSection(SECTIONS.includes(section) ? section : 'dashboard');
}

async function apiOrEmpty(path) {
  try { return await api(path); }
  catch (err) { if (err.status === 403) return []; throw err; }
}

async function loadRefs(force) {
  if (!force && state.refsLoaded) return;
  if (!force && state.refsLoading) return state.refsLoading;
  const pending = (async () => {
    const refs = await api('/refs');
    state.parts = refs.parts || [];
    state.stock = refs.stock || [];
    state.groups = refs.workstation_groups || [];
    state.productGroups = refs.product_groups || [];
    state.rates = refs.rates || [];
    state.customers = refs.customers || [];
    state.suppliers = Array.isArray(refs.suppliers) ? refs.suppliers : [];
    state.deliveryTerms = refs.delivery_terms || [];
    state.refsLoaded = true;
  })();
  state.refsLoading = pending;
  try { await pending; }
  finally { if (state.refsLoading === pending) state.refsLoading = null; }
}

async function loadSignedInBranding() {
  try {
    state.company = await api('/company');
    if (typeof applyCompanyBranding === 'function') applyCompanyBranding(state.company);
  } catch (err) { /* the header keeps the default logo if company details cannot be read */ }
}

async function reloadRefs() {
  state.refsLoaded = false;
  await loadRefs(true);
}

async function ensureDeliveryTerms() {
  if (state.deliveryTerms) return state.deliveryTerms;
  state.deliveryTerms = await api('/delivery-terms');
  return state.deliveryTerms;
}

function termsSelect(id, value) {
  const current = value || '';
  const labels = (state.deliveryTerms || []).map(row => row.label);
  const extra = current && !labels.includes(current) ? `<option value="${esc(current)}" selected>${esc(current)}</option>` : '';
  const options = labels.map(label => `<option value="${esc(label)}"${label === current ? ' selected' : ''}>${esc(label)}</option>`).join('');
  return `<select id="${id}"><option value="">—</option>${extra}${options}</select>`;
}

const FLOOR_TILES = [
  ['overdue', 'Overdue'],
  ['due_today', 'Due today'],
  ['due_week', 'Due this week'],
  ['in_progress', 'In progress'],
  ['not_started', 'Not started'],
];

function paintFloor(data) {
  const quote = document.getElementById('floor-quote');
  if (quote && data.quote) {
    quote.querySelector('p').textContent = data.quote.text;
    quote.querySelector('cite').textContent = data.quote.author;
    quote.dataset.date = data.quote.date || data.today || '';
  }
  const tiles = document.getElementById('floor-tiles');
  if (tiles) {
    tiles.innerHTML = FLOOR_TILES.map(([key, label]) => `<button type="button" class="${esc(key)}" data-action="floor-filter" data-bucket="${key}"><span>${esc(label)}</span><strong>${esc((data.counts && data.counts[key]) || 0)}</strong></button>`).join('');
  }
  const table = document.getElementById('floor-works');
  if (!table) return;
  if (typeof Lists !== 'undefined' && Lists.fitList) Lists.fitList(table);
  const body = table.querySelector('tbody');
  body.innerHTML = (data.works || []).map(row => `<tr class="${row.overdue ? 'overdue' : ''}">
      <td class="col-id" title="${esc(row.number || '')}">${recordAnchor('wo', row.id, row.number || '')}</td>
      <td class="col-id" title="${esc(row.part_number || '')}">${row.part_id ? recordAnchor('part', row.part_id, row.part_number || '') : esc(row.part_number || '')}</td>
      <td class="desc col-flex" title="${esc(row.part_name || '')}">${row.part_id && row.part_name ? recordAnchor('part', row.part_id, row.part_name) : esc(row.part_name || '')}</td>
      <td class="col-num right" title="${esc(row.quantity)}">${esc(row.quantity)}</td>
      <td class="col-num right" title="${esc(row.finished_qty || 0)}">${esc(row.finished_qty || 0)}</td>
      <td class="col-id" title="${esc(row.customer_number || '')}">${customerPageLink(row.customer_id, row.customer_number)}</td>
      <td class="col-flex" title="${esc(row.customer_name || '')}">${customerPageLink(row.customer_id, row.customer_name)}</td>
      <td class="col-id" title="${esc(row.order_number || '')}">${row.order_id ? recordAnchor('order', row.order_id, row.order_number || '') : esc(row.order_number || '')}</td>
      <td class="col-status" title="${esc(statusLabel(row.status))}">${statusPillHtml(row.status)}</td>
      <td class="col-due due" title="${esc((row.overdue ? 'Overdue ' : '') + (formatDateAU(row.due_date) || ''))}">${row.overdue ? '<span class="pill bad">Overdue</span> ' : ''}${esc(formatDateAU(row.due_date) || '—')}</td>
    </tr>`).join('') || '<tr><td colspan="10">No open works orders</td></tr>';
  if (typeof Lists !== 'undefined' && Lists.fitList) Lists.fitList(table);
}

async function loadFloor() {
  try {
    const data = await api('/dashboard');
    state.floor = data;
    paintFloor(data);
  } catch (err) { /* the rest of the dashboard can still load */ }
}

async function loadDashboard() {
  await loadFloor();
  if (hideMoney() || (!canView('quotes') && !canView('customers'))) return;
  try {
    await loadRefs();
    const quotes = await api('/quotes');
    document.getElementById('open-quotes').textContent = quotes.length;
    document.getElementById('customer-count').textContent = state.customers.length;
    document.getElementById('part-count').textContent = state.parts.length;
    const example = state.parts.find(part => part.number === 'AP04655');
    document.getElementById('example-cost').textContent = example ? aud(example.net_cost) : '-';
  } catch (err) { /* login handles auth */ }
}

function recordLabel(kind, id) {
  if (id == null || id === '') return '';
  const numId = Number(id);
  if (kind === 'customer') {
    const row = state.customers.find(item => item.id === numId);
    return row ? customerOptionLabel(row) : '';
  }
  if (kind === 'part') {
    const row = state.parts.find(item => item.id === numId);
    return row ? (row.number || '') : '';
  }
  if (kind === 'stock') {
    const row = state.stock.find(item => item.id === numId);
    return row ? (row.sku || row.name || '') : '';
  }
  if (kind === 'product-group') {
    const row = state.productGroups.find(item => item.id === numId);
    return row ? (row.code + ' ' + row.name).trim() : '';
  }
  if (kind === 'workstation') {
    const row = state.groups.find(item => item.id === numId);
    return row ? (row.code + ' ' + row.name).trim() : '';
  }
  if (kind === 'supplier') {
    const row = state.suppliers.find(item => item.id === numId);
    return row ? customerOptionLabel(row) : '';
  }
  return '';
}

async function searchRecords(kind, q) {
  const query = '?q=' + encodeURIComponent(q || '') + '&limit=15';
  if (kind === 'customer') {
    const rows = await api('/customers' + query);
    return rows.map(row => ({ id: row.id, label: row.number || row.name || '', number: row.number || '', description: row.name || '', raw: row }));
  }
  if (kind === 'part') {
    const rows = await api('/parts' + query);
    return rows.map(row => ({ id: row.id, label: row.number || row.name || '', number: row.number || '', description: row.name || '', raw: row }));
  }
  if (kind === 'stock') {
    const rows = await api('/stock' + query);
    return rows.map(row => ({ id: row.id, label: row.sku || row.name || '', number: row.sku || '', description: row.sku ? (row.name || '') : '', raw: row }));
  }
  if (kind === 'product-group') {
    const rows = await api('/product-groups' + query);
    return rows.map(row => ({ id: row.id, label: (row.code + ' ' + row.name).trim(), raw: row }));
  }
  if (kind === 'workstation') {
    const rows = await api('/workstation-groups' + query);
    return rows.map(row => ({ id: row.id, label: (row.code + ' ' + row.name).trim(), raw: row }));
  }
  if (kind === 'supplier') {
    const rows = await api('/suppliers' + query);
    return rows.map(row => ({ id: row.id, label: row.number || row.name || '', number: row.number || '', description: row.name || '', raw: row }));
  }
  return [];
}

function onSearchPick(host, item) {
  if (host.dataset.split === 'name' && host._typeahead) {
    const number = item ? (item.number || (item.raw && item.raw.number) || '') : '';
    host._typeahead.set(item ? item.id : '', number, '');
  }
  const kind = host.dataset.search;
  const prefix = host.dataset.prefix;
  const field = host.dataset.field;
  const hiddenId = host.dataset.hiddenId;
  if (hiddenId === 'q-customer' && state.quote) {
    state.quote.customer_id = item ? item.id : '';
    const name = document.getElementById('q-customer-name');
    if (name) name.value = item && item.raw ? (item.raw.name || '') : '';
    refreshCustomerOpen('q-customer-open', item ? item.id : '', item && item.raw ? item.raw : namedCustomer(item && item.id, state.quote));
    refreshQuoteCustomerDrive();
  }
  if (hiddenId === 'ord-customer' && state.order) {
    state.order.customer_id = item ? Number(item.id) : null;
    const name = document.getElementById('ord-customer-name');
    if (name) name.value = item && item.raw ? (item.raw.name || '') : '';
    refreshCustomerOpen('ord-customer-open', item ? item.id : '', item && item.raw ? item.raw : namedCustomer(item && item.id, state.order));
  }
  if (hiddenId === 'part-customer' && state.partDraft) {
    state.partDraft.customer_id = item ? item.id : '';
    state.partDraft.customer_number = item && item.raw ? (item.raw.number || '') : '';
    state.partDraft.customer_name = item && item.raw ? (item.raw.name || '') : '';
    const banner = document.getElementById('part-customer-banner');
    if (banner) banner.innerHTML = partCustomerBanner(state.partDraft);
  }
  if (hiddenId === 'i-customer') {
    refreshCustomerOpen('i-customer-open', item ? item.id : '', item && item.raw ? item.raw : null);
  }
  if (hiddenId === 'mo-part') {
    const product = document.getElementById('mo-product');
    const part = item && item.raw ? item.raw : (item ? state.parts.find(row => row.id === Number(item.id)) : null);
    if (product) product.value = part ? (part.name || '') : '';
    renderMoMaterials(part);
  }
  if (hiddenId === 'po-supplier' && state.poDraft) {
    readPoLines();
    state.poDraft.supplier_id = item ? Number(item.id) : '';
    repricePoForSupplier();
    renderPoLines();
    return;
  }
  if (field === 'po-material' && state.poDraft) {
    readPoLines();
    const line = state.poDraft.lines[Number(host.dataset.row)];
    if (!line) return;
    line.stock_id = item ? Number(item.id) : '';
    if (item) fillPoLinePrice(line, true);
    if (!line.expected_date) line.expected_date = (document.getElementById('po-due') || {}).value || '';
    ensurePoBlankRow();
    renderPoLines();
    return;
  }
  if (field === 'material-supplier' && state.materialDraft) {
    const row = state.materialDraft.suppliers[Number(host.dataset.row)];
    if (row) row.supplier_id = item ? Number(item.id) : '';
    return;
  }
  if (field === 'part') {
    pickPart(prefix, item ? item.id : '');
    return;
  }
  if (field === 'order-part' && state.order) {
    const line = state.order.lines[Number(host.dataset.row)];
    if (!line) return;
    line.part_id = item ? Number(item.id) : null;
    line.part_number = item && item.raw ? item.raw.number : '';
    line.part_name = item && item.raw ? item.raw.name : (item ? (item.description || '') : '');
    const label = document.getElementById('ol-' + host.dataset.row + '-desc');
    if (label) label.textContent = line.part_name || '';
    return;
  }
  if (!prefix || host.dataset.row == null || !field) return;
  const draft = draftFor(prefix);
  if (!draft) return;
  const row = (field === 'stock_id' || field === 'product_group_id' ? draft.bomLines : draft.routingLines)[Number(host.dataset.row)];
  if (!row) return;
  row[field] = item ? item.id : '';
  if (field === 'stock_id') {
    const stock = item && item.raw ? item.raw : stockOf(row.stock_id);
    if (stock) {
      row.product_group_id = stock.product_group_id || '';
      row.uom = stock.unit || row.uom || '';
      const groupHost = document.getElementById(prefix + '-bom-' + host.dataset.row + '-group');
      if (groupHost && groupHost._typeahead) groupHost._typeahead.set(row.product_group_id, recordLabel('product-group', row.product_group_id));
      const uomEl = document.querySelector(`[data-prefix="${prefix}"][data-list="bomLines"][data-row="${host.dataset.row}"][data-bind="uom"]`);
      if (uomEl) uomEl.value = row.uom;
    }
    refreshCosts(prefix);
    return;
  }
  if (field === 'workstation_group_id') {
    rerender(prefix);
    return;
  }
  refreshCosts(prefix);
}

function bindRecordSearches(root) {
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll('.typeahead-host').forEach(host => {
    const kind = host.dataset.search;
    const value = host.dataset.value || '';
    const lists = { part: state.parts, stock: state.stock, customer: state.customers, supplier: state.suppliers };
    const identity = (lists[kind] || []).find(row => row.id === Number(value));
    let label = recordLabel(kind, value);
    let description = '';
    if (identity && (kind === 'part' || kind === 'customer' || kind === 'supplier')) {
      label = identity.number || identity.name || '';
      description = identity.number ? (identity.name || '') : '';
    } else if (identity && kind === 'stock') {
      label = identity.sku || identity.name || '';
      description = identity.sku ? (identity.name || '') : '';
    }
    if (host.dataset.split === 'name') description = '';
    Typeahead.mount(host, {
      hiddenId: host.dataset.hiddenId || '',
      value,
      label,
      description,
      placeholder: ({
        customer: 'Customer number or name',
        part: 'Part number or name',
        stock: 'Material code or name',
        'product-group': 'Product group',
        workstation: 'Workstation group',
        supplier: 'Supplier number or name',
      })[kind] || 'Type to search',
      search: q => searchRecords(kind, q),
      onPick: item => { markFormDirty(); onSearchPick(host, item); },
      createLabel: query => {
        const noun = ({
          customer: 'customer',
          part: 'part',
          stock: 'stock item',
          'product-group': 'product group',
          workstation: 'workstation group',
          supplier: 'supplier',
        })[kind] || 'record';
        const typed = String(query || '').trim();
        return typed ? '+ Create new ' + noun + ' "' + typed + '"' : '+ Create new ' + noun;
      },
      onCreate: query => openCreateFromSearch(host, kind, query),
    });
  });
}

async function loadCustomers() {
  const [rows, views] = await Promise.all([api('/customers'), listViews('customers')]);
  state.customers = rows.slice();
  mountRows(document.getElementById('customers-table'), 'customers', [
    { key: 'number', label: 'Number', value: row => row.number || '', html: row => customerPageLink(row.id, row.number) },
    { key: 'name', label: 'Name', value: row => row.name || '', html: row => customerPageLink(row.id, row.name) },
    { key: 'contact', label: 'Contact', value: row => row.contact || '' },
    { key: 'company', label: 'Company', value: row => row.company || '' },
    { key: 'phone', label: 'Phone', value: row => row.phone || '' },
    { key: 'status', label: 'Status', value: row => row.status || '' },
    { key: 'abn', label: 'ABN', value: row => row.abn || '' },
    { key: 'contact_started', label: 'Contact started', type: 'date', value: row => formatDateAU(row.contact_started), sortValue: row => row.contact_started || '' },
    { key: 'next_contact', label: 'Next contact', type: 'date', value: row => formatDateAU(row.next_contact), sortValue: row => row.next_contact || '' },
  ], state.customers, row => '#customer/' + row.id, views);
}

const PARTY_FIELDS = ['name', 'contact', 'company', 'email', 'phone', 'address', 'notes'];
const CUSTOMER_EXTRA_FIELDS = [
  ['status', 'Status', 'text'], ['abn', 'ABN', 'text'], ['contact_started', 'Contact started', 'date'], ['next_contact', 'Next contact', 'date'],
  ['account_manager', 'Account manager', 'text'], ['web', 'Web', 'text'], ['shipping_address', 'Shipping address', 'text'],
  ['trade_credit_limit', 'Trade credit limit', 'number'], ['available_credit', 'Available credit', 'number'], ['tax_rate', 'Tax rate', 'number'],
  ['default_discount', 'Default discount', 'number'], ['unallocated_prepayments', 'Unallocated prepayments', 'number'], ['b2b_portal', "B2B customer's portal", 'text'],
  ['billing_first_name', 'First name', 'text'], ['billing_last_name', 'Last name', 'text'], ['billing_company', 'Address company name', 'text'],
  ['billing_line1', 'First line of address', 'text'], ['billing_line2', 'Second line of address', 'text'], ['billing_city', 'City', 'text'],
  ['billing_state', 'State', 'text'], ['billing_postal_code', 'Postal code', 'text'], ['billing_country', 'Country', 'text'], ['billing_phone', 'Address phone', 'text'],
  ['shipping_first_name', 'First name (Shipping)', 'text'], ['shipping_last_name', 'Last name (Shipping)', 'text'], ['shipping_company', 'Address company name (Shipping)', 'text'],
  ['shipping_line1', 'First line of address (Shipping)', 'text'], ['shipping_line2', 'Second line of address (Shipping)', 'text'], ['shipping_city', 'City (Shipping)', 'text'],
  ['shipping_state', 'State (Shipping)', 'text'], ['shipping_postal_code', 'Postal Code (Shipping)', 'text'], ['shipping_country', 'Country (Shipping)', 'text'], ['shipping_phone', 'Address phone (Shipping)', 'text'],
];
const CUSTOMER_FIELDS = ['number'].concat(PARTY_FIELDS, ['accounts_name', 'accounts_email', 'purchasing_name', 'purchasing_email', 'drive_url', 'drive_path'], CUSTOMER_EXTRA_FIELDS.map(row => row[0]));
const SUPPLIER_FIELDS = PARTY_FIELDS.concat(['sales_name', 'sales_email']);

function customerOptionLabel(customer) {
  const number = customer.number ? customer.number + ' ' : '';
  const name = customer.name || 'Unnamed';
  const company = customer.company && customer.company !== name ? ' (' + customer.company + ')' : '';
  return (number + name + company).trim();
}

function safeHttp(url) {
  const value = String(url || '').trim();
  return /^https?:\/\//i.test(value) ? value : '';
}

function isEmbed() {
  return new URLSearchParams(location.search).get('embed') === '1';
}

function recordAnchor(kind, id, label) {
  if (!id || !label) return esc(label || '');
  const section = RECORD_SECTION[kind];
  if (section && !sectionAllowed(section)) return esc(label);
  return `<a class="record-link" href="#${kind}/${id}">${esc(label)}</a>`;
}

function lineFieldLinks(lines, field) {
  return (lines || []).map(line => {
    const label = line[field] || '';
    if (!label) return '';
    return line.part_id ? recordAnchor('part', line.part_id, label) : esc(label);
  }).filter(Boolean).join(', ');
}

function materialFieldLinks(materials, field) {
  return (materials || []).map(item => {
    const label = item[field] || '';
    if (!label) return '';
    return item.stock_id ? recordAnchor('stock', item.stock_id, label) : esc(label);
  }).filter(Boolean).join(', ');
}

function invoiceDocketLinks(row) {
  const numbers = row.docket_numbers || [];
  if (!numbers.length) return 'Not delivered';
  return (row.docket_ids || []).map((id, index) => recordAnchor('docket', id, numbers[index] || 'Docket')).join(', ');
}

function canOpenCustomers() {
  return sectionAllowed('customers');
}

function supplierPageLink(id, label) {
  const text = label == null ? '' : String(label);
  if (!text) return '';
  if (!id || !sectionAllowed('suppliers')) return esc(text);
  return `<a class="record-link" href="#supplier/${id}">${esc(text)}</a>`;
}

function customerPageLink(id, label) {
  const text = label == null ? '' : String(label);
  if (!text) return '';
  if (!id || !canOpenCustomers()) return esc(text);
  return `<a class="record-link customer-link" href="#customer/${id}">${esc(text)}</a>`;
}

function customerOpenHtml(id, customer) {
  const number = customer && customer.number ? customer.number : '';
  const name = customer && customer.name ? customer.name : '';
  if (!id || (!number && !name)) return '';
  return customerPageLink(id, number) + (number && name ? ' ' : '') + customerPageLink(id, name);
}

function refreshCustomerOpen(slotId, id, customer) {
  const slot = document.getElementById(slotId);
  if (slot) slot.innerHTML = customerOpenHtml(id, customer);
}

function partLinkHtml(draft) {
  const number = draft.number || 'This part';
  const link = draft.part_id ? recordAnchor('part', draft.part_id, number) : esc(number);
  const desc = draft.name ? `<span class="part-desc">${esc(draft.name)}</span>` : '';
  return desc ? link + ' ' + desc : link;
}

function partCustomerBanner(draft) {
  const customer = namedCustomer(draft && draft.customer_id, draft);
  if (!draft || !draft.customer_id || (!customer.number && !customer.name)) return '<strong>Customer</strong> <span class="hint">No customer yet</span>';
  return '<strong>Customer</strong> ' + customerOpenHtml(draft.customer_id, customer);
}

function driveFolderHtml(url, path) {
  const href = safeHttp(url);
  const link = href ? `<a class="drive-link" href="${esc(href)}" target="_blank" rel="noopener">Open folder</a>` : '';
  const text = String(path || '').trim();
  const copy = text ? `<span class="drive-path">${esc(text)}</span> <button type="button" class="btn-small btn-secondary" data-action="copy-path" data-path="${esc(text)}">Copy</button>` : '';
  return [link, copy].filter(Boolean).join(' ');
}

function poFileRows(files, editable, prefix) {
  const list = files || [];
  if (!list.length) return '<p class="hint">No customer PO attached. The file stays in Google Drive.</p>';
  return list.map(file => {
    const link = `<a class="drive-link" href="${esc(file.drive_url)}" target="_blank" rel="noopener">${esc(file.name || file.drive_url)}</a>`;
    const path = file.drive_path
      ? ` <span class="drive-path">${esc(file.drive_path)}</span> <button type="button" class="btn-small btn-secondary" data-action="copy-path" data-path="${esc(file.drive_path)}">Copy</button>`
      : '';
    const actions = editable
      ? ` <button type="button" class="btn-small btn-secondary" data-action="edit-po-file" data-prefix="${prefix}" data-id="${file.id}">Edit</button> <button type="button" class="btn-small btn-danger" data-action="remove-po-file" data-prefix="${prefix}" data-id="${file.id}">Remove</button>`
      : '';
    return `<div class="drive-row">${link}${path}${actions}</div>`;
  }).join('');
}

function poAttachSection(prefix, files) {
  if (hideMoney()) return '';
  if (!canEdit('orders')) {
    return `<div class="po-files"><strong>Customer PO</strong><div>${poFileRows(files, false, prefix)}</div></div>`;
  }
  return `<div class="po-files">
    <div class="row-actions"><strong>Customer PO</strong>
      <button type="button" class="btn-small btn-secondary" data-action="show-po-file" data-prefix="${prefix}">Attach PO</button>
    </div>
    <div id="${prefix}-list">${poFileRows(files, true, prefix)}</div>
    <div id="${prefix}-form" class="hidden form-box">
      <label class="field"><span>Drive link</span><input id="${prefix}-url" placeholder="https://drive.google.com/file/d/..."><span class="field-error" id="${prefix}-url-error"></span></label>
      <label class="field"><span>Name</span><input id="${prefix}-name" placeholder="Optional label"></label>
      <label class="field"><span>Drive path</span><input id="${prefix}-path" placeholder="G:\\My Drive\\..."></label>
      <p class="hint">The link opens in Google Drive. The G:\\ path is text you can copy. Faber-X does not store the file.</p>
      <p id="${prefix}-error" class="error" role="alert"></p>
      <div class="row-actions">
        <button type="button" class="btn-small" data-action="save-po-file" data-prefix="${prefix}">Save link</button>
        <button type="button" class="btn-small btn-secondary" data-action="cancel-po-file" data-prefix="${prefix}">Cancel</button>
      </div>
    </div>
  </div>`;
}

function poBucket(prefix) {
  if (prefix === 'cpo') {
    if (!state.convertPoFiles) state.convertPoFiles = [];
    return state.convertPoFiles;
  }
  if (!state.order) return [];
  if (!state.order.po_files) state.order.po_files = [];
  return state.order.po_files;
}

function paintPoList(prefix) {
  const host = document.getElementById(prefix + '-list');
  if (host) host.innerHTML = poFileRows(poBucket(prefix), true, prefix);
}

function readPoForm(prefix) {
  const form = document.getElementById(prefix + '-form');
  const url = document.getElementById(prefix + '-url');
  if (!form || !url || form.classList.contains('hidden')) return null;
  const drive_url = url.value.trim();
  if (!drive_url) return null;
  return {
    id: state.poEdit && state.poEdit.prefix === prefix ? state.poEdit.id : undefined,
    name: document.getElementById(prefix + '-name').value.trim(),
    drive_url,
    drive_path: document.getElementById(prefix + '-path').value.trim(),
  };
}

function poFilesForSubmit(prefix) {
  const files = poBucket(prefix).map(file => Object.assign({}, file));
  const pending = readPoForm(prefix);
  if (!pending) return files;
  const message = googleDriveDocError(pending.drive_url);
  if (message) {
    const fieldError = document.getElementById(prefix + '-url-error');
    const error = document.getElementById(prefix + '-error');
    if (fieldError) fieldError.textContent = message;
    if (error) error.textContent = message;
    throw new Error(message);
  }
  if (pending.id) {
    const index = files.findIndex(file => String(file.id) === String(pending.id));
    if (index >= 0) files[index] = Object.assign({}, files[index], pending);
    else files.push(pending);
  } else files.push(pending);
  return files;
}

async function commitPoFile(prefix) {
  const urlEl = document.getElementById(prefix + '-url');
  const drive_url = urlEl ? urlEl.value.trim() : '';
  const message = googleDriveDocError(drive_url);
  const fieldError = document.getElementById(prefix + '-url-error');
  const error = document.getElementById(prefix + '-error');
  if (fieldError) fieldError.textContent = message;
  if (message) {
    if (error) error.textContent = message;
    if (urlEl) urlEl.classList.add('invalid');
    return;
  }
  if (urlEl) urlEl.classList.remove('invalid');
  if (error) error.textContent = '';
  const body = {
    name: document.getElementById(prefix + '-name').value.trim(),
    drive_url,
    drive_path: document.getElementById(prefix + '-path').value.trim(),
  };
  const editingId = state.poEdit && state.poEdit.prefix === prefix ? state.poEdit.id : null;
  if (prefix === 'po' && state.order && state.order.id) {
    const path = editingId
      ? '/orders/' + state.order.id + '/po-files/' + editingId
      : '/orders/' + state.order.id + '/po-files';
    const saved = await api(path, { method: editingId ? 'PUT' : 'POST', body: JSON.stringify(body) });
    state.order.po_files = saved.po_files;
  } else {
    const files = poBucket(prefix);
    if (editingId) {
      const index = files.findIndex(file => String(file.id) === String(editingId));
      if (index >= 0) Object.assign(files[index], body);
    } else {
      const nextId = files.reduce((max, file) => Math.max(max, Number(file.id) || 0), 0) + 1;
      files.push({ id: nextId, created_at: new Date().toISOString(), name: body.name, drive_url: body.drive_url, drive_path: body.drive_path });
    }
  }
  state.poEdit = null;
  paintPoList(prefix);
  const form = document.getElementById(prefix + '-form');
  if (form) form.classList.add('hidden');
  status('Customer PO link saved');
}

async function removePoLink(prefix, id) {
  if (prefix === 'po' && state.order && state.order.id) {
    const saved = await api('/orders/' + state.order.id + '/po-files/' + id, { method: 'DELETE' });
    state.order.po_files = saved.po_files;
  } else {
    const files = poBucket(prefix);
    const index = files.findIndex(file => String(file.id) === String(id));
    if (index >= 0) files.splice(index, 1);
  }
  if (state.poEdit && state.poEdit.prefix === prefix && String(state.poEdit.id) === String(id)) state.poEdit = null;
  paintPoList(prefix);
}

function showPoForm(prefix, file) {
  const form = document.getElementById(prefix + '-form');
  if (!form) return;
  form.classList.remove('hidden');
  document.getElementById(prefix + '-url').value = file ? file.drive_url : '';
  document.getElementById(prefix + '-name').value = file ? (file.name || '') : '';
  document.getElementById(prefix + '-path').value = file ? (file.drive_path || '') : '';
  const fieldError = document.getElementById(prefix + '-url-error');
  const error = document.getElementById(prefix + '-error');
  if (fieldError) fieldError.textContent = '';
  if (error) error.textContent = '';
  document.getElementById(prefix + '-url').classList.remove('invalid');
  state.poEdit = file ? { prefix, id: file.id } : null;
  document.getElementById(prefix + '-url').focus();
}

function refreshDrivePreview(prefix) {
  const slot = document.getElementById(prefix + '-drive-preview');
  if (!slot) return;
  const url = document.getElementById(prefix + '-drive_url');
  const path = document.getElementById(prefix + '-drive_path');
  slot.innerHTML = driveFolderHtml(url && url.value, path && path.value);
}

function refreshQuoteCustomerDrive() {
  const slot = document.getElementById('q-customer-drive');
  if (!slot || !state.quote) return;
  const customer = state.customers.find(row => row.id === Number(state.quote.customer_id));
  slot.innerHTML = customer ? driveFolderHtml(customer.drive_url, customer.drive_path) : '';
}

function readPartyFields(prefix, keys) {
  const data = {};
  keys.forEach(key => {
    const input = document.getElementById(prefix + '-' + key);
    data[key] = input ? input.value : '';
  });
  return normalizeCustomer(data);
}

function readCustomerFields(prefix) {
  return readPartyFields(prefix, CUSTOMER_FIELDS);
}

function applyCustomerErrors(prefix, fields, formMessage) {
  CUSTOMER_FIELDS.concat(['number', 'default_lead_time_days']).forEach(key => {
    const message = fields[key] || '';
    const err = document.getElementById(prefix + '-' + key + '-error');
    if (err) err.textContent = message;
    const input = document.getElementById(prefix + '-' + key);
    if (input) input.classList.toggle('invalid', !!message);
  });
  const formErr = document.getElementById(prefix + '-form-error');
  if (formErr) formErr.textContent = formMessage || '';
}

function clearCustomerForm(prefix) {
  CUSTOMER_FIELDS.forEach(key => {
    const input = document.getElementById(prefix + '-' + key);
    if (input) input.value = '';
  });
  applyCustomerErrors(prefix, {}, '');
}

async function submitNewCustomer(prefix) {
  const data = readCustomerFields(prefix);
  const fields = customerFieldErrors(data);
  const numberError = customerNumberError(data.number);
  if (numberError) fields.number = numberError;
  if (Object.keys(fields).length) {
    applyCustomerErrors(prefix, fields, 'Please fix the highlighted fields.');
    return null;
  }
  applyCustomerErrors(prefix, {}, '');
  try {
    return await api('/customers', { method: 'POST', body: JSON.stringify(data) });
  } catch (err) {
    const fieldErrors = err.fields || {};
    const summary = Object.keys(fieldErrors).length ? 'Please fix the highlighted fields.' : (err.message || 'Could not save customer');
    applyCustomerErrors(prefix, fieldErrors, summary);
    return null;
  }
}

function renderCustomerExtraFields(prefix) {
  const host = document.getElementById(prefix + '-extra-fields');
  if (!host) return;
  host.innerHTML = CUSTOMER_EXTRA_FIELDS.map(([key, label, type]) => `<label class="field"><span class="field-label">${label}</span><input id="${prefix}-${key}" type="${type}" step="${type === 'number' ? 'any' : ''}" placeholder="${label}"><span class="field-error" id="${prefix}-${key}-error"></span></label>`).join('');
}

function fillPartyForm(prefix, row) {
  const keys = prefix === 'sup' || prefix === 'ns' ? SUPPLIER_FIELDS : CUSTOMER_FIELDS;
  keys.forEach(key => {
    const input = document.getElementById(prefix + '-' + key);
    if (input) input.value = row && row[key] != null && row[key] !== '' ? row[key] : '';
  });
  applyCustomerErrors(prefix, {}, '');
  refreshDrivePreview(prefix);
  const audit = document.getElementById(prefix + '-audit');
  if (audit) {
    audit.textContent = row && (row.created_by_name || row.updated_by_name)
      ? 'Created by ' + (row.created_by_name || '—') + '. Last edited by ' + (row.updated_by_name || '—') + '.'
      : '';
  }
}

async function fillNextCustomerNumber(inputId) {
  const input = document.getElementById(inputId);
  if (!input) return;
  try {
    const next = await api('/customers/next-number');
    if (!input.value) input.value = next.number || '';
  } catch (err) { /* the number can still be typed */ }
}

async function showAddCustomer() {
  markClean();
  setRecordMode('customers', true);
  state.editingCustomerId = null;
  const form = document.getElementById('add-customer-form');
  form.classList.remove('hidden');
  document.getElementById('c-form-title').textContent = 'New customer';
  renderCustomerExtraFields('c');
  fillPartyForm('c', null);
  syncPartyDeleteButton('c-delete', false);
  await fillNextCustomerNumber('c-number');
  document.getElementById('c-number').focus();
}

function syncPartyDeleteButton(id, show) {
  const button = document.getElementById(id);
  if (button) button.classList.toggle('hidden', !show || !canDeleteRecords());
}

function cancelCustomerForm() {
  const leavingRecord = !isEmbed() && /^#customer\//.test(location.hash || '');
  if (leavingRecord && !confirmLeave()) return;
  state.editingCustomerId = null;
  document.getElementById('add-customer-form').classList.add('hidden');
  syncPartyDeleteButton('c-delete', false);
  setRecordMode('customers', false);
  markClean();
  if (leavingRecord) goBack();
}

async function deleteCurrentCustomer() {
  const row = (state.customers || []).find(item => item.id === Number(state.editingCustomerId));
  if (!row || !canDeleteRecords()) return;
  if (!confirmDeleteRecord('customer', row.number, row.name)) return;
  await deleteRecord('/customers/' + row.id, async () => {
    markClean();
    cancelCustomerForm();
    await reloadRefs();
    await loadCustomers();
    status('Deleted customer ' + (row.number || '') + (row.name ? ' (' + row.name + ')' : ''));
  });
}

function editCustomer(id) {
  const row = state.customers.find(item => item.id === Number(id));
  if (!row) return false;
  setRecordMode('customers', true);
  state.editingCustomerId = row.id;
  document.getElementById('add-customer-form').classList.remove('hidden');
  document.getElementById('c-form-title').textContent = 'Edit customer';
  renderCustomerExtraFields('c');
  fillPartyForm('c', row);
  const orders = document.getElementById('c-orders');
  if (orders) orders.innerHTML = '<span class="hint">Loading orders…</span>';
  api('/orders').then(rows => {
    state.orders = rows;
    const slot = document.getElementById('c-orders');
    if (!slot || String(state.editingCustomerId) !== String(row.id)) return;
    const links = rows.filter(item => Number(item.customer_id) === Number(row.id));
    slot.innerHTML = links.length ? links.map(item => recordAnchor('order', item.id, item.order_number)).join(', ') : '<span class="hint">No orders yet</span>';
  }).catch(() => {
    const slot = document.getElementById('c-orders');
    if (slot) slot.innerHTML = '';
  });
  syncPartyDeleteButton('c-delete', true);
  document.getElementById('c-name').focus();
  return true;
}

async function addCustomer() {
  const button = document.getElementById('c-save');
  if (button) button.disabled = true;
  try {
    const data = readCustomerFields('c');
    const fields = customerFieldErrors(data);
    const current = state.editingCustomerId ? state.customers.find(row => row.id === state.editingCustomerId) : null;
    const numberError = customerNumberError(data.number, current && current.number);
    if (numberError) fields.number = numberError;
    if (Object.keys(fields).length) {
      applyCustomerErrors('c', fields, 'Please fix the highlighted fields.');
      return;
    }
    if (state.editingCustomerId) {
      const current = state.customers.find(row => row.id === state.editingCustomerId);
      data.row_version = current && current.row_version;
      await api('/customers/' + state.editingCustomerId, { method: 'PUT', body: JSON.stringify(data) });
    } else {
      const created = await submitNewCustomer('c');
      if (!created) return;
    }
    markClean();
    cancelCustomerForm();
    await reloadRefs();
    await loadCustomers();
    status('Customer saved');
  } catch (err) {
    applyCustomerErrors('c', err.fields || {}, err.message || 'Could not save customer');
  } finally {
    if (button) button.disabled = false;
  }
}

function emptyBom() {
  return { stock_id: '', product_group_id: '', notes: '', uom: '', quantity: 1, fixed_quantity: '' };
}

function emptyRouting() {
  return {
    workstation_group_id: '', description: '', setup_min: 0, cycle_min: 0,
    fixed_cost: 0, variable_cost: 0, fixed_override: false, variable_override: false,
    capacity: 1, time_payment: false, piece_payment: '', department: '',
    laser_open: false, _cut: '', _pierces: '', _feed: '', _pierce: '',
  };
}

function emptyLine() {
  return {
    part_id: null,
    number: '',
    name: '',
    uom: 'pcs',
    weight: '',
    weight_unit: 'kg',
    procured: false,
    not_for_sale: false,
    quality_control: false,
    serial_numbers: false,
    show_parts: false,
    standalone_mo: false,
    revision: '',
    file_location: '',
    drive_url: '',
    customer_id: '',
    selling_prices: [{ min_qty: 0, price: '' }],
    files: [],
    bomLines: [emptyBom()],
    routingLines: [emptyRouting()],
    other_fixed_cost: '',
    other_variable_cost: '',
    bomNumber: '',
    routingNumber: '',
    bomVersions: [],
    routingVersions: [],
    quantity: 1,
    pricing_mode: 'markup',
    markup_pct: 0,
    margin_pct: 0,
    unit_price: 0,
    expanded: true,
    creating: true,
  };
}

function draftFromPart(part) {
  const bom = part.bom || { lines: [], versions: [], number: '' };
  const routing = part.routing || { lines: [], versions: [], number: '', other_fixed_cost: null, other_variable_cost: null };
  return {
    part_id: part.id,
    number: part.number || '',
    name: part.name || '',
    notes: part.notes || '',
    uom: part.uom || 'pcs',
    weight: part.weight == null ? '' : part.weight,
    weight_unit: 'kg',
    procured: !!part.procured,
    not_for_sale: !!part.not_for_sale,
    quality_control: !!part.quality_control,
    serial_numbers: !!part.serial_numbers,
    show_parts: !!part.show_parts,
    standalone_mo: !!part.standalone_mo,
    revision: part.revision || '',
    file_location: part.file_location || '',
    drive_url: part.drive_url || '',
    customer_id: part.customer_id || '',
    customer_number: part.customer_number || '',
    customer_name: part.customer_name || '',
    created_by_name: part.created_by_name || '',
    updated_by_name: part.updated_by_name || '',
    selling_prices: (part.selling_prices && part.selling_prices.length)
      ? part.selling_prices.map(row => ({ min_qty: row.min_qty == null ? '' : row.min_qty, price: row.price == null ? '' : row.price }))
      : [{ min_qty: 0, price: '' }],
    files: part.files || [],
    bomLines: (bom.lines || []).map(line => Object.assign({}, line, { fixed_quantity: line.fixed_quantity == null ? '' : line.fixed_quantity })),
    routingLines: (routing.lines || []).map(line => Object.assign({}, line, {
      piece_payment: line.piece_payment == null ? '' : line.piece_payment,
      laser_open: false, _cut: '', _pierces: '', _feed: '', _pierce: '',
    })),
    other_fixed_cost: routing.other_fixed_cost == null ? '' : routing.other_fixed_cost,
    other_variable_cost: routing.other_variable_cost == null ? '' : routing.other_variable_cost,
    bomNumber: bom.number || '',
    routingNumber: routing.number || '',
    bomVersions: bom.versions || [],
    routingVersions: routing.versions || [],
    quantity: 1,
    pricing_mode: 'markup',
    markup_pct: 0,
    margin_pct: 0,
    unit_price: part.net_cost || 0,
    expanded: true,
    creating: false,
  };
}

function lineCost(draft) {
  const qty = Number(draft.quantity);
  return Costing.quoteLineCost({
    bomLines: draft.bomLines || [],
    routingLines: draft.routingLines || [],
    stockById: byId(state.stock),
    groupsById: byId(state.groups),
    qty: Number.isFinite(qty) && qty > 0 ? qty : 0,
    otherFixed: draft.other_fixed_cost === '' ? 0 : draft.other_fixed_cost,
    otherVariable: draft.other_variable_cost === '' ? 0 : draft.other_variable_cost,
    pricing: {
      pricing_mode: draft.pricing_mode || 'markup',
      markup_pct: draft.markup_pct,
      margin_pct: draft.margin_pct,
      unit_price: draft.unit_price,
    },
  });
}

function partPayload(draft, options) {
  const body = {
    number: String(draft.number || '').trim(),
    name: String(draft.name || '').trim(),
    notes: draft.notes || '',
    uom: draft.uom || '',
    weight: draft.weight === '' || draft.weight == null ? null : Number(draft.weight),
    weight_unit: 'kg',
    procured: !!draft.procured,
    not_for_sale: !!draft.not_for_sale,
    quality_control: !!draft.quality_control,
    serial_numbers: !!draft.serial_numbers,
    show_parts: !!draft.show_parts,
    standalone_mo: !!draft.standalone_mo,
    revision: draft.revision || '',
    file_location: draft.file_location || '',
    drive_url: draft.drive_url || '',
    selling_prices: (draft.selling_prices || []).map(row => ({
      min_qty: row.min_qty === '' || row.min_qty == null ? null : Number(row.min_qty),
      price: row.price === '' || row.price == null ? null : Number(row.price),
    })),
    bom: {
      lines: (draft.bomLines || []).filter(row => row.stock_id).map(row => ({
        id: row.id,
        product_group_id: row.product_group_id || null,
        stock_id: Number(row.stock_id),
        notes: row.notes || '',
        uom: row.uom || '',
        quantity: row.quantity === '' || row.quantity == null ? 0 : Number(row.quantity),
        fixed_quantity: row.fixed_quantity === '' || row.fixed_quantity == null ? null : Number(row.fixed_quantity),
      })),
    },
    routing: {
      other_fixed_cost: draft.other_fixed_cost === '' || draft.other_fixed_cost == null ? null : Number(draft.other_fixed_cost),
      other_variable_cost: draft.other_variable_cost === '' || draft.other_variable_cost == null ? null : Number(draft.other_variable_cost),
      lines: (draft.routingLines || []).filter(row => row.workstation_group_id || String(row.description || '').trim() || Number(row.setup_min) || Number(row.cycle_min) || Number(row.fixed_cost) || Number(row.variable_cost) || Number(row.piece_payment)).map(row => ({
        id: row.id,
        workstation_group_id: row.workstation_group_id ? Number(row.workstation_group_id) : null,
        description: row.description || '',
        setup_min: Number(row.setup_min) || 0,
        cycle_min: Number(row.cycle_min) || 0,
        fixed_cost: Number(row.fixed_cost) || 0,
        variable_cost: Number(row.variable_cost) || 0,
        fixed_override: !!row.fixed_override,
        variable_override: !!row.variable_override,
        capacity: row.capacity === '' || row.capacity == null ? 1 : (Number(row.capacity) || 1),
        time_payment: !!row.time_payment,
        piece_payment: row.piece_payment === '' || row.piece_payment == null ? null : Number(row.piece_payment),
        department: row.department || '',
        thickness_mm: row.thickness_mm === '' || row.thickness_mm == null ? null : Number(row.thickness_mm),
      })),
    },
  };
  if (!options || options.includeCustomer !== false) body.customer_id = draft.customer_id ? Number(draft.customer_id) : null;
  return body;
}

function draftFor(prefix) {
  if (prefix === 'part') return state.partDraft;
  if (prefix && prefix.indexOf('ql-') === 0 && state.quote) return state.quote.lines[Number(prefix.slice(3))];
  return null;
}

function inputHtml(prefix, bind, value, extra) {
  const opts = extra || {};
  const kind = opts.kind || 'text';
  const type = opts.type || (kind === 'number' || kind === 'money' ? 'number' : 'text');
  const step = type === 'number' ? ' step="any"' : '';
  return `<input id="${esc(opts.id || (prefix + '-' + bind))}" data-prefix="${esc(prefix)}" data-bind="${esc(bind)}" data-kind="${esc(kind)}" type="${type}"${step} value="${esc(value)}"${opts.placeholder ? ` placeholder="${esc(opts.placeholder)}"` : ''}>`;
}

function checkHtml(prefix, bind, label, checked) {
  return `<label class="check"><input type="checkbox" data-prefix="${esc(prefix)}" data-bind="${esc(bind)}" ${checked ? 'checked' : ''}> ${esc(label)}</label>`;
}

function versionsHtml(versions) {
  if (!versions || !versions.length) return '<p class="hint">No versions yet. A version is stored each time the lines change.</p>';
  return `<table class="dense"><thead><tr><th>Version</th><th>Created</th><th>User</th><th>Notes</th></tr></thead><tbody>${
    versions.slice().reverse().map(row => `<tr><td>${esc(row.version_no)}</td><td>${esc(formatWhen(row.created_at))}</td><td>${esc(row.user || '')}</td><td>${esc(row.notes || 'Current version')}</td></tr>`).join('')
  }</tbody></table>`;
}

function filesHtml(files, prefix) {
  if (!files || !files.length) return '<p class="hint">No Google Drive links yet. Drawings stay in Drive.</p>';
  return files.map(file => {
    const label = file.drive_url
      ? `<a class="drive-link" href="${esc(file.drive_url)}" target="_blank" rel="noopener">${esc(file.name || file.drive_url)}</a>`
      : `${esc(file.name)} <span class="hint">no Drive link yet</span>`;
    const remove = prefix && file.id ? ` <button type="button" class="btn-small btn-secondary" data-action="remove-drive-file" data-prefix="${esc(prefix)}" data-file-id="${file.id}">Remove</button>` : '';
    return `<div>${label}${remove}</div>`;
  }).join('');
}

function partFieldsHtml(draft, prefix) {
  const uoms = ['', 'pcs', 'sht', 'kg', 'g', 'mm', 'm2', 'hr'];
  return `<div class="grid-2">
    ${fieldWrap('Unit of measurement', `<select data-prefix="${prefix}" data-bind="uom">${uoms.map(uom => `<option value="${uom}" ${draft.uom === uom ? 'selected' : ''}>${uom || '—'}</option>`).join('')}</select>`)}
    ${fieldWrap('Weight (kg)', inputHtml(prefix, 'weight', draft.weight, { kind: 'number', placeholder: 'kg' }))}
    ${fieldWrap('Revision', inputHtml(prefix, 'revision', draft.revision, { placeholder: 'B0' }))}
    ${fieldWrap('Drive folder', inputHtml(prefix, 'drive_url', draft.drive_url, { placeholder: 'https://drive.google.com/drive/folders/...' }), 'span-2')}
    ${fieldWrap('File location', inputHtml(prefix, 'file_location', draft.file_location, { placeholder: 'G:\\My Drive\\MANUFACTURING\\DRAWINGS\\...' }), 'span-2')}
  </div>
  <div class="drive-row" id="${prefix}-drive">${driveFolderHtml(draft.drive_url, draft.file_location)}</div>
  <p class="hint">The folder link opens in Google Drive. The file location is the G:\\ path, shown as text because a browser cannot open it.</p>
  <div class="checks">
    ${checkHtml(prefix, 'procured', 'This is a procured item', draft.procured)}
    ${checkHtml(prefix, 'not_for_sale', 'Not for sale', draft.not_for_sale)}
    ${checkHtml(prefix, 'quality_control', 'Quality control', draft.quality_control)}
    ${checkHtml(prefix, 'serial_numbers', 'Serial numbers', draft.serial_numbers)}
    ${checkHtml(prefix, 'show_parts', 'Show parts', draft.show_parts)}
    ${checkHtml(prefix, 'standalone_mo', 'Standalone MO', draft.standalone_mo)}
  </div>
  <div class="money"><h2>Selling prices</h2>
  <p class="hint">Optional price tiers (minimum quantity to unit price, AUD). Use tier on a quote line to sell at that price instead of cost plus markup.</p>
  <div id="${prefix}-tiers">${tiersHtml(draft, prefix)}</div>
  <button type="button" class="btn-small btn-secondary" data-action="add-tier" data-prefix="${prefix}">+ Price tier</button>
  </div>
  <h2>Files</h2>
  <div id="${prefix}-files">${filesHtml(draft.files || [], prefix)}</div>
  ${draft.part_id ? `<div class="price-row">
      <label>File name<input id="${prefix}-file-name" placeholder="Drawing.pdf"></label>
      <label>Google Drive URL<input id="${prefix}-file-url" placeholder="https://drive.google.com/file/d/..."></label>
      <button type="button" class="btn-small" data-action="add-drive-file" data-prefix="${prefix}">Add Drive link</button>
    </div>
    <p class="hint">The link opens in Google Drive. The file location above is the G:\\My Drive\\... path your shop already uses. Nothing is uploaded to this server.</p>` : '<p class="hint">Save the part, then paste a Google Drive link. You can fill in the G:\\ file location now.</p>'}`;}

function fieldWrap(label, inner, className) {
  return `<label class="field${className ? ' ' + className : ''}"><span>${label}</span>${inner}</label>`;
}

function tiersHtml(draft, prefix) {
  return (draft.selling_prices || []).map((row, index) => `<div class="tier">
    <input data-prefix="${prefix}" data-list="selling_prices" data-row="${index}" data-bind="min_qty" data-kind="number" type="number" step="any" value="${esc(row.min_qty)}" placeholder="Min qty">
    <input data-prefix="${prefix}" data-list="selling_prices" data-row="${index}" data-bind="price" data-kind="number" type="number" step="any" value="${esc(row.price)}" placeholder="Price AUD">
    <button type="button" class="btn-small btn-secondary" data-action="remove-tier" data-prefix="${prefix}" data-row="${index}">Remove</button>
  </div>`).join('');
}

function bomTableHtml(draft, prefix) {
  const parentQty = Number(draft.quantity) > 0 ? Number(draft.quantity) : 1;
  const rows = (draft.bomLines || []).map((line, index) => {
    const item = stockOf(line.stock_id);
    const priced = Costing.materialUnitCost(item);
    const extended = ((Number(line.quantity) || 0) * parentQty + (Number(line.fixed_quantity) || 0)) * priced.unitCost;
    const sourceNote = priced.source === 'supplier' ? ' <span class="hint">lowest supplier price</span>' : '';
    return `<tr>
      <td><div class="typeahead-host" id="${prefix}-bom-${index}-group" data-search="product-group" data-prefix="${prefix}" data-row="${index}" data-field="product_group_id" data-value="${esc(line.product_group_id || '')}"></div></td>
      <td><div class="typeahead-host" id="${prefix}-bom-${index}-stock" data-search="stock" data-prefix="${prefix}" data-row="${index}" data-field="stock_id" data-value="${esc(line.stock_id || '')}"></div>
        <div id="${prefix}-bom-${index}-link">${item ? recordAnchor('stock', item.id, item.sku || item.name) + (item.sku && item.name ? ' <span class="part-desc">' + esc(item.name) + '</span>' : '') + (sourceNote ? '<span class="money">' + sourceNote + '</span>' : '') : ''}</div></td>
      <td><input class="desc" data-prefix="${prefix}" data-list="bomLines" data-row="${index}" data-bind="notes" value="${esc(line.notes || '')}" placeholder="Notes"></td>
      <td><input data-prefix="${prefix}" data-list="bomLines" data-row="${index}" data-bind="uom" value="${esc(line.uom || '')}" placeholder="UoM"></td>
      <td><input id="${prefix}-bom-${index}-qty" data-prefix="${prefix}" data-list="bomLines" data-row="${index}" data-bind="quantity" data-kind="number" type="number" step="any" value="${esc(line.quantity)}"></td>
      <td><input data-prefix="${prefix}" data-list="bomLines" data-row="${index}" data-bind="fixed_quantity" data-kind="number" type="number" step="any" value="${esc(line.fixed_quantity)}"></td>
      <td class="right money" id="${prefix}-bom-${index}-ext">${aud(extended)}</td>
      <td><button type="button" class="btn-small btn-danger" data-action="remove-bom" data-prefix="${prefix}" data-row="${index}">×</button></td>
    </tr>`;
  }).join('');
  return `<div class="table-scroll"><table class="dense"><thead><tr><th>Product group</th><th>Part</th><th>Notes</th><th>UoM</th><th>Quantity</th><th>Fixed qty</th><th class="money">Cost</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="8">No components yet.</td></tr>'}</tbody></table></div>
    <button type="button" class="btn-small" data-action="add-bom" data-prefix="${prefix}">+ Component</button>`;
}

function routingTableHtml(draft, prefix) {
  const cost = lineCost(Object.assign({}, draft, { quantity: Number(draft.quantity) > 0 ? Number(draft.quantity) : 1 }));
  const rows = (draft.routingLines || []).map((line, index) => {
    const group = groupOf(line.workstation_group_id);
    const op = cost.operations[index] || Costing.operationCost(line, group);
    const overridden = line.fixed_override || line.variable_override;
    const laser = group && group.laser ? laserPanel(line, prefix, index) : '';
    return `<tr>
      <td><div class="typeahead-host" id="${prefix}-rt-${index}-group" data-search="workstation" data-prefix="${prefix}" data-row="${index}" data-field="workstation_group_id" data-value="${esc(line.workstation_group_id || '')}"></div>
        ${group ? `<div class="tag ${group.type === 'subcontract' ? 'subcontract' : 'in-house'}">${esc(group.type)}</div>` : ''}</td>
      <td><input class="desc" data-prefix="${prefix}" data-list="routingLines" data-row="${index}" data-bind="description" value="${esc(line.description || '')}" placeholder="Operation"></td>
      <td><input id="${prefix}-rt-${index}-setup" data-prefix="${prefix}" data-list="routingLines" data-row="${index}" data-bind="setup_min" data-kind="number" type="number" step="any" value="${esc(line.setup_min)}"></td>
      <td><input id="${prefix}-rt-${index}-cycle" data-prefix="${prefix}" data-list="routingLines" data-row="${index}" data-bind="cycle_min" data-kind="number" type="number" step="any" value="${esc(line.cycle_min)}"></td>
      <td class="money"><input id="${prefix}-rt-${index}-fixed" data-prefix="${prefix}" data-list="routingLines" data-row="${index}" data-bind="fixed_cost" data-kind="money" type="number" step="0.01" value="${op.fixed.toFixed(2)}"></td>
      <td class="money"><input id="${prefix}-rt-${index}-variable" data-prefix="${prefix}" data-list="routingLines" data-row="${index}" data-bind="variable_cost" data-kind="money" type="number" step="0.01" value="${op.variable.toFixed(2)}"></td>
      <td><span class="hint money" id="${prefix}-rt-${index}-hint">${overridden ? 'Override' : (op.hourlyRate ? ('Rate ' + aud(op.hourlyRate) + '/h') : 'Enter a cost')}</span>
        <button type="button" class="btn-small btn-secondary" data-action="use-rate" data-prefix="${prefix}" data-row="${index}">Use rate</button>
        ${group && group.laser ? `<button type="button" class="btn-small" data-action="toggle-laser" data-prefix="${prefix}" data-row="${index}">AP Laser</button>` : ''}</td>
      <td><input data-prefix="${prefix}" data-list="routingLines" data-row="${index}" data-bind="department" value="${esc(line.department || '')}" placeholder="Department / worker"></td>
      <td><button type="button" class="btn-small btn-danger" data-action="remove-routing" data-prefix="${prefix}" data-row="${index}">×</button></td>
    </tr>${laser ? `<tr><td colspan="9">${laser}</td></tr>` : ''}`;
  }).join('');
  return `<div class="table-scroll"><table class="dense"><thead><tr><th>Workstation group</th><th>Operation</th><th>Setup min</th><th>Cycle min</th><th class="money">Fixed cost</th><th class="money">Variable cost</th><th></th><th>Department / worker</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="9">No operations yet.</td></tr>'}</tbody></table></div>
    <div class="grid-2 money">
      ${fieldWrap('Other fixed cost', inputHtml(prefix, 'other_fixed_cost', draft.other_fixed_cost, { kind: 'number', placeholder: 'AUD' }))}
      ${fieldWrap('Other variable cost', inputHtml(prefix, 'other_variable_cost', draft.other_variable_cost, { kind: 'number', placeholder: 'AUD per unit' }))}
    </div>
    <button type="button" class="btn-small" data-action="add-routing" data-prefix="${prefix}">+ Operation</button>
    <p class="hint money">Fixed cost = setup minutes ÷ 60 × hourly rate. Variable cost = cycle minutes ÷ 60 × hourly rate, per unit. Type over a cost to override it. Subcontract lines usually have no time and a direct variable cost. Routing cost at quantity Q = fixed + variable × Q.</p>`;
}

function laserPanel(line, prefix, index) {
  if (!line.laser_open) return '';
  const feed = line._feed === '' || line._feed == null ? (rateValue('Laser Feed') || 3000) : line._feed;
  const pierce = line._pierce === '' || line._pierce == null ? (rateValue('Pierce Time') || 1) : line._pierce;
  return `<div class="laser-box money">
    <strong>AP Laser estimate</strong>
    <p class="hint">Cut length, feed and thickness are millimetres. A DXF is read as millimetres and is not stored. Minutes = (cut length ÷ feed) ÷ utilisation + pierces × pierce seconds ÷ 60. Variable cost = minutes × laser rate. Fixed cost = setup fee. Thickness is recorded with the operation and does not change that formula. Apply writes the costs onto this operation; you can still edit them.</p>
    <div class="price-row">
      <label>Cut length (mm)<input id="${prefix}-rt-${index}-cut" data-prefix="${prefix}" data-list="routingLines" data-row="${index}" data-bind="_cut" data-kind="number" type="number" step="any" value="${esc(line._cut)}"></label>
      <label>Thickness (mm)<input data-prefix="${prefix}" data-list="routingLines" data-row="${index}" data-bind="thickness_mm" data-kind="number" type="number" step="any" value="${esc(line.thickness_mm == null ? '' : line.thickness_mm)}" placeholder="mm"></label>
      <label>Pierces<input id="${prefix}-rt-${index}-pierces" data-prefix="${prefix}" data-list="routingLines" data-row="${index}" data-bind="_pierces" data-kind="number" type="number" step="any" value="${esc(line._pierces)}"></label>
      <label>Feed (mm/min)<input data-prefix="${prefix}" data-list="routingLines" data-row="${index}" data-bind="_feed" data-kind="number" type="number" step="any" value="${esc(feed)}"></label>
      <label>Pierce sec<input data-prefix="${prefix}" data-list="routingLines" data-row="${index}" data-bind="_pierce" data-kind="number" type="number" step="any" value="${esc(pierce)}"></label>
      <label>DXF<input type="file" data-file="dxf" data-prefix="${prefix}" data-row="${index}" accept=".dxf"></label>
      <button type="button" class="btn-small" data-action="apply-laser" data-prefix="${prefix}" data-row="${index}">Apply to operation</button>
    </div>
    <p class="hint" id="${prefix}-rt-${index}-laser-est"></p>
  </div>`;
}

function materialSourceHtml(cost) {
  const bits = (cost.materials || []).filter(row => row.source === 'supplier' && row.stock_id).map(row => {
    const item = stockOf(row.stock_id);
    const unit = item && item.unit ? item.unit : 'unit';
    const code = item ? (item.sku || item.name || 'Material') : 'Material';
    const desc = item && item.sku && item.name ? ' <span class="part-desc">' + esc(item.name) + '</span>' : '';
    return recordAnchor('stock', row.stock_id, code) + desc + ' lowest supplier price ' + aud(row.unitCost) + '/' + esc(unit);
  });
  return bits.join(' · ');
}

function breakdownHtml(prefix, cost, withSell) {
  const test = name => prefix.indexOf('ql-') === 0 ? ` data-testid="${prefix}-${name}"` : '';
  const source = materialSourceHtml(cost);
  return `<div class="breakdown money" id="${prefix}-costs">
    <span>Material</span><span class="right" id="${prefix}-material"${test('material')}>${aud(cost.material)}</span>
    <div class="span-2 hint" id="${prefix}-material-notes">${source}</div>
    <span>Labour / ops</span><span class="right" id="${prefix}-labour"${test('labour')}>${aud(cost.labour)}</span>
    <span>Subcontract</span><span class="right" id="${prefix}-subcontract"${test('subcontract')}>${aud(cost.subcontract)}</span>
    <span>Setup amortised</span><span class="right" id="${prefix}-setup"${test('setup')}>${aud(cost.setup)}</span>
    <span class="emph">Unit cost</span><span class="right emph" id="${prefix}-unit-cost"${test('unit-cost')}>${aud(cost.unitCost)}</span>
    ${withSell ? `<span class="emph">Line total</span><span class="right emph" id="${prefix}-line-total"${test('line-total')}>${aud(cost.lineTotal)}</span>` : ''}
  </div>`;
}

function bomRoutingHtml(draft, prefix) {
  const cost = lineCost(draft);
  const partLink = partLinkHtml(draft);
  const bomLabel = draft.bomNumber ? esc(draft.bomNumber) : 'New BOM';
  const routingLabel = draft.routingNumber ? esc(draft.routingNumber) : 'New routing';
  return `<h2 id="${prefix}-bom-heading">BOM <span class="hint">${bomLabel}</span> <span class="money" id="${prefix}-bom-cost">${aud(cost.bomCost)}</span></h2>
    <p class="hint">Part ${partLink}</p>
    ${bomTableHtml(draft, prefix)}
    <details><summary>Version history</summary>${versionsHtml(draft.bomVersions)}</details>
    <h2 id="${prefix}-routing-heading">Routing <span class="hint">${routingLabel}</span> <span class="money" id="${prefix}-routing-cost">${aud(cost.routingCost)}</span> <span class="hint" id="${prefix}-minutes">${cost.routingMinutes} min</span></h2>
    <p class="hint">Part ${partLink}</p>
    ${routingTableHtml(draft, prefix)}
    <details><summary>Version history</summary>${versionsHtml(draft.routingVersions)}</details>`;
}

function renderPartsTable(views) {
  mountRows(document.getElementById('parts-table'), 'parts', [
    { key: 'number', label: 'Part number', value: row => row.number || '', html: row => recordAnchor('part', row.id, row.number || '') },
    { key: 'name', label: 'Description', value: row => row.name || '', html: row => recordAnchor('part', row.id, row.name || '') },
    { key: 'revision', label: 'Revision', value: row => row.revision || '' },
    { key: 'customer_number', label: 'Customer number', value: row => partCustomerField(row, 'number'), html: row => customerPageLink(row.customer_id, partCustomerField(row, 'number')) },
    { key: 'customer_name', label: 'Customer name', value: row => partCustomerField(row, 'name'), html: row => customerPageLink(row.customer_id, partCustomerField(row, 'name')) },
    { key: 'bom', label: 'BOM', value: row => row.bom ? row.bom.number : '', html: row => row.bom ? `<a href="#bom/${row.id}">${esc(row.bom.number)}</a>` : '' },
    { key: 'routing', label: 'Routing', value: row => row.routing ? row.routing.number : '', html: row => row.routing ? `<a href="#routing/${row.id}">${esc(row.routing.number)}</a> <span class="hint">${row.routing_minutes || 0} min</span>` : '' },
    { key: 'cost', label: 'Net cost', type: 'number', value: row => listMoney(row.net_cost), sortValue: row => Number(row.net_cost) || 0 },
    { key: 'created', label: 'Created', type: 'date', value: row => formatDateAU(row.created_at), sortValue: row => row.created_at || '' },
  ], state.parts, row => '#part/' + row.id, views);
}

function partCustomerField(row, field) {
  const key = field === 'number' ? 'customer_number' : 'customer_name';
  if (row && row[key]) return row[key];
  const customer = (state.customers || []).find(item => item.id === Number(row && row.customer_id));
  return customer ? (customer[field] || '') : '';
}

function customerLabelById(id) {
  const customer = (state.customers || []).find(row => row.id === Number(id));
  return customer ? customerOptionLabel(customer) : '';
}

async function loadParts() {
  try {
    const [, views] = await Promise.all([loadRefs(), listViews('parts')]);
    renderPartsTable(views);
  } catch (err) { status(err.message, true); }
}

function closePart() {
  state.partDraft = null;
  const editor = document.getElementById('part-editor');
  if (editor) { editor.classList.add('hidden'); editor.innerHTML = ''; }
  markClean();
}

function showPartEditor() {
  navigate('#part/new');
}

async function openNewPart() {
  revealSection('parts');
  setRecordMode('parts', true);
  const reusePart = newDraftKeep.part && state.partDraft && !state.partDraft.part_id;
  newDraftKeep.part = false;
  if (!reusePart) state.partDraft = emptyLine();
  if (!state.partDraft.number) {
    const next = await api('/parts/next-number');
    state.partDraft.number = next.number || '';
    state.partDraft.suggested_number = state.partDraft.number;
  }
  document.getElementById('part-editor').classList.remove('hidden');
  renderPartEditor();
}

async function openPart(id, focus) {
  state.keepReturn = false;
  revealSection('parts');
  setRecordMode('parts', true);
  const part = await api('/parts/' + id);
  state.partDraft = draftFromPart(part);
  document.getElementById('part-editor').classList.remove('hidden');
  renderPartEditor();
  if (focus === 'bom' || focus === 'routing') {
    const heading = document.getElementById(focus === 'bom' ? 'part-bom-heading' : 'part-routing-heading');
    if (heading) heading.scrollIntoView({ block: 'start' });
  }
}

function partEditorElement() {
  if (state.recordModal) return document.getElementById('record-editor');
  return document.getElementById('part-editor');
}

function renderPartEditor() {
  const draft = state.partDraft;
  const root = partEditorElement();
  if (!draft || !root) return;
  const net = lineCost(Object.assign({}, draft, { quantity: 1, pricing_mode: 'markup', markup_pct: 0 }));
  root.innerHTML = `<div class="editor">
    <div class="record-top">
      ${backButtonHtml('close-part')}
      <h1>${draft.part_id && draft.number ? esc(draft.number) : 'New part'}</h1>
      <span class="record-spacer"></span>
      ${draft.part_id && canDeleteRecords() ? '<button type="button" class="btn-danger" data-action="delete-part">Delete</button>' : ''}
      <button type="button" class="btn-primary" data-action="save-part">Save part</button>
    </div>
    <div class="record-banner" id="part-customer-banner">${partCustomerBanner(draft)}</div>
    ${auditNote(draft)}
    <div class="record-card field-grid">
      <label class="field span-2 customer-field"><span>Customer</span><div class="typeahead-host" data-search="customer" data-hidden-id="part-customer" data-value="${esc(draft.customer_id || '')}"></div></label>
      <div class="banner span-2" id="part-net-banner">Net cost at qty 1 <strong data-testid="part-net-cost">${aud(net.unitCost)}</strong> = BOM ${aud(net.bomCost)} + routing ${aud(net.routingCost)} <span class="hint">(${net.routingMinutes} min)</span></div>
      ${fieldWrap('Part number', inputHtml('part', 'number', draft.number, { id: 'part-number', placeholder: 'AP00000' }))}
      ${fieldWrap('Description', inputHtml('part', 'name', draft.name, { id: 'part-name', placeholder: 'Customer part number and part name' }))}
      <label class="field span-2"><span>Notes</span><textarea id="part-notes" data-prefix="part" data-bind="notes" placeholder="Material, thickness, revision and other detail">${esc(draft.notes || '')}</textarea></label>
    </div>
    <div class="record-card">
      ${partFieldsHtml(draft, 'part')}
    </div>
    <div class="record-card">
      ${bomRoutingHtml(Object.assign({}, draft, { quantity: 1 }), 'part')}
      ${breakdownHtml('part', net, false)}
    </div>
  </div>`;
  bindRecordSearches(root);
  refreshCosts('part');
}

async function savePart() {
  const draft = state.partDraft;
  if (!draft || !String(draft.name).trim()) { status('Part name is required.', true); return; }
  if (draft.part_id && !String(draft.number || '').trim()) { status('Part number is required.', true); return; }
  const payload = partPayload(draft);
  const saved = draft.part_id
    ? await api('/parts/' + draft.part_id, { method: 'PUT', body: JSON.stringify(payload) })
    : await api('/parts', { method: 'POST', body: JSON.stringify(payload) });
  state.partDraft = draftFromPart(saved);
  await reloadRefs();
  applySavedPartToOpenQuote(saved);
  if (isEmbed() && window.parent && window.parent !== window) {
    window.parent.postMessage({ type: 'aprp-part-saved', part: saved }, window.location.origin);
  }
  if (state.recordModal) {
    closeRecordModal();
    status('Saved ' + saved.number + '. Quotes that use this part now show the updated cost.');
    return;
  }
  renderPartEditor();
  renderPartsTable();
  status('Saved ' + saved.number + ' · net ' + aud(saved.net_cost));
}

async function deleteCurrentPart() {
  const draft = state.partDraft;
  if (!draft || !draft.part_id) return;
  if (!canDeleteRecords()) return;
  if (!confirmDeleteRecord('part', draft.number, draft.name)) return;
  await deleteRecord('/parts/' + draft.part_id, async () => {
    status('Deleted part ' + (draft.number || '') + (draft.name ? ' (' + draft.name + ')' : '') + ' and its BOM and routing.');
    closePart();
    loadParts();
  });
}

async function loadBoms() {
  try {
    const [, rows, views] = await Promise.all([loadRefs(), api('/boms'), listViews('boms')]);
    document.getElementById('boms-list').innerHTML = '<table id="boms-table"></table>';
    mountRows(document.getElementById('boms-table'), 'boms', [
      { key: 'number', label: 'BOM number', value: row => row.number || '', html: row => recordAnchor('bom', row.part_id, row.number || '') },
      { key: 'name', label: 'Name', value: row => row.name || '', html: row => recordAnchor('bom', row.part_id, row.name || '') },
      { key: 'part_number', label: 'Part number', value: row => row.part_number || '', html: row => row.part_id ? recordAnchor('part', row.part_id, row.part_number || '') : esc(row.part_number || '') },
      { key: 'description', label: 'Description', value: row => row.part_name || '', html: row => row.part_id && row.part_name ? recordAnchor('part', row.part_id, row.part_name) : esc(row.part_name || '') },
      { key: 'lines', label: 'Lines', type: 'number', value: row => (row.lines || []).length, sortValue: row => (row.lines || []).length },
      { key: 'cost', label: 'Cost (qty 1)', type: 'number', value: row => listMoney(row.cost), sortValue: row => Number(row.cost) || 0 },
      { key: 'version', label: 'Version', value: row => { const version = (row.versions || []).slice(-1)[0]; return version ? (version.version_no + ' ' + formatWhen(version.created_at) + ' ' + (version.user || '')) : ''; } },
      { key: 'created', label: 'Created', type: 'date', value: row => formatDateAU(row.created_at), sortValue: row => row.created_at || '' },
    ], rows, row => '#bom/' + row.part_id, views);
  } catch (err) { status(err.message, true); }
}

async function loadRoutings() {
  try {
    const [, rows, views] = await Promise.all([loadRefs(), api('/routings'), listViews('routings')]);
    document.getElementById('routings-list').innerHTML = '<table id="routings-table"></table>';
    mountRows(document.getElementById('routings-table'), 'routings', [
      { key: 'number', label: 'Routing number', value: row => row.number || '', html: row => recordAnchor('routing', row.part_id, row.number || '') },
      { key: 'name', label: 'Name', value: row => row.name || '', html: row => recordAnchor('routing', row.part_id, row.name || '') },
      { key: 'part_number', label: 'Part number', value: row => row.part_number || '', html: row => row.part_id ? recordAnchor('part', row.part_id, row.part_number || '') : esc(row.part_number || '') },
      { key: 'description', label: 'Description', value: row => row.part_name || '', html: row => row.part_id && row.part_name ? recordAnchor('part', row.part_id, row.part_name) : esc(row.part_name || '') },
      { key: 'ops', label: 'Operations', type: 'number', value: row => (row.lines || []).length, sortValue: row => (row.lines || []).length },
      { key: 'minutes', label: 'Minutes', type: 'number', value: row => row.minutes || 0, sortValue: row => Number(row.minutes) || 0 },
      { key: 'cost', label: 'Cost (qty 1)', type: 'number', value: row => listMoney(row.cost), sortValue: row => Number(row.cost) || 0 },
      { key: 'created', label: 'Created', type: 'date', value: row => formatDateAU(row.created_at), sortValue: row => row.created_at || '' },
    ], rows, row => '#routing/' + row.part_id, views);
  } catch (err) { status(err.message, true); }
}

function quoteStateFromServer(saved) {
  return {
    id: saved.id,
    quote_number: saved.quote_number,
    customer_id: saved.customer_id,
    customer_number: saved.customer_number || '',
    customer_name: saved.customer_name || '',
    status: saved.status || 'draft',
    notes: saved.notes || '',
    created_at: saved.created_at || '',
    valid_until: saved.valid_until || '',
    reference: saved.reference || '',
    delivery_terms: saved.delivery_terms || '',
    requested_by: saved.requested_by || '',
    customer_phone: saved.customer_phone || '',
    customer_address: saved.customer_address || '',
    customer_contact: saved.customer_contact || '',
    order_id: saved.order_id || null,
    order_number: saved.order_number || '',
    row_version: saved.row_version,
    created_by_name: saved.created_by_name || '',
    updated_by_name: saved.updated_by_name || '',
    lines: (saved.items || []).map(item => {
      const draft = item.part ? draftFromPart(item.part) : emptyLine();
      draft.quote_item_id = item.id;
      draft.quantity = item.quantity;
      draft.pricing_mode = item.pricing_mode || 'markup';
      draft.markup_pct = item.markup_pct;
      draft.margin_pct = item.margin_pct;
      draft.unit_price = item.unit_price;
      draft.expanded = false;
      draft.editing = false;
      draft.section = item.section || '';
      return draft;
    }),
  };
}

async function loadQuotes() {
  try {
    const list = await loadDocumentList('quotes');
    state.quotes = list.rows;
    mountDocumentList(document.getElementById('quotes-table'), 'quotes', DocumentLists.quoteSets(listHelpers()), list.shown, row => '#quote/' + row.id, list.mode, list.views);
  } catch (err) { status(err.message, true); }
}

async function showNewQuote() {
  navigate('#quote/new');
}

const newDraftKeep = { quote: false, order: false, part: false };

function markNewDraftDetour() {
  const hash = location.hash || '';
  if (hash === '#quote/new' && state.quote && !state.quote.id) {
    readQuoteEditor();
    newDraftKeep.quote = true;
  }
  if (hash === '#order/new' && state.order && !state.order.id) {
    readOrderEditor();
    newDraftKeep.order = true;
  }
  if (hash === '#part/new' && state.partDraft && !state.partDraft.part_id) newDraftKeep.part = true;
}

function freshQuoteDraft() {
  return {
    id: null,
    quote_number: '',
    customer_id: '',
    notes: '',
    lines: [Object.assign(emptyLine(), { editing: true, expanded: false })],
  };
}

async function openNewQuote() {
  revealSection('quotes');
  setRecordMode('quotes', true);
  const reuse = newDraftKeep.quote && state.quote && !state.quote.id;
  newDraftKeep.quote = false;
  await loadRefs();
  if (!reuse) state.quote = freshQuoteDraft();
  document.getElementById('quote-editor').classList.remove('hidden');
  renderQuote();
}

function refreshQuoteLineFromPart(line) {
  if (!line || !line.part_id) return line;
  const part = (state.parts || []).find(row => row.id === Number(line.part_id));
  if (!part || !part.bom) return line;
  const fresh = draftFromPart(part);
  fresh.quote_item_id = line.quote_item_id;
  fresh.quantity = line.quantity;
  fresh.pricing_mode = line.pricing_mode;
  fresh.markup_pct = line.markup_pct;
  fresh.margin_pct = line.margin_pct;
  fresh.unit_price = line.unit_price;
  fresh.editing = !!line.editing;
  fresh.expanded = false;
  return fresh;
}

async function openQuote(id) {
  revealSection('quotes');
  setRecordMode('quotes', true);
  await loadRefs();
  if (!state.quote || String(state.quote.id) !== String(id)) {
    const saved = await api('/quotes/' + id);
    state.quote = quoteStateFromServer(saved);
  } else {
    state.quote.lines = (state.quote.lines || []).map(refreshQuoteLineFromPart);
  }
  document.getElementById('quote-editor').classList.remove('hidden');
  renderQuote();
  document.getElementById('quote-editor').scrollIntoView({ block: 'start' });
}

function namedCustomer(id, fallback) {
  const customer = (state.customers || []).find(row => row.id === Number(id));
  if (customer) return { number: customer.number || '', name: customer.name || '' };
  return {
    number: fallback && fallback.customer_number ? fallback.customer_number : '',
    name: fallback && fallback.customer_name && fallback.customer_name !== '-' ? fallback.customer_name : '',
  };
}

function currentPartDescription(line) {
  const part = (state.parts || []).find(row => row.id === Number(line && line.part_id));
  if (part && part.name) return part.name;
  return (line && (line.part_name || line.name)) || '';
}

function currentPartNotes(line) {
  const part = (state.parts || []).find(row => row.id === Number(line && (line.part_id || line.id)));
  return part ? (part.notes || '') : '';
}

function orderProductCell(line) {
  const number = line.part_number || '';
  const description = currentPartDescription(line);
  const top = line.part_id ? partPageLink(line.part_id, number || 'Part') : esc(number);
  const desc = line.part_id && description ? partPageLink(line.part_id, description) : esc(description);
  return `<div class="order-product">${top}<span class="po-item-desc">${desc}</span></div>`;
}

function orderLineDue(line, order) {
  return (line && line.due_date) || (order && order.due_date) || '';
}

function orderLineLocked(line) {
  return Number(line && line.delivered) > 0 || Number(line && line.invoiced) > 0;
}

function partPageLink(id, label) {
  const text = label == null || label === '' ? '—' : label;
  if (!id) return esc(text);
  return `<a class="record-link" href="#part/${id}" data-id="${id}">${esc(text)}</a>`;
}

function renderQuote() {
  const quote = state.quote;
  if (!quote) return;
  const root = document.getElementById('quote-editor');
  const customer = namedCustomer(quote.customer_id, quote);
  const orderBit = quote.order_id
    ? recordAnchor('order', quote.order_id, quote.order_number || 'Order')
    : '';
  const convertBit = quote.id
    ? (quote.order_id
      ? `${orderBit}<button type="button" class="btn-secondary" data-action="convert-quote" data-another="1">Make another order</button>`
      : `<button type="button" class="btn-secondary" data-action="convert-quote">Convert to order</button>`)
    : '';
  root.innerHTML = `<div class="editor">
    <div class="record-top">
      ${backButtonHtml('close-quote')}
      <h1>${quote.quote_number ? esc(quote.quote_number) : 'New quote'}</h1>
      ${statusPillHtml(quote.status || 'draft')}
      <span class="record-spacer"></span>
      ${quote.id ? docActions('quote') : ''}
      ${quote.id ? deleteButtonHtml('delete-quote', quote.id) : ''}
      <button type="button" class="btn-primary" id="save-quote" data-action="save-quote">Save quote</button>
    </div>
    <div class="record-sub">${convertBit}<span class="record-spacer"></span></div>
    ${auditNote(quote)}
    <div class="record-card field-grid">
      <label class="field"><span>Customer number</span><div id="q-customer-search" class="typeahead-host" data-search="customer" data-hidden-id="q-customer" data-split="name" data-value="${esc(quote.customer_id || '')}"></div></label>
      <label class="field"><span>Customer name</span><input id="q-customer-name" readonly value="${esc(customer.name)}"></label>
      <label class="field"><span>Date</span><input readonly value="${esc(formatDateAU(quote.created_at) || 'Today')}"></label>
      <div class="field"><span class="field-label">Customer</span><p id="q-customer-open" class="customer-open">${customerOpenHtml(quote.customer_id, customer)}</p><button type="button" id="add-customer-from-quote" class="btn-secondary" data-testid="add-customer" onclick="openAddCustomerModal('q-customer')">+ Add customer</button></div>
      <label class="field"><span>Valid until</span><input id="q-valid" type="date" value="${esc(quote.valid_until || '')}"></label>
      <label class="field"><span>Reference</span><input id="q-reference" value="${esc(quote.reference || '')}" placeholder="Reference"></label>
      <label class="field"><span>Delivery terms</span>${termsSelect('q-terms', quote.delivery_terms)}</label>
      <label class="field"><span>Requested by</span><input id="q-requested" value="${esc(quote.requested_by || '')}" placeholder="Contact"></label>
      <label class="field span-2"><span>Notes</span><input id="q-notes" value="${esc(quote.notes || '')}" placeholder="Notes"></label>
      <div class="span-2 drive-row" id="q-customer-drive"></div>
    </div>
    <div class="record-card">
      <h3>Items</h3>
      <div id="quote-lines-root"></div>
      <button type="button" class="btn-secondary" data-action="add-quote-line">+ Add line</button>
      <div id="quote-totals"></div>
    </div>
  </div>`;
  renderQuoteLines();
  bindRecordSearches(root);
  refreshQuoteCustomerDrive();
}

function renderQuoteLines() {
  const root = document.getElementById('quote-lines-root');
  if (!root || !state.quote) return;
  const rows = state.quote.lines.map((line, index) => quoteLineHtml(line, index)).join('');
  root.innerHTML = `<div class="table-scroll"><table class="dense"><thead><tr><th>Part number</th><th>Description</th><th class="right">Qty</th><th class="right">Unit price</th><th class="right line-total">Line total (ex GST)</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  bindRecordSearches(root);
  paintMoneyTotals('quote-totals', state.quote.lines.map(line => lineCost(line).lineTotal));
}

function paintMoneyTotals(id, amounts) {
  const host = document.getElementById(id);
  if (!host) return;
  const totals = Costing.documentTotals(amounts);
  host.innerHTML = `<div class="totals-block">
    <div><span>Subtotal</span><span>${aud(totals.subtotal)}</span></div>
    <div><span>GST 10%</span><span>${aud(totals.gst)}</span></div>
    <div class="totals-grand"><span>Total AUD</span><span data-testid="quote-total">${aud(totals.total)}</span></div>
  </div>`;
}

function applySavedPartToOpenQuote(saved) {
  if (!state.quote || !saved) return;
  state.quote.lines.forEach((line, index) => {
    if (Number(line.part_id) !== Number(saved.id)) return;
    const fresh = draftFromPart(saved);
    fresh.quantity = line.quantity;
    fresh.pricing_mode = line.pricing_mode;
    fresh.markup_pct = line.markup_pct;
    fresh.margin_pct = line.margin_pct;
    fresh.unit_price = line.unit_price;
    fresh.expanded = false;
    fresh.editing = !!line.editing;
    state.quote.lines[index] = fresh;
  });
  if (document.getElementById('quote-lines-root')) renderQuoteLines();
}

function closeViewModal() {
  const modal = document.getElementById('view-modal');
  if (modal) modal.classList.add('hidden');
  const frame = document.getElementById('view-frame');
  if (frame) {
    try { frame.contentWindow.location.replace('about:blank'); } catch (err) { frame.src = 'about:blank'; }
  }
}

const POPUP_KINDS = 'part|bom|routing|stock|customer|supplier|order|quote|po|mo|invoice|wo|docket';

function openRecordView(hash, label) {
  const modal = document.getElementById('view-modal');
  const frame = document.getElementById('view-frame');
  if (!modal || !frame) return;
  const kind = (String(hash).match(new RegExp('^#(' + POPUP_KINDS + ')')) || [])[1] || 'part';
  const titles = { part: 'Part', bom: 'BOM', routing: 'Routing', stock: 'Material', customer: 'Customer', supplier: 'Supplier', order: 'Order', quote: 'Quote', po: 'Purchase order', mo: 'Manufacturing order', invoice: 'Invoice', wo: 'Works order', docket: 'Delivery docket' };
  document.getElementById('view-modal-title').textContent = label || titles[kind];
  const url = '/?embed=1' + hash;
  try {
    if (frame.contentWindow && frame.contentWindow.location) frame.contentWindow.location.replace(url);
    else frame.src = url;
  } catch (err) {
    frame.src = url;
  }
  modal.classList.remove('hidden');
  syncPageView();
  history.pushState({ faber: 'record-modal' }, '', location.href);
}

function closeRecordModal() {
  state.recordModal = null;
  const modal = document.getElementById('record-modal');
  if (modal) modal.classList.add('hidden');
  syncPageView();
  const editor = document.getElementById('record-editor');
  if (editor) editor.innerHTML = '';
  const pageEditor = document.getElementById('part-editor');
  if (!pageEditor || pageEditor.classList.contains('hidden')) state.partDraft = null;
}

async function openRecordEditor(kind, partId) {
  markNewDraftDetour();
  await loadRefs();
  const part = await api('/parts/' + partId);
  state.partDraft = draftFromPart(part);
  state.recordModal = kind || 'part';
  const titles = { part: 'Edit part', bom: 'Edit BOM', routing: 'Edit routing' };
  document.getElementById('record-modal-title').textContent = titles[state.recordModal] || 'Edit part';
  document.getElementById('record-modal').classList.remove('hidden');
  renderPartEditor();
  if (state.recordModal === 'bom' || state.recordModal === 'routing') {
    const heading = document.getElementById(state.recordModal === 'bom' ? 'part-bom-heading' : 'part-routing-heading');
    if (heading) heading.scrollIntoView({ block: 'start' });
  }
}

async function openRecordPage(kind, id) {
  const section = RECORD_SECTION[kind];
  if (section && !sectionAllowed(section)) return showSection('dashboard');
  if (section) {
    revealSection(section);
    setRecordMode(section, true);
  }
  if (kind === 'order') return openOrder(id);
  if (kind === 'quote') return openQuote(id);
  if (kind === 'part') return openPart(id);
  if (kind === 'bom') return openPart(id, 'bom');
  if (kind === 'routing') return openPart(id, 'routing');
  if (kind === 'user') {
    await loadUsers();
    return openUser(id);
  }
  if (kind === 'customer') {
    await loadCustomers();
    if (!editCustomer(id)) status('Customer not found', true);
    return;
  }
  if (kind === 'supplier') {
    await loadSuppliers();
    if (!editSupplier(id)) status('Supplier not found', true);
    return;
  }
  if (kind === 'stock') {
    await loadRefs();
    if (isEmbed()) return renderStockRecord(Number(id));
    await loadStock();
    if (!stockOf(id)) { status('Material not found', true); return; }
    renderStockRecord(Number(id));
    const host = document.getElementById('stock-record');
    if (host) host.scrollIntoView({ block: 'start' });
    return;
  }
  if (kind === 'po') {
    await ensureDeliveryTerms();
    await loadRefs();
    const row = await api('/purchase-orders/' + id);
    state.poDocument = row;
    renderPoDetail(row);
    return;
  }
  if (kind === 'bill') {
    const row = await api('/supplier-bills/' + id);
    revealSection('bills');
    setRecordMode('bills', true);
    renderBillDetail(row);
    return;
  }
  if (kind === 'mo') {
    if (!state.manufacturingOrders) await loadMOs();
    const row = (state.manufacturingOrders || []).find(item => String(item.id) === String(id));
    if (!row) { status('Manufacturing order not found', true); return; }
    renderMoDetail(row);
    return;
  }
  if (kind === 'invoice') return openInvoice(id);
  if (kind === 'wo') return openWorks(id);
  if (kind === 'docket') return openDocket(id);
}

async function openFromHash() {
  if (!isEmbed()) return applyRoute();
  const match = String(location.hash || '').match(new RegExp('^#(' + POPUP_KINDS + ')/(\\d+)$'));
  if (!match || !token) return;
  closeRecordModal();
  await openRecordPage(match[1], match[2]);
}

function quoteLineHtml(line, index) {
  const prefix = 'ql-' + index;
  const cost = lineCost(line);
  if (line.editing) {
    return `<tr data-testid="quote-line-${index}">
      <td><div class="typeahead-host" data-search="part" data-prefix="${prefix}" data-field="part" data-value="${esc(line.part_id || '')}"></div></td>
      <td>${line.part_id ? esc(currentPartDescription(line)) : `<input id="${prefix}-name" value="${esc(line.name || '')}" placeholder="Description">`}
        <input id="${prefix}-section" value="${esc(line.section || '')}" placeholder="Section heading, optional"></td>
      <td><input id="${prefix}-qty" type="number" step="any" min="0" value="${esc(line.quantity)}"></td>
      <td><input id="${prefix}-price" type="number" step="0.01" value="${esc(cost.unitPrice)}"></td>
      <td class="right">${aud(cost.lineTotal)}</td>
      <td class="row-actions">
        <button type="button" class="btn-small" data-action="done-quote-line" data-row="${index}">Done</button>
        <button type="button" class="btn-small btn-danger" data-action="remove-quote-line" data-prefix="${prefix}">Remove</button>
      </td>
    </tr>`;
  }
  return `<tr data-testid="quote-line-${index}">
    <td>${partPageLink(line.part_id, line.number || '')}</td>
      <td>${partPageLink(line.part_id, currentPartDescription(line))}</td>
    <td class="right">${esc(line.quantity)}</td>
    <td class="right">${aud(cost.unitPrice)}</td>
    <td class="right line-total">${aud(cost.lineTotal)}</td>
    <td><button type="button" class="btn-small btn-secondary" data-action="edit-quote-line" data-row="${index}" aria-label="Edit line">Edit</button></td>
  </tr>`;
}

function refreshCosts(prefix) {
  const draft = draftFor(prefix);
  if (!draft) return;
  const viewingQty = prefix === 'part' ? 1 : draft.quantity;
  const cost = lineCost(Object.assign({}, draft, prefix === 'part' ? { quantity: 1, pricing_mode: 'markup', markup_pct: 0 } : {}));
  const set = (suffix, text) => {
    const el = document.getElementById(prefix + '-' + suffix);
    if (el) el.textContent = text;
  };
  set('material', aud(cost.material));
  const notes = document.getElementById(prefix + '-material-notes');
  if (notes) notes.innerHTML = materialSourceHtml(cost);
  set('labour', aud(cost.labour));
  set('subcontract', aud(cost.subcontract));
  set('setup', aud(cost.setup));
  set('unit-cost', aud(cost.unitCost));
  set('line-total', aud(cost.lineTotal));
  set('bom-cost', aud(cost.bomCost));
  set('routing-cost', aud(cost.routingCost));
  set('minutes', cost.routingMinutes + ' min');
  const banner = document.getElementById('part-net-banner');
  if (prefix === 'part' && banner) {
    banner.innerHTML = `Net cost at qty 1 <strong data-testid="part-net-cost">${aud(cost.unitCost)}</strong> = BOM ${aud(cost.bomCost)} + routing ${aud(cost.routingCost)} <span class="hint">(${cost.routingMinutes} min)</span>`;
  }
  (draft.bomLines || []).forEach((line, index) => {
    const cell = document.getElementById(`${prefix}-bom-${index}-ext`);
    const mat = (cost.materials || []).find(row => row.index === index);
    if (cell && mat) cell.textContent = aud(mat.lineTotal);
    const link = document.getElementById(`${prefix}-bom-${index}-link`);
    if (link) {
      const item = stockOf(line.stock_id);
      const note = mat && mat.source === 'supplier' ? ' <span class="hint">lowest supplier price</span>' : '';
      link.innerHTML = item ? recordAnchor('stock', item.id, item.sku || item.name) + (item.sku && item.name ? ' <span class="part-desc">' + esc(item.name) + '</span>' : '') + note : '';
    }
  });
  (draft.routingLines || []).forEach((line, index) => {
    const op = (cost.operations || [])[index];
    if (!op) return;
    const fixedEl = document.getElementById(`${prefix}-rt-${index}-fixed`);
    const varEl = document.getElementById(`${prefix}-rt-${index}-variable`);
    if (fixedEl && document.activeElement !== fixedEl) fixedEl.value = op.fixed.toFixed(2);
    if (varEl && document.activeElement !== varEl) varEl.value = op.variable.toFixed(2);
    const hint = document.getElementById(`${prefix}-rt-${index}-hint`);
    if (hint) hint.textContent = (line.fixed_override || line.variable_override) ? 'Override' : (op.hourlyRate ? ('Rate ' + aud(op.hourlyRate) + '/h') : 'Enter a cost');
    const estEl = document.getElementById(`${prefix}-rt-${index}-laser-est`);
    if (estEl && line.laser_open) {
      const estimate = laserEstimate(line);
      estEl.textContent = `Estimate: cycle ${estimate.cycleMin} min, fixed ${aud(estimate.fixed)}, variable ${aud(estimate.variable)}.`;
    }
  });
  if (prefix !== 'part') {
    if (draft.pricing_mode !== 'markup') draft.markup_pct = cost.markup_pct;
    if (draft.pricing_mode !== 'margin') draft.margin_pct = cost.margin_pct;
    if (draft.pricing_mode !== 'manual') draft.unit_price = cost.unitPrice;
    const markup = document.getElementById(prefix + '-markup');
    const margin = document.getElementById(prefix + '-margin');
    const price = document.getElementById(prefix + '-price');
    if (markup && document.activeElement !== markup) markup.value = draft.markup_pct;
    if (margin && document.activeElement !== margin) margin.value = draft.margin_pct;
    if (price && document.activeElement !== price) price.value = cost.unitPrice;
    const total = document.getElementById('quote-total');
    if (total && state.quote) total.textContent = aud(state.quote.lines.reduce((sum, line) => sum + lineCost(line).lineTotal, 0));
  }
  return { cost, viewingQty };
}

function laserEstimate(line) {
  return Costing.apLaserEstimate({
    cutLengthMm: line._cut,
    pierces: line._pierces,
    feedMmPerMin: line._feed === '' || line._feed == null ? rateValue('Laser Feed') : line._feed,
    pierceSeconds: line._pierce === '' || line._pierce == null ? rateValue('Pierce Time') : line._pierce,
    rates: {
      laserRate: rateValue('Laser Rate'),
      setupFee: rateValue('Setup Fee'),
      utilisation: rateValue('Utilisation Default'),
      laserFeed: rateValue('Laser Feed'),
      pierceSeconds: rateValue('Pierce Time'),
    },
  });
}

function readControl(el, draft) {
  const listName = el.dataset.list;
  const bind = el.dataset.bind;
  const kind = el.dataset.kind;
  let value;
  if (el.type === 'checkbox') value = el.checked;
  else if (kind === 'number' || kind === 'money') value = el.value === '' ? '' : Number(el.value);
  else value = el.value;
  if (listName) {
    const row = draft[listName][Number(el.dataset.row)];
    if (!row) return;
    if (bind === 'stock_id' || bind === 'product_group_id' || bind === 'workstation_group_id') row[bind] = value === '' ? '' : Number(value);
    else row[bind] = value;
    if (bind === 'fixed_cost') row.fixed_override = true;
    if (bind === 'variable_cost') row.variable_override = true;
    if (bind === 'stock_id') {
      const item = stockOf(row.stock_id);
      if (item) {
        row.product_group_id = item.product_group_id || '';
        row.uom = item.unit || row.uom || '';
        const groupEl = document.getElementById(`${el.dataset.prefix}-bom-${el.dataset.row}-group`);
        const uomEl = document.querySelector(`[data-prefix="${el.dataset.prefix}"][data-list="bomLines"][data-row="${el.dataset.row}"][data-bind="uom"]`);
        if (groupEl) groupEl.value = row.product_group_id || '';
        if (uomEl && document.activeElement !== uomEl) uomEl.value = row.uom;
      }
    }
  } else if (bind === 'markup_pct') {
    draft.pricing_mode = 'markup';
    draft.markup_pct = value === '' ? 0 : Number(value);
  } else if (bind === 'margin_pct') {
    draft.pricing_mode = 'margin';
    draft.margin_pct = value === '' ? 0 : Number(value);
  } else if (bind === 'unit_price') {
    draft.pricing_mode = 'manual';
    draft.unit_price = value === '' ? 0 : Number(value);
  } else if (el.type === 'checkbox') {
    draft[bind] = value;
  } else {
    draft[bind] = value;
  }
  if (bind === 'drive_url' || bind === 'file_location') {
    const slot = document.getElementById(el.dataset.prefix + '-drive');
    if (slot) slot.innerHTML = driveFolderHtml(draft.drive_url, draft.file_location);
  }
}

function onField(event) {
  const el = event.target;
  if (!el || !el.dataset) return;
  if (el.classList && (el.classList.contains('inv-line') || el.id === 'invoice-discount')) refreshInvoiceTotals();
  if (el.id === 'invoice-status' && event.type === 'change') {
    const paid = document.getElementById('invoice-paid');
    if (paid && el.value !== 'paid') paid.value = '';
    if (paid && el.value === 'paid' && !paid.value) paid.value = todayInput();
  }
  if (el.id && (el.id.endsWith('-drive_url') || el.id.endsWith('-drive_path'))) {
    refreshDrivePreview(el.id.slice(0, el.id.lastIndexOf('-')));
  }
  if (el.dataset.file) {
    if (event.type !== 'change') return;
    handleFile(el);
    return;
  }
  if (el.id && el.id.indexOf('po-qty-') === 0 || el.id && el.id.indexOf('po-price-') === 0) {
    if (!state.poDraft) return;
    readPoLines();
    const index = Number(String(el.id).split('-').pop());
    const line = state.poDraft.lines[index];
    const sub = document.getElementById('po-sub-' + index);
    if (sub && line) sub.textContent = line.stock_id ? aud(poLineSubtotal(line)) : '';
    refreshPoTotals();
    return;
  }
  if (el.id === 'q-customer') {
    if (event.type !== 'change' || !state.quote) return;
    state.quote.customer_id = el.value;
    return;
  }
  if (el.id === 'q-notes') {
    if (!state.quote) return;
    state.quote.notes = el.value;
    return;
  }
  if (el.id === 'mo-part' && event.type === 'change') {
    const part = state.parts.find(row => row.id === Number(el.value));
    if (part) document.getElementById('mo-product').value = part.name || '';
    return;
  }
  if (!el.dataset.prefix || !el.dataset.bind && !el.dataset.pick) return;
  if (el.dataset.pick === 'part') {
    if (event.type !== 'change') return;
    pickPart(el.dataset.prefix, el.value);
    return;
  }
  const isChoice = el.tagName === 'SELECT' || el.type === 'checkbox';
  if (event.type === 'change' && !isChoice) return;
  if (event.type === 'input' && isChoice) return;
  const draft = draftFor(el.dataset.prefix);
  if (!draft) return;
  readControl(el, draft);
  if (el.dataset.rerender === '1') {
    rerender(el.dataset.prefix);
    return;
  }
  refreshCosts(el.dataset.prefix);
}

function rerender(prefix) {
  if (prefix === 'part') renderPartEditor();
  else renderQuoteLines();
}

async function pickPart(prefix, partId) {
  if (!state.quote) return;
  const index = Number(prefix.slice(3));
  const current = state.quote.lines[index];
  if (!partId) {
    const fresh = emptyLine();
    fresh.quantity = current.quantity || 1;
    fresh.pricing_mode = current.pricing_mode;
    fresh.markup_pct = current.markup_pct;
    fresh.editing = !!current.editing;
    fresh.quote_item_id = current.quote_item_id;
    state.quote.lines[index] = fresh;
  } else {
    let part = state.parts.find(row => row.id === Number(partId));
    if (!part || !part.bom) part = await api('/parts/' + partId);
    const draft = draftFromPart(part);
    draft.quantity = current.quantity || 1;
    draft.pricing_mode = current.pricing_mode || 'markup';
    draft.markup_pct = current.markup_pct || 0;
    draft.margin_pct = current.margin_pct || 0;
    draft.editing = !!current.editing;
    draft.quote_item_id = current.quote_item_id;
    draft.expanded = false;
    if (current.pricing_mode === 'manual') {
      draft.pricing_mode = 'manual';
      draft.unit_price = current.unit_price;
    }
    state.quote.lines[index] = draft;
  }
  renderQuoteLines();
}

async function handleFile(el) {
  const file = el.files && el.files[0];
  if (!file) return;
  try {
    if (el.dataset.file === 'dxf') {
      const draft = draftFor(el.dataset.prefix);
      const row = draft && draft.routingLines[Number(el.dataset.row)];
      if (!row) return;
      const body = new FormData();
      body.append('dxf', file);
      const parsed = await api('/ap-laser/parse-dxf', { method: 'POST', body });
      row._cut = parsed.cutLength;
      row._pierces = parsed.pierces;
      row.laser_open = true;
      rerender(el.dataset.prefix);
      status('DXF parsed: ' + parsed.cutLength + ' length units, ' + parsed.pierces + ' pierces. The file is used for this estimate only and is not stored.');
    }
  } catch (err) { status(err.message, true); }
  el.value = '';
}

function ensureTypeaheadId(host) {
  if (!host.id) {
    host.id = 'ta-' + (host.dataset.prefix || 'x') + '-' + (host.dataset.hiddenId || host.dataset.field || 'field') + '-' + (host.dataset.row || '0');
  }
  return host.id;
}

function snapshotCreateForm() {
  const values = {};
  document.querySelectorAll('#create-body input, #create-body select, #create-body textarea').forEach(el => {
    if (!el.id) return;
    values[el.id] = el.type === 'checkbox' ? el.checked : el.value;
  });
  return values;
}

function partyFieldsHtml(prefix, withDrive) {
  const fields = [
    ['name', 'Name', 'text', true],
    ['contact', 'Main contact', 'text', false],
    ['company', 'Company', 'text', false],
    ['email', 'Main email', 'email', false],
    ['phone', 'Phone', 'tel', false],
    ['address', 'Address', 'text', false],
    ['notes', 'Notes', 'text', false],
  ];
  if (withDrive) {
    fields.push(['accounts_name', 'Accounts contact', 'text', false]);
    fields.push(['accounts_email', 'Accounts email', 'email', false]);
    fields.push(['purchasing_name', 'Purchasing contact', 'text', false]);
    fields.push(['purchasing_email', 'Purchasing email', 'email', false]);
    fields.push(['drive_url', 'Google Drive folder', 'text', false]);
    fields.push(['drive_path', 'Drive path', 'text', false]);
  } else {
    fields.push(['sales_name', 'Sales person', 'text', false]);
    fields.push(['sales_email', 'Sales email', 'email', false]);
  }
  return fields.map(([key, label, type, required]) => `<label class="field"><span class="field-label">${label}${required ? ' <span class="req">*</span>' : ''}</span><input id="${prefix}-${key}" type="${type}" placeholder="${label}"><span class="field-error" id="${prefix}-${key}-error"></span></label>`).join('');
}

function renderCreateForm(kind, text) {
  const typed = String(text || '').trim();
  const titles = {
    customer: 'New customer',
    supplier: 'New supplier',
    part: 'New part',
    stock: 'New stock item',
    'product-group': 'New product group',
    workstation: 'New workstation group',
  };
  document.getElementById('create-modal-title').textContent = titles[kind] || 'New record';
  let body = '';
  if (kind === 'customer') {
    body = '<label class="field"><span class="field-label">Customer number <span class="req">*</span></span><input id="cr-number" placeholder="CN00000"><span class="field-error" id="cr-number-error"></span></label>' + partyFieldsHtml('cr', true);
  } else if (kind === 'supplier') {
    body = '<label class="field"><span class="field-label">Supplier number</span><input id="cr-number" placeholder="V00000"><span class="field-error" id="cr-number-error"></span></label>' + partyFieldsHtml('cr', false) + '<label class="field"><span class="field-label">Default lead time (days)</span><input id="cr-default_lead_time_days" type="number" min="0" step="1" placeholder="Days"></label>';
  } else if (kind === 'part') {
    body = `<label class="field"><span class="field-label">Part number</span><input id="cr-number" placeholder="AP00000"><span class="field-error" id="cr-number-error"></span></label><label class="field"><span class="field-label">Name <span class="req">*</span></span><input id="cr-name" placeholder="Part name"></label><p class="hint">Leave the suggested number, or type the MRPeasy part number.</p>`;
  } else if (kind === 'stock') {
    body = `<label class="field"><span class="field-label">Name <span class="req">*</span></span><input id="cr-name" placeholder="Name"></label>
      <label class="field"><span class="field-label">SKU</span><input id="cr-sku" placeholder="SKU"></label>
      <label class="field"><span class="field-label">On hand</span><input id="cr-qty" type="number" value="0"></label>
      <label class="field"><span class="field-label">Unit cost</span><input id="cr-cost" type="number" step="0.001" value="0"></label>
      <label class="field"><span class="field-label">Unit</span><select id="cr-unit"><option>pcs</option><option>sht</option><option>kg</option><option>g</option><option>mm</option><option>m2</option></select></label>
      <label class="field"><span>Product group</span><div id="cr-group-search" class="typeahead-host" data-search="product-group" data-hidden-id="cr-group"></div></label>`;
  } else if (kind === 'product-group') {
    body = `<label class="field"><span class="field-label">Name <span class="req">*</span></span><input id="cr-name" placeholder="Name"></label>
      <label class="field"><span class="field-label">Code</span><input id="cr-code" placeholder="Blank = next PG"></label>`;
  } else if (kind === 'workstation') {
    body = `<label class="field"><span class="field-label">Name <span class="req">*</span></span><input id="cr-name" placeholder="Name"></label>
      <label class="field"><span class="field-label">Code</span><input id="cr-code" placeholder="Blank = next WCT"></label>
      <label class="field"><span class="field-label">Type</span><select id="cr-type"><option value="in-house">In-house</option><option value="subcontract">Subcontract</option></select></label>
      <label class="field"><span class="field-label">AUD / hour</span><input id="cr-rate" type="number" step="0.01" value="0"></label>`;
  }
  document.getElementById('create-body').innerHTML = body + '<p id="cr-form-error" class="error" role="alert"></p><button type="button" id="cr-save" data-action="save-typeahead-create">Save</button>';
  const name = document.getElementById('cr-name');
  if (name) name.value = typed;
  bindRecordSearches(document.getElementById('create-body'));
  if (kind === 'part') {
    api('/parts/next-number').then(next => {
      const input = document.getElementById('cr-number');
      if (input && !input.value) input.value = next.number || '';
    }).catch(() => {});
  }
  if (kind === 'customer') fillNextCustomerNumber('cr-number');
  if (kind === 'supplier') fillNextSupplierNumber('cr-number');
  if (name) name.focus();
}

function openCreateFromSearch(host, kind, text) {
  if (!host) return;
  markNewDraftDetour();
  const modal = document.getElementById('create-modal');
  const body = document.getElementById('create-body');
  state.createStack = state.createStack || [];
  if (modal && !modal.classList.contains('hidden')) {
    state.createStack.push({
      html: body.innerHTML,
      values: snapshotCreateForm(),
      hostId: state.createHostId,
      kind: state.createKind,
    });
  } else {
    state.createStack = [];
  }
  state.createHostId = ensureTypeaheadId(host);
  state.createKind = kind;
  renderCreateForm(kind, text);
  modal.classList.remove('hidden');
  syncPageView();
  history.pushState({ faber: 'create' }, '', location.href);
}

function closeCreateModal() {
  newDraftKeep.quote = false;
  newDraftKeep.order = false;
  newDraftKeep.part = false;
  state.createStack = [];
  state.createHostId = '';
  state.createKind = '';
  const modal = document.getElementById('create-modal');
  if (modal) modal.classList.add('hidden');
  syncPageView();
  const body = document.getElementById('create-body');
  if (body) body.innerHTML = '';
}

function selectCreatedRecord(hostId, item) {
  const host = document.getElementById(hostId);
  if (host && host._typeahead) host._typeahead.set(item.id, item.number || item.label, item.description || '');
  if (host) onSearchPick(host, item);
}

function rememberRecord(listName, row) {
  if (!state[listName]) state[listName] = [];
  if (!state[listName].some(item => item.id === row.id)) state[listName].push(row);
}

async function saveTypeaheadCreate() {
  const kind = state.createKind;
  const button = document.getElementById('cr-save');
  if (button) button.disabled = true;
  try {
    let item = null;
    if (kind === 'customer' || kind === 'supplier') {
      const keys = kind === 'customer' ? CUSTOMER_FIELDS : SUPPLIER_FIELDS;
      const data = readPartyFields('cr', keys);
      const fields = customerFieldErrors(data);
      if (kind === 'customer') {
        const numberError = customerNumberError(data.number);
        if (numberError) fields.number = numberError;
      }
      if (Object.keys(fields).length) {
        applyCustomerErrors('cr', fields, 'Please fix the highlighted fields.');
        return;
      }
      if (kind === 'supplier') readSupplierExtras('cr', data);
      const created = await api(kind === 'customer' ? '/customers' : '/suppliers', { method: 'POST', body: JSON.stringify(data) });
      rememberRecord(kind === 'customer' ? 'customers' : 'suppliers', created);
      item = { id: created.id, label: customerOptionLabel(created), raw: created };
    } else if (kind === 'part') {
      const name = document.getElementById('cr-name').value.trim();
      if (!name) { status('Part name is required.', true); return; }
      const numberInput = document.getElementById('cr-number');
      const created = await api('/parts', { method: 'POST', body: JSON.stringify({ name, number: numberInput ? numberInput.value : '' }) });
      rememberRecord('parts', created);
      item = { id: created.id, label: created.number || created.name || '', number: created.number || '', description: created.name || '', raw: created };
    } else if (kind === 'stock') {
      const name = document.getElementById('cr-name').value.trim();
      if (!name) { status('Stock name is required.', true); return; }
      const group = document.getElementById('cr-group');
      const created = await api('/stock', { method: 'POST', body: JSON.stringify({
        name,
        sku: document.getElementById('cr-sku').value,
        on_hand: Number(document.getElementById('cr-qty').value) || 0,
        cost: Number(document.getElementById('cr-cost').value) || 0,
        unit: document.getElementById('cr-unit').value,
        product_group_id: group && group.value ? Number(group.value) : null,
      }) });
      rememberRecord('stock', created);
      item = { id: created.id, label: created.sku || created.name || '', number: created.sku || '', description: created.sku ? (created.name || '') : '', raw: created };
    } else if (kind === 'product-group') {
      const name = document.getElementById('cr-name').value.trim();
      if (!name) { status('Product group name is required.', true); return; }
      const created = await api('/product-groups', { method: 'POST', body: JSON.stringify({ name, code: document.getElementById('cr-code').value.trim() }) });
      rememberRecord('productGroups', created);
      item = { id: created.id, label: (created.code + ' ' + created.name).trim(), raw: created };
    } else if (kind === 'workstation') {
      const name = document.getElementById('cr-name').value.trim();
      if (!name) { status('Workstation name is required.', true); return; }
      const created = await api('/workstation-groups', { method: 'POST', body: JSON.stringify({
        name,
        code: document.getElementById('cr-code').value.trim(),
        type: document.getElementById('cr-type').value,
        hourly_rate: Number(document.getElementById('cr-rate').value) || 0,
      }) });
      rememberRecord('groups', created);
      item = { id: created.id, label: (created.code + ' ' + created.name).trim(), raw: created };
    }
    if (!item) return;
    const hostId = state.createHostId;
    const stack = state.createStack || [];
    if (stack.length) {
      const prev = stack.pop();
      const body = document.getElementById('create-body');
      body.innerHTML = prev.html;
      Object.keys(prev.values || {}).forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        if (el.type === 'checkbox') el.checked = prev.values[id];
        else el.value = prev.values[id];
      });
      bindRecordSearches(body);
      selectCreatedRecord(hostId, item);
      state.createHostId = prev.hostId;
      state.createKind = prev.kind;
      status('Added ' + item.label);
      return;
    }
    selectCreatedRecord(hostId, item);
    closeCreateModal();
    status('Added ' + item.label);
  } catch (err) {
    const formErr = document.getElementById('cr-form-error');
    if (formErr) formErr.textContent = err.message || 'Could not save';
    else status(err.message, true);
  } finally {
    if (button) button.disabled = false;
  }
}

let customerModalSelectId = 'q-customer';
let customerModalSaving = false;

async function openAddCustomerModal(selectId) {
  markNewDraftDetour();
  customerModalSelectId = selectId || 'q-customer';
  clearCustomerForm('qc');
  document.getElementById('customer-modal').classList.remove('hidden');
  syncPageView();
  history.pushState({ faber: 'customer' }, '', location.href);
  await fillNextCustomerNumber('qc-number');
  document.getElementById('qc-name').focus();
}

function closeCustomerModal() {
  if (!confirmLeave()) return;
  document.getElementById('customer-modal').classList.add('hidden');
  syncPageView();
  viewDirty = false;
  newDraftKeep.quote = false;
  newDraftKeep.order = false;
  if (history.state && history.state.faber === 'customer') history.back();
}

async function saveCustomerFromModal() {
  if (customerModalSaving) return;
  customerModalSaving = true;
  const button = document.getElementById('qc-save');
  if (button) button.disabled = true;
  try {
    const created = await submitNewCustomer('qc');
    if (!created) return;
    if (!state.customers.some(row => row.id === created.id)) state.customers.push(created);
    if (state.quote && customerModalSelectId === 'q-customer') state.quote.customer_id = created.id;
    const host = document.getElementById('q-customer-search');
    if (host && host._typeahead) {
      host.dataset.value = String(created.id);
      host._typeahead.set(created.id, customerOptionLabel(created));
    }
    markClean();
    closeCustomerModal();
    const name = document.getElementById('q-customer-name');
    if (name) name.value = created.name || '';
    refreshCustomerOpen('q-customer-open', created.id, created);
    refreshQuoteCustomerDrive();
    status('Added customer ' + created.name);
  } finally {
    customerModalSaving = false;
    if (button) button.disabled = false;
  }
}

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && isEmbed() && window.parent && window.parent !== window) {
    const localRecord = document.getElementById('record-modal');
    const localCustomer = document.getElementById('customer-modal');
    const localSupplier = document.getElementById('supplier-modal');
    const localCreate = document.getElementById('create-modal');
    const localFlow = document.getElementById('flow-modal');
    const localWarn = document.getElementById('docket-warn-modal');
    const localFinished = document.getElementById('docket-finished-modal');
    const localOpen = [localRecord, localCustomer, localSupplier, localCreate, localFlow, localWarn, localFinished].some(el => el && !el.classList.contains('hidden'));
    if (!localOpen) {
      window.parent.postMessage({ type: 'aprp-close-view' }, window.location.origin);
      return;
    }
  }
  const customerModal = document.getElementById('customer-modal');
  const supplierModal = document.getElementById('supplier-modal');
  const recordModal = document.getElementById('record-modal');
  const viewModal = document.getElementById('view-modal');
  const convertModal = document.getElementById('convert-modal');
  const flowModal = document.getElementById('flow-modal');
  const warnModal = document.getElementById('docket-warn-modal');
  const finishedModal = document.getElementById('docket-finished-modal');
  const customerOpen = customerModal && !customerModal.classList.contains('hidden');
  const supplierOpen = supplierModal && !supplierModal.classList.contains('hidden');
  const recordOpen = recordModal && !recordModal.classList.contains('hidden');
  const viewOpen = viewModal && !viewModal.classList.contains('hidden');
  const convertOpen = convertModal && !convertModal.classList.contains('hidden');
  const flowOpen = flowModal && !flowModal.classList.contains('hidden');
  const warnOpen = warnModal && !warnModal.classList.contains('hidden');
  const finishedOpen = finishedModal && !finishedModal.classList.contains('hidden');
  const createModal = document.getElementById('create-modal');
  const createOpen = createModal && !createModal.classList.contains('hidden');
  if (!customerOpen && !supplierOpen && !recordOpen && !viewOpen && !convertOpen && !createOpen && !flowOpen && !warnOpen && !finishedOpen) return;
  if (event.key === 'Escape') {
    if (finishedOpen) closeDocketFinishedModal();
    else if (warnOpen) closeDocketWarnModal();
    else if (createOpen) closeCreateModal();
    else if (viewOpen) closeViewModal();
    else if (flowOpen) closeFlowModal();
    else if (convertOpen) closeConvertModal();
    else if (recordOpen) closeRecordModal();
    else {
      if (customerOpen) closeCustomerModal();
      if (supplierOpen) closeSupplierModal();
    }
  }
  if (event.key === 'Enter' && event.target.tagName === 'INPUT') {
    if (createOpen && event.target.closest('#create-modal')) {
      event.preventDefault();
      saveTypeaheadCreate();
      return;
    }
    if (customerOpen && event.target.closest('#customer-modal')) {
      event.preventDefault();
      saveCustomerFromModal();
    }
    if (supplierOpen && event.target.closest('#supplier-modal')) {
      event.preventDefault();
      saveSupplierFromModal();
    }
  }
});

function readQuoteEditor() {
  const quote = state.quote;
  if (!quote) return;
  const notes = document.getElementById('q-notes');
  if (notes) quote.notes = notes.value;
  const valid = document.getElementById('q-valid');
  if (valid) quote.valid_until = valid.value;
  const reference = document.getElementById('q-reference');
  if (reference) quote.reference = reference.value;
  const terms = document.getElementById('q-terms');
  if (terms) quote.delivery_terms = terms.value;
  const requested = document.getElementById('q-requested');
  if (requested) quote.requested_by = requested.value;
  const customer = document.getElementById('q-customer');
  if (customer) quote.customer_id = customer.value ? Number(customer.value) : '';
  (quote.lines || []).forEach((line, index) => {
    const qty = document.getElementById('ql-' + index + '-qty');
    const price = document.getElementById('ql-' + index + '-price');
    const name = document.getElementById('ql-' + index + '-name');
    const section = document.getElementById('ql-' + index + '-section');
    if (qty) line.quantity = Number(qty.value);
    if (name) line.name = name.value;
    if (section) line.section = section.value;
    if (price) {
      const next = Number(price.value);
      const shown = lineCost(line).unitPrice;
      if (Math.abs(next - Number(shown)) > 0.001) {
        line.pricing_mode = 'manual';
        line.unit_price = next;
      }
    }
  });
}

async function saveQuote() {
  readQuoteEditor();
  const quote = state.quote;
  if (!quote) return;
  if (!quote.customer_id) { status('Choose a customer before saving this quote.', true); return; }
  for (const line of quote.lines) {
    if (!String(line.name || '').trim()) { status('Each part line needs a name.', true); return; }
    if (!(Number(line.quantity) > 0)) { status('Each line needs a quantity greater than zero.', true); return; }
  }
  const payload = {
    customer_id: Number(quote.customer_id),
    notes: quote.notes || '',
    valid_until: quote.valid_until || '',
    reference: quote.reference || '',
    delivery_terms: quote.delivery_terms || '',
    requested_by: quote.requested_by || '',
    row_version: quote.row_version,
    lines: quote.lines.map(line => ({
      part_id: line.part_id || undefined,
      section: line.section || '',
      quantity: Number(line.quantity),
      pricing_mode: line.pricing_mode,
      markup_pct: line.markup_pct,
      margin_pct: line.margin_pct,
      unit_price: line.unit_price,
      part: partPayload(line, { includeCustomer: false }),
    })),
  };
  const saved = quote.id
    ? await api('/quotes/' + quote.id, { method: 'PUT', body: JSON.stringify(payload) })
    : await api('/quotes', { method: 'POST', body: JSON.stringify(payload) });
  await reloadRefs();
  state.quote = quoteStateFromServer(saved);
  renderQuote();
  loadQuotes();
  status('Saved ' + saved.quote_number + ' · ' + aud(saved.total) + '. Parts, BOMs and routings are stored for the next quote.');
}

async function onClick(event) {
  if (event.target.closest && event.target.closest('a')) return;
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  const prefix = button.dataset.prefix;
  const draft = prefix ? draftFor(prefix) : null;
  try {
    if (action === 'go-back') return goBack();
    if (action === 'save-typeahead-create') return saveTypeaheadCreate();
    if (action === 'save-material') return saveMaterialRecord();
    if (action === 'add-material-supplier' && state.materialDraft) {
      readMaterialDraft();
      state.materialDraft.suppliers.push(emptySupplierPrice());
      paintStockRecord();
      return;
    }
    if (action === 'remove-material-supplier' && state.materialDraft) {
      readMaterialDraft();
      state.materialDraft.suppliers.splice(Number(button.dataset.row), 1);
      paintStockRecord();
      return;
    }
    if (action === 'remove-po-line' && state.poDraft) {
      readPoLines();
      const line = state.poDraft.lines[Number(button.dataset.row)];
      if (line && Number(line.received) > 0) { status('Cannot delete a line that already has goods received.', true); return; }
      state.poDraft.lines.splice(Number(button.dataset.row), 1);
      renderPoLines();
      return;
    }
    if (action === 'copy-path') {
      const text = button.dataset.path || '';
      try {
        if (text && navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
        status(text ? 'Copied ' + text : 'Nothing to copy');
      } catch (err) {
        status(text || 'Nothing to copy');
      }
      return;
    }
    if (action === 'edit-customer') return navigate('#customer/' + button.dataset.id);
    if (action === 'edit-supplier') return navigate('#supplier/' + button.dataset.id);
    if (action === 'edit-part') return openPart(button.dataset.id);
    if (action === 'close-part') {
      if (state.recordModal) return closeRecordModal();
      return goBack();
    }
    if (action === 'edit-record') {
      const kind = button.dataset.kind || 'part';
      if (!button.dataset.id) {
        const lineDraft = draftFor(prefix);
        if (lineDraft) lineDraft.expanded = true;
        renderQuoteLines();
        const targetId = kind === 'bom' ? prefix + '-bom-heading' : kind === 'routing' ? prefix + '-routing-heading' : prefix + '-name';
        const target = document.getElementById(targetId);
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        status('This part is not saved yet. Edit it here, then save the quote.');
        return;
      }
      return openRecordEditor(kind, button.dataset.id);
    }
    if (action === 'save-part') return savePart();
    if (action === 'delete-part') return deleteCurrentPart();
    if (action === 'open-quote') return navigate('#quote/' + button.dataset.id);
    if (action === 'close-quote') return goBack();
    if (action === 'delete-quote') {
      const quote = (state.quote && String(state.quote.id) === String(button.dataset.id))
        ? state.quote
        : (state.quotes || []).find(row => String(row.id) === String(button.dataset.id));
      const customer = quote ? namedCustomer(quote.customer_id, quote) : { name: '' };
      if (!confirmDeleteRecord('quote', quote && quote.quote_number, customer.name || (quote && quote.customer_name))) return;
      await deleteRecord('/quotes/' + button.dataset.id, async () => {
        if (state.quote && String(state.quote.id) === String(button.dataset.id)) {
          state.quote = null;
          const editor = document.getElementById('quote-editor');
          editor.classList.add('hidden');
          editor.innerHTML = '';
        }
        status('Deleted quote ' + ((quote && quote.quote_number) || ''));
        navigate('#quotes');
        return loadQuotes();
      });
      return;
    }
    if (action === 'clear-part') return pickPart(prefix, '');
    if (action === 'save-quote') return saveQuote();
    if (action === 'convert-quote') return openConvertModal(button.dataset.another === '1');
    if (action === 'create-order-from-quote') return createOrderFromQuote();
    if (action === 'open-order') return navigate('#order/' + button.dataset.id);
    if (action === 'save-order') return saveOrderEditor();
    if (action === 'show-po-file') return showPoForm(button.dataset.prefix, null);
    if (action === 'cancel-po-file') {
      state.poEdit = null;
      const form = document.getElementById(button.dataset.prefix + '-form');
      if (form) form.classList.add('hidden');
      return;
    }
    if (action === 'save-po-file') return commitPoFile(button.dataset.prefix);
    if (action === 'edit-po-file') {
      const file = poBucket(button.dataset.prefix).find(row => String(row.id) === String(button.dataset.id));
      if (file) showPoForm(button.dataset.prefix, file);
      return;
    }
    if (action === 'remove-po-file') return removePoLink(button.dataset.prefix, button.dataset.id);
    if (action === 'release-works') { await openReleaseModal(); return; }
    if (action === 'create-docket') return openDocketModal();
    if (action === 'create-invoice') return openInvoiceModal({ kind: 'invoice', orderId: state.order && state.order.id });
    if (action === 'submit-flow') { await submitFlow(button.dataset.confirm === '1'); return; }
    if (action === 'docket-enter-finished') { openDocketFinishedQtyModal(); return; }
    if (action === 'docket-warn-back') { closeDocketWarnModal(); return; }
    if (action === 'docket-finished-save') { await saveDocketFinishedQty(); return; }
    if (action === 'docket-finished-cancel') { closeDocketFinishedModal(); return; }
    if (action === 'wo-op') { await toggleWorksOp(button.dataset.op, button.checked); return; }
    if (action === 'finish-works') { await finishWorks(); return; }
    if (action === 'save-works-finished-qty') { await saveWorksFinishedQty(); return; }
    if (action === 'reopen-works') { await reopenWorks(); return; }
    if (action === 'cancel-works') { await cancelWorks(); return; }
    if (action === 'docket-from-works' && state.worksOrder && state.worksOrder.order_id) {
      state.order = await api('/orders/' + state.worksOrder.order_id);
      return openDocketModal();
    }
    if (action === 'save-docket') { await saveDocket(); return; }
    if (action === 'invoice-docket') return openInvoiceModal({ kind: 'invoice', orderId: state.docket && state.docket.order_id, docketId: state.docket && state.docket.id });
    if (action === 'invoice-order-docket') { await createInvoiceFromOrderDocket(button.dataset.id); return; }
    if (action === 'save-invoice') { await saveInvoice(); return; }
    if (action === 'send-xero') { await sendInvoiceToXero(); return; }
    if (action === 'add-invoice-line' && state.invoice && !invoiceIsLocked(state.invoice)) {
      readInvoiceEditor();
      state.invoice.lines = state.invoice.lines || [];
      state.invoice.lines.push({ part_number: '', part_name: '', quantity: 1, unit: 'pcs', unit_price: 0, line_total: 0 });
      renderInvoiceDetail(state.invoice);
      return;
    }
    if (action === 'remove-invoice-line' && state.invoice && !invoiceIsLocked(state.invoice)) {
      readInvoiceEditor();
      state.invoice.lines.splice(Number(button.dataset.row), 1);
      renderInvoiceDetail(state.invoice);
      return;
    }
    if (action === 'save-po-terms') { await savePoTerms(); return; }
    if (action === 'receive-goods') return openReceiptModal(null);
    if (action === 'edit-receipt') {
      const receipt = ((state.poDocument && state.poDocument.receipts) || []).find(row => String(row.id) === String(button.dataset.id));
      if (receipt) {
        state.flow = { kind: 'receipt', id: receipt.id, row_version: receipt.row_version };
        openReceiptModal(receipt);
        if (state.flow) state.flow.row_version = receipt.row_version;
      }
      return;
    }
    if (action === 'delete-receipt') {
      const receipt = ((state.poDocument && state.poDocument.receipts) || []).find(row => String(row.id) === String(button.dataset.id));
      if (!confirmDeleteRecord('goods receipt', receipt && receipt.number, state.poDocument && state.poDocument.po_number)) return;
      await deleteRecord('/goods-receipts/' + button.dataset.id, async () => {
        status('Deleted goods receipt ' + ((receipt && receipt.number) || ''));
        await reloadPo();
      });
      return;
    }
    if (action === 'save-receipt') { await saveReceipt(); return; }
    if (action === 'create-bill') return openBillModal();
    if (action === 'save-bill') { await saveBill(); return; }
    if (action === 'send-bill-xero') { await sendBillToXero(button.dataset.id); return; }
    if (action === 'add-doc-link') {
      const host = document.getElementById('doc-links');
      if (host) host.insertAdjacentHTML('beforeend', docLinkFields([{ name: '', drive_url: '' }]).replace('<button type="button" class="btn-small" data-action="add-doc-link">+ Document link</button>', ''));
      return;
    }
    if (action === 'close-flow') { closeFlowModal(); return; }
    if (action === 'term-up' || action === 'term-down' || action === 'term-remove' || action === 'term-add') {
      editDeliveryTerms(action, button.dataset.index);
      return;
    }
    if (action === 'term-save') { await saveDeliveryTerms(); return; }
    if (action === 'print-doc') { await printDocument(button.dataset.kind); return; }
    if (action === 'save-pdf') { await downloadPdf(button.dataset.kind); return; }
    if (action === 'email-doc') {
      const popup = window.open('about:blank', '_blank');
      await emailDocument(button.dataset.kind, popup);
      return;
    }
    if (action === 'print-record') { window.print(); return; }
    if (action === 'close-order') return goBack();
    if (action === 'delete-order') {
      const order = state.order;
      if (!order || String(order.id) !== String(button.dataset.id)) return;
      const customer = namedCustomer(order.customer_id, order);
      if (!confirmDeleteRecord('sales order', order.order_number, customer.name || order.customer_name)) return;
      await deleteRecord('/orders/' + order.id, async () => {
        status('Deleted sales order ' + (order.order_number || ''));
        navigate('#orders');
      });
      return;
    }
    if (action === 'delete-works') {
      const wo = state.worksOrder;
      if (!wo || String(wo.id) !== String(button.dataset.id)) return;
      if (!confirmDeleteRecord('works order', wo.number, wo.part_number || wo.part_name)) return;
      await deleteRecord('/works-orders/' + wo.id, async () => {
        status('Deleted works order ' + (wo.number || ''));
        navigate('#works');
      });
      return;
    }
    if (action === 'delete-docket') {
      const docket = state.docket;
      if (!docket || String(docket.id) !== String(button.dataset.id)) return;
      if (docket.signed) {
        if (!isAdmin()) return;
        if (!confirm('This docket is signed. Deleting it removes the docket, its signature and photos, and puts the delivered quantity back into production on its works orders. This cannot be undone.')) return;
        await deleteRecord('/delivery-dockets/' + docket.id, async result => {
          const warning = result && result.warning;
          status(warning || ('Deleted delivery docket ' + (docket.number || '')), !!warning);
          if (docket.order_id) navigate('#order/' + docket.order_id);
          else navigate('#dockets');
        });
        return;
      }
      if (!confirmDeleteRecord('delivery docket', docket.number, docket.customer_name)) return;
      await deleteRecord('/delivery-dockets/' + docket.id, async () => {
        status('Deleted delivery docket ' + (docket.number || ''));
        navigate('#dockets');
      });
      return;
    }
    if (action === 'delete-invoice') {
      const invoice = state.invoice;
      if (!invoice || String(invoice.id) !== String(button.dataset.id)) return;
      if (!confirmDeleteRecord('invoice', invoice.invoice_number, invoice.customer_name)) return;
      await deleteRecord('/invoices/' + invoice.id, async () => {
        status('Deleted invoice ' + (invoice.invoice_number || ''));
        navigate('#invoices');
      });
      return;
    }
    if (action === 'delete-po') {
      const po = state.poDocument;
      if (!po || String(po.id) !== String(button.dataset.id)) return;
      if (!confirmDeleteRecord('purchase order', po.po_number, po.supplier)) return;
      await deleteRecord('/purchase-orders/' + po.id, async () => {
        status('Deleted purchase order ' + (po.po_number || ''));
        navigate('#procurement');
      });
      return;
    }
    if (action === 'delete-bill') {
      const bill = state.bill;
      if (!bill || String(bill.id) !== String(button.dataset.id)) return;
      if (!confirmDeleteRecord('supplier bill', bill.number, bill.supplier_invoice_number || bill.supplier)) return;
      await deleteRecord('/supplier-bills/' + bill.id, async () => {
        status('Deleted supplier bill ' + (bill.number || ''));
        navigate('#bills');
      });
      return;
    }
    if (action === 'delete-stock') {
      const item = state.materialDraft;
      if (!item || String(item.id) !== String(button.dataset.id)) return;
      if (!confirmDeleteRecord('material', item.sku, item.name)) return;
      await deleteRecord('/stock/' + item.id, async () => {
        status('Deleted material ' + (item.sku || item.name || ''));
        navigate('#stock');
      });
      return;
    }
    if (action === 'delete-mo') {
      const row = (state.manufacturingOrders || []).find(item => String(item.id) === String(button.dataset.id));
      if (!row) return;
      if (!confirmDeleteRecord('manufacturing order', row.mo_number, row.product)) return;
      await deleteRecord('/manufacturing-orders/' + row.id, async () => {
        status('Deleted manufacturing order ' + (row.mo_number || ''));
        navigate('#production');
      });
      return;
    }
    if (action === 'floor-filter') {
      state.worksBucket = button.dataset.bucket;
      return navigate('#works');
    }
    if (action === 'add-order-line' && state.order) {
      readOrderEditor();
      const line = emptyOrderLine();
      line.due_date = null;
      state.order.lines.push(line);
      return renderOrder();
    }
    if (action === 'remove-order-line' && state.order) {
      readOrderEditor();
      const line = state.order.lines[Number(button.dataset.row)];
      if (line && orderLineLocked(line)) return;
      state.order.lines.splice(Number(button.dataset.row), 1);
      if (!state.order.lines.length) state.order.lines.push(emptyOrderLine());
      return renderOrder();
    }
    if (action === 'add-quote-line') {
      readQuoteEditor();
      const line = emptyLine();
      line.editing = true;
      line.expanded = false;
      state.quote.lines.push(line);
      return renderQuoteLines();
    }
    if (action === 'edit-quote-line') {
      readQuoteEditor();
      const line = state.quote.lines[Number(button.dataset.row)];
      if (line) line.editing = true;
      return renderQuoteLines();
    }
    if (action === 'done-quote-line') {
      readQuoteEditor();
      const line = state.quote.lines[Number(button.dataset.row)];
      if (line) line.editing = false;
      return renderQuoteLines();
    }
    if (action === 'remove-quote-line') {
      readQuoteEditor();
      const index = Number(prefix.slice(3));
      state.quote.lines.splice(index, 1);
      if (!state.quote.lines.length) {
        const blank = emptyLine();
        blank.editing = true;
        state.quote.lines.push(blank);
      }
      return renderQuoteLines();
    }
    if (action === 'toggle-line' && draft) {
      draft.expanded = !draft.expanded;
      return renderQuoteLines();
    }
    if (action === 'add-bom' && draft) {
      draft.bomLines.push(emptyBom());
      return rerender(prefix);
    }
    if (action === 'remove-bom' && draft) {
      draft.bomLines.splice(Number(button.dataset.row), 1);
      return rerender(prefix);
    }
    if (action === 'add-routing' && draft) {
      draft.routingLines.push(emptyRouting());
      return rerender(prefix);
    }
    if (action === 'remove-routing' && draft) {
      draft.routingLines.splice(Number(button.dataset.row), 1);
      return rerender(prefix);
    }
    if (action === 'add-tier' && draft) {
      draft.selling_prices.push({ min_qty: '', price: '' });
      return rerender(prefix);
    }
    if (action === 'remove-tier' && draft) {
      draft.selling_prices.splice(Number(button.dataset.row), 1);
      if (!draft.selling_prices.length) draft.selling_prices.push({ min_qty: 0, price: '' });
      return rerender(prefix);
    }
    if (action === 'use-rate' && draft) {
      const row = draft.routingLines[Number(button.dataset.row)];
      if (!row) return;
      row.fixed_override = false;
      row.variable_override = false;
      refreshCosts(prefix);
      status('Cost is back on the workstation rate.');
      return;
    }
    if (action === 'toggle-laser' && draft) {
      const row = draft.routingLines[Number(button.dataset.row)];
      if (!row) return;
      row.laser_open = !row.laser_open;
      return rerender(prefix);
    }
    if (action === 'apply-laser' && draft) {
      const row = draft.routingLines[Number(button.dataset.row)];
      if (!row) return;
      const estimate = laserEstimate(row);
      row.cycle_min = estimate.cycleMin;
      row.fixed_cost = estimate.fixed;
      row.variable_cost = estimate.variable;
      row.fixed_override = true;
      row.variable_override = true;
      const cycle = document.getElementById(`${prefix}-rt-${button.dataset.row}-cycle`);
      if (cycle) cycle.value = estimate.cycleMin;
      refreshCosts(prefix);
      status('Applied AP Laser estimate. The operation cost is now a direct override, so you can edit it.');
      return;
    }
    if (action === 'use-tier' && draft) {
      const price = Costing.sellingPriceForQty(draft.selling_prices, Number(draft.quantity) || 0);
      if (price == null) { status('No selling price for this quantity.', true); return; }
      draft.pricing_mode = 'manual';
      draft.unit_price = price;
      refreshCosts(prefix);
      return;
    }
    if (action === 'add-drive-file' && draft) {
      if (!draft.part_id) { status('Save the part before adding a Drive link.', true); return; }
      const name = (document.getElementById(prefix + '-file-name').value || '').trim();
      const driveUrl = (document.getElementById(prefix + '-file-url').value || '').trim();
      if (!name || !driveUrl) { status('Enter a file name and a Google Drive URL.', true); return; }
      await api('/parts/' + draft.part_id + '/files', { method: 'POST', body: JSON.stringify({ name, drive_url: driveUrl }) });
      const fresh = await api('/parts/' + draft.part_id);
      draft.files = fresh.files || [];
      const list = document.getElementById(prefix + '-files');
      if (list) list.innerHTML = filesHtml(draft.files, prefix);
      document.getElementById(prefix + '-file-name').value = '';
      document.getElementById(prefix + '-file-url').value = '';
      status('Added Drive link ' + name);
      return;
    }
    if (action === 'remove-drive-file' && draft) {
      await api('/parts/' + draft.part_id + '/files/' + button.dataset.fileId, { method: 'DELETE' });
      draft.files = (draft.files || []).filter(file => String(file.id) !== String(button.dataset.fileId));
      const list = document.getElementById(prefix + '-files');
      if (list) list.innerHTML = filesHtml(draft.files, prefix);
      return;
    }
    if (action === 'save-group') return saveGroup(button.dataset.id);
    if (action === 'add-group') return addGroup();
  } catch (err) { status(err.message, true); }
}

document.addEventListener('input', onField);
document.addEventListener('change', onField);
document.addEventListener('click', onClick);
document.addEventListener('change', onUserPermissionChange);
document.addEventListener('click', onUserPermissionChange);
document.getElementById('user-role') && document.getElementById('user-role').addEventListener('change', async () => {
  await ensureAccessCatalog();
  userPermDraft = emptyPermDraft(document.getElementById('user-role').value);
  userPermReset = true;
  renderUserPermissions();
});

async function loadRates() {
  try {
    await loadRefs();
    document.querySelector('#rates-table tbody').innerHTML = state.rates.map(rate => `<tr><td>${esc(rate.name)}</td><td><input type="number" step="any" value="${esc(rate.value)}" id="rate-${rate.id}" style="width:100px"></td><td>${esc(rate.unit)}</td><td><button type="button" onclick="updateRate(${rate.id})">Save</button></td></tr>`).join('');
    if (typeof Lists !== 'undefined') Lists.attachStatic(document.getElementById('rates-table'), { module: 'rates', skipLast: 1, api: listApi(), onStatus: status });
    const company = await api('/company');
    state.company = company;
    const companyName = document.getElementById('company-name');
    const companyAbn = document.getElementById('company-abn');
    if (companyName) companyName.value = company.name || '';
    if (companyAbn) companyAbn.value = company.abn || '';
    const numbering = await api('/settings/quote-numbers');
    document.getElementById('quote-prefix').value = numbering.prefix;
    document.getElementById('quote-start').value = numbering.start;
    document.getElementById('quote-next').textContent = 'Next quote: ' + numbering.prefix + numbering.next;
    renderGroups();
  } catch (err) { status(err.message, true); }
}

async function saveQuoteNumbers() {
  try {
    const saved = await api('/settings/quote-numbers', {
      method: 'PUT',
      body: JSON.stringify({
        prefix: document.getElementById('quote-prefix').value,
        start: Number(document.getElementById('quote-start').value),
      }),
    });
    document.getElementById('quote-prefix').value = saved.prefix;
    document.getElementById('quote-start').value = saved.start;
    document.getElementById('quote-next').textContent = 'Next quote: ' + saved.prefix + saved.next;
    status('Quote numbers saved. Next is ' + saved.prefix + saved.next);
  } catch (err) { status(err.message, true); }
}

async function updateRate(id) {
  try {
    await api('/rates/' + id, { method: 'PUT', body: JSON.stringify({ value: parseFloat(document.getElementById('rate-' + id).value) }) });
    await reloadRefs();
    status('Rate updated');
  } catch (err) { status(err.message, true); }
}

function renderGroups() {
  const root = document.getElementById('groups-editor');
  if (!root) return;
  root.innerHTML = `<div class="table-scroll"><table class="dense"><thead><tr><th>Code</th><th>Name</th><th>Type</th><th>AUD / hour</th><th>AP Laser</th><th></th></tr></thead><tbody>${
    state.groups.map(group => `<tr>
      <td><input id="g-code-${group.id}" value="${esc(group.code)}"></td>
      <td><input id="g-name-${group.id}" value="${esc(group.name)}"></td>
      <td><select id="g-type-${group.id}"><option value="in-house" ${group.type === 'in-house' ? 'selected' : ''}>In-house</option><option value="subcontract" ${group.type === 'subcontract' ? 'selected' : ''}>Subcontract</option></select></td>
      <td><input id="g-rate-${group.id}" type="number" step="0.01" value="${esc(group.hourly_rate)}"></td>
      <td><input id="g-laser-${group.id}" type="checkbox" ${group.laser ? 'checked' : ''}></td>
      <td><button type="button" class="btn-small" data-action="save-group" data-id="${group.id}">Save</button></td>
    </tr>`).join('')
  }</tbody></table></div>
  <div class="form-box">
    <input id="g-new-code" placeholder="Code (blank = next WCT)">
    <input id="g-new-name" placeholder="Name">
    <select id="g-new-type"><option value="in-house">In-house</option><option value="subcontract">Subcontract</option></select>
    <input id="g-new-rate" type="number" step="0.01" value="0" placeholder="Hourly rate">
    <label class="check"><input id="g-new-laser" type="checkbox"> AP Laser workstation</label>
    <button type="button" data-action="add-group">Add workstation group</button>
  </div>`;
  const table = root.querySelector('table');
  if (table && typeof Lists !== 'undefined') Lists.attachStatic(table, { module: 'workstations', skipLast: 1, api: listApi(), onStatus: status });
}

async function saveGroup(id) {
  const group = await api('/workstation-groups/' + id, {
    method: 'PUT',
    body: JSON.stringify({
      code: document.getElementById('g-code-' + id).value,
      name: document.getElementById('g-name-' + id).value,
      type: document.getElementById('g-type-' + id).value,
      hourly_rate: Number(document.getElementById('g-rate-' + id).value) || 0,
      laser: document.getElementById('g-laser-' + id).checked,
    }),
  });
  const index = state.groups.findIndex(row => row.id === group.id);
  if (index >= 0) state.groups[index] = group;
  status('Saved ' + group.code + ' at ' + aud(group.hourly_rate) + '/h. Open routings pick this up immediately.');
  if (state.partDraft) refreshCosts('part');
  if (state.quote) state.quote.lines.forEach((_, line) => refreshCosts('ql-' + line));
}

async function addGroup() {
  const name = document.getElementById('g-new-name').value.trim();
  if (!name) { status('Workstation name is required.', true); return; }
  await api('/workstation-groups', {
    method: 'POST',
    body: JSON.stringify({
      code: document.getElementById('g-new-code').value.trim(),
      name,
      type: document.getElementById('g-new-type').value,
      hourly_rate: Number(document.getElementById('g-new-rate').value) || 0,
      laser: document.getElementById('g-new-laser').checked,
    }),
  });
  await reloadRefs();
  renderGroups();
  status('Workstation group added');
}

function formatDay(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-AU', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(date);
}

function emptySupplierPrice() {
  return { supplier_id: '', price: '', supplier_part_no: '', lead_time_days: '', moq: '', updated_at: '' };
}

function renderStockRecord(id) {
  const item = stockOf(id);
  const host = document.getElementById('stock-record');
  if (!host) return;
  if (!item) {
    host.classList.remove('hidden');
    setRecordMode('stock', true);
    host.innerHTML = `<div class="record-top">${backButtonHtml()}</div><p>Material not found.</p>`;
    return;
  }
  state.materialDraft = {
    id: item.id,
    name: item.name || '',
    sku: item.sku || '',
    on_hand: item.on_hand || 0,
    cost: item.cost || 0,
    unit: item.unit || 'pcs',
    location: item.location || 'Main',
    product_group_id: item.product_group_id || '',
    procured: !!item.procured,
    suppliers: (item.suppliers || []).map(row => ({
      supplier_id: row.supplier_id,
      price: row.price,
      supplier_part_no: row.supplier_part_no || '',
      lead_time_days: row.lead_time_days == null ? '' : row.lead_time_days,
      moq: row.moq == null ? '' : row.moq,
      updated_at: row.updated_at || '',
    })),
    created_by_name: item.created_by_name || '',
    updated_by_name: item.updated_by_name || '',
  };
  setRecordMode('stock', true);
  hideEl('add-stock-form');
  host.classList.remove('hidden');
  paintStockRecord();
}

function paintStockRecord() {
  const draft = state.materialDraft;
  const host = document.getElementById('stock-record');
  if (!draft || !host) return;
  const best = Costing.cheapestSupplier({ suppliers: draft.suppliers });
  const units = ['pcs', 'sht', 'kg', 'g', 'mm', 'm2'];
  const rows = draft.suppliers.map((row, index) => {
    const cheapest = best && Number(best.supplier_id) === Number(row.supplier_id) && row.price !== '' && row.price != null;
    const supplier = supplierById(row.supplier_id);
    return `<div class="supplier-row">
      <label>Supplier number<div>${supplier && supplier.number ? recordAnchor('supplier', supplier.id, supplier.number) : '—'}</div></label>
      <label>Supplier name<div>${supplier && supplier.name ? recordAnchor('supplier', supplier.id, supplier.name) : '—'}</div></label>
      <label>Supplier<div class="typeahead-host" id="mat-sup-${index}" data-search="supplier" data-row="${index}" data-field="material-supplier" data-value="${esc(row.supplier_id || '')}"></div></label>
      <label class="money">AUD / ${esc(draft.unit || 'unit')}<input id="mat-price-${index}" data-row="${index}" data-bind="price" type="number" step="0.001" value="${esc(row.price)}"></label>
      <label>Supplier part no<input id="mat-part-${index}" data-row="${index}" data-bind="supplier_part_no" value="${esc(row.supplier_part_no || '')}"></label>
      <label>Lead time (days)<input id="mat-lead-${index}" data-row="${index}" data-bind="lead_time_days" type="number" step="1" min="0" value="${esc(row.lead_time_days)}"></label>
      <label>Min order qty<input id="mat-moq-${index}" data-row="${index}" data-bind="moq" type="number" step="any" min="0" value="${esc(row.moq)}"></label>
      <div><span class="hint">Last updated</span><div>${row.updated_at ? esc(formatDay(row.updated_at)) : '—'}</div>${cheapest ? '<span class="tag cheapest">Cheapest</span>' : ''}</div>
      <button type="button" class="btn-small btn-danger" data-action="remove-material-supplier" data-row="${index}">Remove</button>
    </div>`;
  }).join('');
  host.innerHTML = `<div class="record-top">${backButtonHtml()}<h1>${esc(stockLabel(draft) || 'Material')}</h1></div>${auditNote(draft)}<h2>${recordAnchor('stock', draft.id, stockLabel(draft) || 'Material')}</h2>
    <div class="grid-2">
      <label class="field"><span>Name</span><input id="mat-name" value="${esc(draft.name)}"></label>
      <label class="field"><span>SKU</span><input id="mat-sku" value="${esc(draft.sku)}"></label>
      <label class="field"><span>On hand</span><input id="mat-qty" type="number" value="${esc(draft.on_hand)}"></label>
      <label class="field money"><span>Unit cost</span><input id="mat-cost" type="number" step="0.001" value="${esc(draft.cost)}"></label>
      <label class="field"><span>Unit</span><select id="mat-unit">${units.map(unit => `<option value="${unit}" ${draft.unit === unit ? 'selected' : ''}>${unit}</option>`).join('')}</select></label>
      <label class="field"><span>Location</span><input id="mat-location" value="${esc(draft.location)}"></label>
      <label class="field"><span>Product group</span><div id="mat-group-search" class="typeahead-host" data-search="product-group" data-hidden-id="mat-group" data-value="${esc(draft.product_group_id || '')}"></div></label>
    </div>
    <p class="hint">Unit cost is used on a BOM until this material has supplier prices. Then the lowest supplier price is used.</p>
    <label class="check"><input id="mat-procured" type="checkbox" ${draft.procured ? 'checked' : ''}> Procured</label>
    <div id="mat-suppliers" class="${draft.procured ? '' : 'hidden'}">
      <h2>Suppliers</h2>
      <p class="hint">Each price is AUD per ${esc(draft.unit || 'unit')}. The cheapest row is marked. Equal prices keep the shorter lead time.</p>
      ${rows || '<p class="hint">No suppliers yet.</p>'}
      <button type="button" class="btn-small" data-action="add-material-supplier">+ Supplier</button>
    </div>
    <p id="mat-error" class="error"></p>
    <button type="button" data-action="save-material">Save material</button>
    ${deleteButtonHtml('delete-stock', draft.id)}`;
  bindRecordSearches(host);
  const procured = document.getElementById('mat-procured');
  if (procured) procured.addEventListener('change', () => {
    state.materialDraft.procured = procured.checked;
    const section = document.getElementById('mat-suppliers');
    if (section) section.classList.toggle('hidden', !procured.checked);
  });
}

function readMaterialDraft() {
  const draft = state.materialDraft;
  if (!draft) return null;
  draft.name = document.getElementById('mat-name').value;
  draft.sku = document.getElementById('mat-sku').value;
  draft.on_hand = document.getElementById('mat-qty').value;
  draft.cost = document.getElementById('mat-cost').value;
  draft.unit = document.getElementById('mat-unit').value;
  draft.location = document.getElementById('mat-location').value;
  draft.procured = document.getElementById('mat-procured').checked;
  const group = document.getElementById('mat-group');
  draft.product_group_id = group && group.value ? Number(group.value) : null;
  draft.suppliers.forEach((row, index) => {
    const price = document.getElementById('mat-price-' + index);
    const part = document.getElementById('mat-part-' + index);
    const lead = document.getElementById('mat-lead-' + index);
    const moq = document.getElementById('mat-moq-' + index);
    if (price) row.price = price.value;
    if (part) row.supplier_part_no = part.value;
    if (lead) row.lead_time_days = lead.value;
    if (moq) row.moq = moq.value;
  });
  return draft;
}

async function saveMaterialRecord() {
  const draft = readMaterialDraft();
  if (!draft) return;
  if (!String(draft.name || '').trim()) { status('Stock name is required.', true); return; }
  const suppliers = draft.suppliers.filter(row => row.supplier_id).map(row => ({
    supplier_id: Number(row.supplier_id),
    price: row.price === '' ? null : Number(row.price),
    supplier_part_no: row.supplier_part_no || '',
    lead_time_days: row.lead_time_days === '' ? null : Number(row.lead_time_days),
    moq: row.moq === '' ? null : Number(row.moq),
  }));
  if (suppliers.some(row => !Number.isFinite(row.price) || row.price < 0)) {
    status('Each supplier needs a price.', true);
    return;
  }
  try {
    const saved = await api('/stock/' + draft.id, {
      method: 'PUT',
      body: JSON.stringify({
        name: draft.name,
        sku: draft.sku,
        on_hand: Number(draft.on_hand) || 0,
        cost: Number(draft.cost) || 0,
        unit: draft.unit,
        location: draft.location,
        product_group_id: draft.product_group_id,
        procured: draft.procured,
        suppliers,
      }),
    });
    const index = state.stock.findIndex(row => row.id === saved.id);
    if (index >= 0) state.stock[index] = saved;
    else state.stock.push(saved);
    if (isEmbed() && window.parent && window.parent !== window) {
      window.parent.postMessage({ type: 'aprp-stock-saved', stock: saved }, window.location.origin);
    }
    renderStockRecord(saved.id);
    status('Saved ' + stockLabel(saved));
  } catch (err) {
    const slot = document.getElementById('mat-error');
    if (slot) slot.textContent = err.message;
    else status(err.message, true);
  }
}

async function loadStock() {
  try {
    const [, views, groupViews] = await Promise.all([loadRefs(), listViews('stock'), listViews('product-groups')]);
    mountRows(document.getElementById('stock-table'), 'stock', [
      { key: 'name', label: 'Item', value: row => row.name || '', html: row => recordAnchor('stock', row.id, row.name || '') + (row.procured ? ' <span class="tag">Procured</span>' : '') },
      { key: 'sku', label: 'SKU', value: row => row.sku || '', html: row => recordAnchor('stock', row.id, row.sku || '') },
      { key: 'group', label: 'Group', value: row => row.product_group_code ? row.product_group_code + ' ' + (row.product_group_name || '') : '' },
      { key: 'cost', label: 'Unit cost', type: 'number', value: row => { const priced = Costing.materialUnitCost(row); return listMoney(priced.unitCost) + (priced.source === 'supplier' ? ' lowest supplier' : ''); }, sortValue: row => Costing.materialUnitCost(row).unitCost },
      { key: 'on_hand', label: 'On hand', type: 'number', value: row => row.on_hand, sortValue: row => Number(row.on_hand) || 0 },
      { key: 'location', label: 'Location', value: row => row.location || '' },
      { key: 'created', label: 'Created', type: 'date', value: row => formatDateAU(row.created_at), sortValue: row => row.created_at || '' },
    ], state.stock, row => '#stock/' + row.id, views);
    const groups = document.getElementById('product-groups');
    if (groups) {
      groups.innerHTML = '<table id="product-groups-table"></table>';
      mountRows(document.getElementById('product-groups-table'), 'product-groups', [
        { key: 'code', label: 'Code', value: row => row.code || '' },
        { key: 'name', label: 'Name', value: row => row.name || '' },
      ], state.productGroups, null, groupViews);
    }
  } catch (err) { status(err.message, true); }
}

function closeAddStock() {
  hideEl('add-stock-form');
  setRecordMode('stock', false);
  markClean();
}

function showAddStock() {
  state.editingStockId = null;
  setRecordMode('stock', true);
  hideEl('stock-record');
  document.getElementById('add-stock-form').classList.remove('hidden');
  const host = document.getElementById('s-group-search');
  if (host) host.dataset.value = '';
  bindRecordSearches(document.getElementById('add-stock-form'));
}

function editStock(id) {
  if (isEmbed()) return renderStockRecord(id);
  navigate('#stock/' + id);
}

async function addStock() {
  try {
    const payload = {
      name: document.getElementById('s-name').value,
      sku: document.getElementById('s-sku').value,
      on_hand: +document.getElementById('s-qty').value || 0,
      cost: +document.getElementById('s-cost').value || 0,
      unit: document.getElementById('s-unit').value,
      location: document.getElementById('s-location').value,
      product_group_id: document.getElementById('s-group').value || null,
    };
    if (state.editingStockId) await api('/stock/' + state.editingStockId, { method: 'PUT', body: JSON.stringify(payload) });
    else await api('/stock', { method: 'POST', body: JSON.stringify(payload) });
    state.editingStockId = null;
    closeAddStock();
    await reloadRefs();
    loadStock();
  } catch (err) { status(err.message, true); }
}

async function addProductGroup() {
  try {
    const name = document.getElementById('pg-name').value.trim();
    if (!name) { status('Product group name is required.', true); return; }
    await api('/product-groups', { method: 'POST', body: JSON.stringify({ code: document.getElementById('pg-code').value.trim(), name }) });
    document.getElementById('pg-code').value = '';
    document.getElementById('pg-name').value = '';
    await reloadRefs();
    loadStock();
  } catch (err) { status(err.message, true); }
}

async function loadOrders() {
  const list = await loadDocumentList('orders');
  state.orders = list.rows;
  mountDocumentList(document.getElementById('orders-table'), 'orders', DocumentLists.orderSets(listHelpers()), list.shown, row => '#order/' + row.id, list.mode, list.views);
}

function emptyOrderLine() {
  return { part_id: null, part_number: '', part_name: '', quantity: 1, unit_price: 0, line_total: 0, due_date: null };
}

function showNewOrder() {
  navigate('#order/new');
}

async function openNewOrder() {
  if (!canEdit('orders')) return showSection('orders');
  revealSection('orders');
  setRecordMode('orders', true);
  await ensureDeliveryTerms();
  const reuse = newDraftKeep.order && state.order && !state.order.id;
  newDraftKeep.order = false;
  if (!reuse) {
    const first = emptyOrderLine();
    state.order = { id: null, customer_id: '', due_date: '', customer_po: '', notes: '', lines: [first], po_files: [] };
  }
  document.getElementById('order-editor').classList.remove('hidden');
  renderOrder();
}

async function openOrder(id) {
  revealSection('orders');
  setRecordMode('orders', true);
  await loadRefs();
  await ensureDeliveryTerms();
  const editor = document.getElementById('order-editor');
  const keepEdits = state.order && String(state.order.id) === String(id) && editor && !editor.classList.contains('hidden') && (location.hash || '') === '#order/' + id;
  if (!keepEdits) {
    state.order = await api('/orders/' + id);
  } else {
    await loadRefs();
    (state.order.lines || []).forEach(line => {
      const part = (state.parts || []).find(row => row.id === Number(line.part_id));
      if (!part) return;
      line.part_number = part.number || line.part_number;
      line.part_name = part.name || line.part_name;
    });
  }
  if (!state.order.lines || !state.order.lines.length) state.order.lines = [emptyOrderLine()];
  document.getElementById('order-editor').classList.remove('hidden');
  renderOrder();
  document.getElementById('order-editor').scrollIntoView({ block: 'start' });
}

function orderLineAmount(line) {
  return Costing.round2((Number(line.quantity) || 0) * (Number(line.unit_price) || 0));
}

function renderOrder() {
  const order = state.order;
  const root = document.getElementById('order-editor');
  if (!order || !root) return;
  root.classList.remove('hidden');
  const customer = namedCustomer(order.customer_id, order);
  const floor = !canEdit('orders') || hideMoney();
  const money = !hideMoney();
  const lines = (order.lines || []).map((line, index) => {
    const total = orderLineAmount(line);
    const locked = orderLineLocked(line);
    const adminQtyPrice = locked && isAdmin() && !floor;
    const qtyPriceLocked = locked && !adminQtyPrice;
    const due = orderLineDue(line, order);
    const inherit = !line.due_date || line.due_date === order.due_date;
    if (floor) {
      return `<tr>
        <td>${orderProductCell(line)}</td>
        <td>${esc(line.quantity)}</td>
        ${money ? `<td class="right">${aud(line.unit_price || 0)}</td><td class="right line-total">${aud(total)}</td>` : `<td>${esc(line.delivered || 0)}</td>`}
        <td>${esc(formatDateAU(due) || '—')}</td>
        ${order.id ? `<td>${lineWorksHtml(order, line)}</td>` : ''}
      </tr>`;
    }
    const product = locked || line.part_id
      ? orderProductCell(line)
      : `<div class="typeahead-host" data-search="part" data-split="name" data-hidden-id="ol-${index}-part" data-row="${index}" data-field="order-part" data-value="${esc(line.part_id || '')}"></div>`;
    const qty = qtyPriceLocked
      ? esc(line.quantity)
      : `<input id="ol-${index}-qty" class="ol-qty" data-row="${index}" type="number" step="any" min="0" value="${esc(line.quantity)}">`;
    const price = !money ? '' : (qtyPriceLocked
      ? `<td class="right">${aud(line.unit_price || 0)}</td><td class="right line-total">${aud(total)}</td>`
      : `<td><input id="ol-${index}-price" class="ol-price" data-row="${index}" type="number" step="0.01" value="${esc(line.unit_price)}"></td><td class="right line-total" id="ol-${index}-total">${aud(total)}</td>`);
    const dueCell = locked
      ? esc(formatDateAU(due) || '—')
      : `<input id="ol-${index}-due" class="ol-due" data-row="${index}" data-line-due="1" data-inherit="${inherit ? '1' : '0'}" type="date" value="${esc(due)}">`;
    const remove = locked ? '' : `<button type="button" class="btn-small btn-danger" data-action="remove-order-line" data-row="${index}">Remove</button>`;
    return `<tr>
      <td>${product}</td>
      <td class="${qtyPriceLocked ? 'right' : ''}">${qty}</td>
      ${price}
      <td>${dueCell}</td>
      ${order.id ? `<td>${lineWorksHtml(order, line)}</td>` : ''}
      <td class="row-actions">${remove}</td>
    </tr>`;
  }).join('');
  const quoteLink = canView('quotes') && order.quote_id
    ? `<p class="hint">Quote ${recordAnchor('quote', order.quote_id, order.quote_number || 'Quote')}</p>`
    : '';
  const worksHead = order.id ? '<th>Works orders</th>' : '';
  const lineHead = floor
    ? (money
      ? '<th>Product</th><th class="right">Qty</th><th class="right">Unit price</th><th class="right line-total">Line total (ex GST)</th><th>Due date</th>' + worksHead
      : '<th>Product</th><th class="right">Qty</th><th class="right">Delivered</th><th>Due date</th>' + worksHead)
    : (money
      ? '<th>Product</th><th class="right">Qty</th><th class="right">Unit price</th><th class="right line-total">Line total (ex GST)</th><th>Due date</th>' + worksHead + '<th></th>'
      : '<th>Product</th><th class="right">Qty</th><th>Due date</th>' + worksHead + '<th></th>');
  const customerFields = floor
    ? `<label class="field"><span>Customer number</span><input readonly value="${esc(order.customer_number || '')}"></label>
      <label class="field"><span>Customer name</span><input readonly value="${esc(order.customer_name || customer.name || '')}"><p id="ord-customer-open" class="customer-open">${customerOpenHtml(order.customer_id, { number: order.customer_number || customer.number, name: order.customer_name || customer.name })}</p></label>
      <label class="field"><span>Due date</span><input readonly value="${esc(formatDateAU(order.due_date) || '')}"></label>
      <label class="field"><span>Customer PO</span><input readonly value="${esc(order.customer_po || '')}"></label>`
    : `<label class="field"><span>Customer number</span><div id="ord-customer-search" class="typeahead-host" data-search="customer" data-hidden-id="ord-customer" data-split="name" data-value="${esc(order.customer_id || '')}"></div></label>
      <label class="field"><span>Customer name</span><input id="ord-customer-name" readonly value="${esc(customer.name)}"></label>
      <label class="field"><span>Due date</span><input id="ord-due" type="date" value="${esc(order.due_date || '')}"></label>
      <label class="field"><span>Customer PO</span><input id="ord-po" value="${esc(order.customer_po || '')}" placeholder="Customer PO number"></label>
      <p id="ord-customer-open" class="customer-open span-2">${customerOpenHtml(order.customer_id, customer)}</p>`;
  root.innerHTML = `<div class="editor">
    <div class="record-top">
      ${backButtonHtml('close-order')}
      <h1>${order.order_number ? esc(order.order_number) : 'New order'}</h1>
      ${statusPillHtml(order.status || 'confirmed')}
      <span class="record-spacer"></span>
      ${floor ? '' : '<button type="button" class="btn-primary" data-action="save-order">Save order</button>'}
      ${order.id && !floor ? docActions('order') : ''}
      ${order.id && !floor ? deleteButtonHtml('delete-order', order.id) : ''}
    </div>
    <div class="record-sub">
      ${quoteLink || '<span></span>'}
      <span class="record-spacer"></span>
      ${order.id && !floor ? releaseWorksButtonHtml(order) : ''}
    </div>
    ${auditNote(order)}
    <div class="record-card">
      <div class="order-details field-grid">
        ${customerFields}
        <label class="field"><span>Created</span><input readonly value="${esc(formatDateAU(order.created_at) || 'Today')}"></label>
        <label class="field span-2"><span>Shipping address</span>${floor ? `<textarea readonly>${esc(order.shipping_address || order.customer_address || '')}</textarea>` : `<textarea id="ord-ship">${esc(order.shipping_address || order.customer_address || '')}</textarea>`}</label>
        <label class="field"><span>Delivery terms</span>${floor ? `<input readonly value="${esc(order.delivery_terms || '')}">` : termsSelect('ord-terms', order.delivery_terms)}</label>
        <label class="field span-2"><span>Notes</span><input id="ord-notes" ${floor ? 'readonly' : ''} value="${esc(order.notes || '')}" placeholder="Notes"></label>
      </div>
      ${hideMoney() ? '' : poAttachSection('po', order.po_files)}
    </div>
    <div class="record-card">
      <h3>Items</h3>
      <div class="table-scroll"><table class="dense order-lines-table"><thead><tr>${lineHead}</tr></thead><tbody>${lines}</tbody></table></div>
      ${floor ? '' : '<button type="button" class="btn-secondary" data-action="add-order-line">+ Add line</button>'}
      <div id="order-totals"></div>
    </div>
    ${orderInvoicesSection(order)}
    ${orderDeliveriesSection(order)}
  </div>`;
  if (money) paintMoneyTotals('order-totals', (order.lines || []).map(orderLineAmount));
  bindRecordSearches(root);
  bindOrderLineEditors(root);
}

function readOrderEditor() {
  const order = state.order;
  if (!order) return;
  const customer = document.getElementById('ord-customer');
  if (customer) order.customer_id = customer.value ? Number(customer.value) : order.customer_id;
  const due = document.getElementById('ord-due');
  if (due) order.due_date = due.value;
  const po = document.getElementById('ord-po');
  if (po) order.customer_po = po.value;
  const notes = document.getElementById('ord-notes');
  if (notes) order.notes = notes.value;
  const ship = document.getElementById('ord-ship');
  if (ship) order.shipping_address = ship.value;
  const terms = document.getElementById('ord-terms');
  if (terms) order.delivery_terms = terms.value;
  (order.lines || []).forEach((line, index) => {
    const part = document.getElementById('ol-' + index + '-part');
    const qty = document.getElementById('ol-' + index + '-qty');
    const price = document.getElementById('ol-' + index + '-price');
    const dueDate = document.getElementById('ol-' + index + '-due');
    if (part) line.part_id = part.value ? Number(part.value) : null;
    if (qty) line.quantity = Number(qty.value);
    if (price) line.unit_price = Number(price.value) || 0;
    if (dueDate) line.due_date = (!dueDate.value || dueDate.value === order.due_date) ? null : dueDate.value;
    line.line_total = orderLineAmount(line);
  });
}

function bindOrderLineEditors(root) {
  if (!root) return;
  const main = document.getElementById('ord-due');
  root.querySelectorAll('.ol-qty, .ol-price').forEach(input => {
    input.addEventListener('input', () => refreshOrderLineTotals());
  });
  root.querySelectorAll('[data-line-due]').forEach(input => {
    input.addEventListener('change', () => {
      const header = main ? main.value : '';
      input.dataset.inherit = (!input.value || input.value === header) ? '1' : '0';
    });
  });
  if (main) {
    main.addEventListener('change', () => {
      root.querySelectorAll('[data-line-due]').forEach(input => {
        if (input.dataset.inherit === '1') input.value = main.value;
      });
    });
  }
}

function refreshOrderLineTotals() {
  const order = state.order;
  if (!order) return;
  readOrderEditor();
  (order.lines || []).forEach((line, index) => {
    const cell = document.getElementById('ol-' + index + '-total');
    if (cell) cell.textContent = aud(orderLineAmount(line));
  });
  if (!hideMoney()) paintMoneyTotals('order-totals', (order.lines || []).map(orderLineAmount));
}

async function saveOrderEditor() {
  readOrderEditor();
  const order = state.order;
  const payload = {
    customer_id: order.customer_id,
    due_date: order.due_date,
    customer_po: order.customer_po,
    shipping_address: order.shipping_address || '',
    delivery_terms: order.delivery_terms || '',
    notes: order.notes,
    quote_id: order.quote_id,
    row_version: order.row_version,
    po_files: poFilesForSubmit('po'),
    lines: order.lines.map(line => ({
      id: line.id || undefined,
      part_id: line.part_id,
      quantity: line.quantity,
      unit_price: hideMoney() ? undefined : line.unit_price,
      quote_item_id: line.quote_item_id,
      due_date: line.due_date || null,
    })),
  };
  const saved = order.id
    ? await api('/orders/' + order.id, { method: 'PUT', body: JSON.stringify(payload) })
    : await api('/orders', { method: 'POST', body: JSON.stringify(payload) });
  state.order = saved;
  renderOrder();
  loadOrders();
  status('Saved ' + saved.order_number + ' · ' + aud(saved.total));
}

function closeConvertModal() {
  const modal = document.getElementById('convert-modal');
  if (modal) modal.classList.add('hidden');
  syncPageView();
}

async function openConvertModal(another) {
  const quote = state.quote;
  await ensureDeliveryTerms();
  if (!quote || !quote.id) { status('Save the quote before converting it to an order.', true); return; }
  if (quote.lines.some(line => line.part_id && !line.quote_item_id)) {
    status('Save the quote before converting it to an order.', true);
    return;
  }
  state.convertAnother = !!another;
  state.convertPoFiles = [];
  state.poEdit = null;
  const rows = quote.lines.map((line, index) => {
    if (!line.part_id) return '';
    const label = ((line.number || '') + ' ' + (line.name || '')).trim();
    const price = Number(line.unit_price) || 0;
    return `<tr data-index="${index}">
      <td><input type="checkbox" checked></td>
      <td>${recordAnchor('part', line.part_id, label)}</td>
      <td><input class="conv-qty" type="number" step="any" min="0" value="${esc(line.quantity)}"></td>
      <td><input class="conv-price" type="number" step="0.01" value="${esc(price)}"></td>
      <td>${aud((Number(line.quantity) || 0) * price)}</td>
    </tr>`;
  }).join('');
  document.getElementById('convert-body').innerHTML = `
    <p class="hint">Tick the lines to copy. The unit price is the quote sell price. Line total is quantity times that price. Saving accepts the quote.</p>
    <div class="table-scroll"><table class="dense"><thead><tr><th></th><th>Part</th><th>Quantity</th><th>Unit price AUD</th><th>Line total</th></tr></thead><tbody>${rows}</tbody></table></div>
    <div class="inline-row">
      <label class="field"><span>Due date</span><input id="conv-due" type="date"></label>
      <label class="field"><span>Customer PO</span><input id="conv-po" placeholder="Customer PO number"></label>
      <label class="field"><span>Delivery terms</span>${termsSelect('conv-terms', quote.delivery_terms)}</label>
    </div>
    ${hideMoney() ? '' : poAttachSection('cpo', state.convertPoFiles)}
    <label class="field"><span>Notes</span><input id="conv-notes" value="${esc(quote.notes || '')}"></label>
    <button type="button" data-action="create-order-from-quote">Create order</button>`;
  document.getElementById('convert-modal').classList.remove('hidden');
  syncPageView();
  history.pushState({ faber: 'convert' }, '', location.href);
}

async function createOrderFromQuote() {
  const quote = state.quote;
  const lines = [];
  document.querySelectorAll('#convert-lines tr[data-index], #convert-body tr[data-index]').forEach(row => {
    const source = quote.lines[Number(row.dataset.index)];
    if (!row.querySelector('input[type="checkbox"]').checked) return;
    lines.push({
      include: true,
      quote_item_id: source.quote_item_id,
      part_id: source.part_id,
      quantity: Number(row.querySelector('.conv-qty').value),
      unit_price: Number(row.querySelector('.conv-price').value),
    });
  });
  const order = await api('/quotes/' + quote.id + '/convert', {
    method: 'POST',
    body: JSON.stringify({
      another: !!state.convertAnother,
      due_date: document.getElementById('conv-due').value,
      customer_po: document.getElementById('conv-po').value,
      delivery_terms: document.getElementById('conv-terms') ? document.getElementById('conv-terms').value : (quote.delivery_terms || ''),
      notes: document.getElementById('conv-notes').value,
      po_files: poFilesForSubmit('cpo'),
      lines,
    }),
  });
  closeConvertModal();
  const saved = await api('/quotes/' + quote.id);
  state.quote = quoteStateFromServer(saved);
  renderQuote();
  loadQuotes();
  status('Created order ' + order.order_number + '. The quote is accepted.');
}

async function loadInvoices() {
  const [rows, views] = await Promise.all([api('/invoices'), listViews('invoices')]);
  state.invoices = rows;
  mountRows(document.getElementById('invoices-table'), 'invoices', [
    { key: 'number', label: 'Invoice', value: row => row.invoice_number || '', html: row => recordAnchor('invoice', row.id, row.invoice_number || '') },
    { key: 'order', label: 'SO number', value: row => row.order_number || '', html: row => row.order_id ? recordAnchor('order', row.order_id, row.order_number || '') : esc(row.order_number || '') },
    { key: 'dockets', label: 'Docket', value: row => (row.docket_numbers && row.docket_numbers.length) ? row.docket_numbers.join(', ') : 'Not delivered', html: row => invoiceDocketLinks(row) },
    { key: 'customer_number', label: 'Customer number', value: row => row.customer_number || '', html: row => customerPageLink(row.customer_id, row.customer_number) },
    { key: 'customer_name', label: 'Customer name', value: row => row.customer_name || '', html: row => customerPageLink(row.customer_id, row.customer_name) },
    { key: 'part_number', label: 'Part number', value: row => (row.lines || []).map(line => line.part_number || '').filter(Boolean).join(', '), html: row => lineFieldLinks(row.lines, 'part_number') },
    { key: 'description', label: 'Description', value: row => (row.lines || []).map(line => line.part_name || '').filter(Boolean).join(', '), html: row => lineFieldLinks(row.lines, 'part_name') },
    { key: 'status', label: 'Status', type: 'status', value: row => statusLabel(row.status) },
    { key: 'xero', label: 'Xero', value: row => xeroStatusText(row) },
    { key: 'subtotal', label: 'Subtotal', type: 'number', value: row => listMoney(row.subtotal || 0), sortValue: row => Number(row.subtotal) || 0 },
    { key: 'gst', label: 'GST', type: 'number', value: row => listMoney(row.gst || 0), sortValue: row => Number(row.gst) || 0 },
    { key: 'total', label: 'Total', type: 'number', value: row => listMoney(row.total || 0), sortValue: row => Number(row.total) || 0 },
    { key: 'invoice_date', label: 'Invoice date', type: 'date', value: row => formatDateAU(row.invoice_date), sortValue: row => row.invoice_date || '' },
    { key: 'due', label: 'Due', type: 'date', value: row => formatDateAU(row.due_date), sortValue: row => row.due_date || '' },
    { key: 'created', label: 'Created', type: 'date', value: row => formatDateAU(row.created_at), sortValue: row => row.created_at || '' },
  ], rows, row => '#invoice/' + row.id, views);
}

function renderInvoiceDetail(row) {
  const root = document.getElementById('invoice-detail');
  if (!root || !row) return;
  state.invoice = row;
  setRecordMode('invoices', true);
  hideEl('add-invoice-form');
  root.classList.remove('hidden');
  root.innerHTML = invoiceSheet(row);
  root.scrollIntoView({ block: 'start' });
}

function closeAddInvoice() {
  hideEl('add-invoice-form');
  setRecordMode('invoices', false);
  markClean();
}

function showAddInvoice() {
  setRecordMode('invoices', true);
  hideEl('invoice-detail');
  document.getElementById('add-invoice-form').classList.remove('hidden');
  const host = document.getElementById('i-customer-search');
  if (host) {
    host.dataset.value = '';
    if (host._typeahead) host._typeahead.set('', '');
  }
  const total = document.getElementById('i-total');
  const due = document.getElementById('i-due');
  if (total) total.value = '';
  if (due) due.value = '';
  refreshCustomerOpen('i-customer-open', '', null);
  bindRecordSearches(document.getElementById('add-invoice-form'));
}

async function addInvoice() {
  await api('/invoices', { method: 'POST', body: JSON.stringify({ customer_id: +document.getElementById('i-customer').value, total: +document.getElementById('i-total').value || 0, due_date: document.getElementById('i-due').value }) });
  closeAddInvoice();
  loadInvoices();
}

async function loadSuppliers() {
  const [rows, views] = await Promise.all([api('/suppliers'), listViews('suppliers')]);
  state.suppliers = rows.slice();
  mountRows(document.getElementById('suppliers-table'), 'suppliers', [
    { key: 'number', label: 'Number', value: row => row.number || '', html: row => supplierPageLink(row.id, row.number) },
    { key: 'name', label: 'Name', value: row => row.name || '', html: row => supplierPageLink(row.id, row.name) },
    { key: 'contact', label: 'Contact', value: row => row.contact || '' },
    { key: 'company', label: 'Company', value: row => row.company || '' },
    { key: 'phone', label: 'Phone', value: row => row.phone || '' },
    { key: 'default_lead_time_days', label: 'Default lead time (days)', type: 'number', value: row => row.default_lead_time_days == null ? '' : row.default_lead_time_days, sortValue: row => row.default_lead_time_days == null ? -1 : Number(row.default_lead_time_days) },
    { key: 'created', label: 'Created', type: 'date', value: row => formatDateAU(row.created_at), sortValue: row => row.created_at || '' },
  ], state.suppliers, row => '#supplier/' + row.id, views);
}

async function fillNextSupplierNumber(inputId) {
  const input = document.getElementById(inputId);
  if (!input) return;
  try {
    const next = await api('/suppliers/next-number');
    if (!input.value) input.value = next.number || '';
  } catch (err) { /* the number can still be typed */ }
}

function readSupplierExtras(prefix, data) {
  const number = document.getElementById(prefix + '-number');
  const lead = document.getElementById(prefix + '-default_lead_time_days');
  const terms = document.getElementById(prefix + '-payment_terms_days');
  if (number) data.number = number.value;
  if (lead) data.default_lead_time_days = lead.value;
  if (terms) data.payment_terms_days = terms.value;
  return data;
}

function fillSupplierExtras(prefix, row) {
  const number = document.getElementById(prefix + '-number');
  const lead = document.getElementById(prefix + '-default_lead_time_days');
  if (number) number.value = row && row.number ? row.number : '';
  if (lead) lead.value = row && row.default_lead_time_days != null ? row.default_lead_time_days : '';
}

async function showAddSupplier() {
  setRecordMode('suppliers', true);
  state.editingSupplierId = null;
  document.getElementById('add-supplier-form').classList.remove('hidden');
  document.getElementById('sup-form-title').textContent = 'New supplier';
  fillPartyForm('sup', null);
  fillSupplierExtras('sup', null);
  const terms = document.getElementById('sup-payment_terms_days');
  if (terms) terms.value = '';
  syncPartyDeleteButton('sup-delete', false);
  await fillNextSupplierNumber('sup-number');
  document.getElementById('sup-name').focus();
}

function cancelSupplierForm() {
  const leavingRecord = !isEmbed() && /^#supplier\//.test(location.hash || '');
  if (leavingRecord && !confirmLeave()) return;
  state.editingSupplierId = null;
  document.getElementById('add-supplier-form').classList.add('hidden');
  syncPartyDeleteButton('sup-delete', false);
  setRecordMode('suppliers', false);
  markClean();
  if (leavingRecord) goBack();
}

async function deleteCurrentSupplier() {
  const row = (state.suppliers || []).find(item => item.id === Number(state.editingSupplierId));
  if (!row || !canDeleteRecords()) return;
  if (!confirmDeleteRecord('supplier', row.number, row.name)) return;
  await deleteRecord('/suppliers/' + row.id, async () => {
    markClean();
    cancelSupplierForm();
    await loadSuppliers();
    status('Deleted supplier ' + (row.number || '') + (row.name ? ' (' + row.name + ')' : ''));
  });
}

function editSupplier(id) {
  const row = state.suppliers.find(item => item.id === Number(id));
  if (!row) return false;
  setRecordMode('suppliers', true);
  state.editingSupplierId = row.id;
  document.getElementById('add-supplier-form').classList.remove('hidden');
  document.getElementById('sup-form-title').textContent = 'Edit supplier';
  fillPartyForm('sup', row);
  fillSupplierExtras('sup', row);
  const terms = document.getElementById('sup-payment_terms_days');
  if (terms) terms.value = row && row.payment_terms_days != null ? row.payment_terms_days : '';
  syncPartyDeleteButton('sup-delete', true);
  document.getElementById('sup-name').focus();
  return true;
}

async function addSupplier() {
  const button = document.getElementById('sup-save');
  if (button) button.disabled = true;
  try {
    const data = readSupplierExtras('sup', readPartyFields('sup', SUPPLIER_FIELDS));
    const fields = customerFieldErrors(data);
    if (Object.keys(fields).length) {
      applyCustomerErrors('sup', fields, 'Please fix the highlighted fields.');
      return;
    }
    if (state.editingSupplierId) {
      const current = state.suppliers.find(row => row.id === state.editingSupplierId);
      data.row_version = current && current.row_version;
      await api('/suppliers/' + state.editingSupplierId, { method: 'PUT', body: JSON.stringify(data) });
    } else await api('/suppliers', { method: 'POST', body: JSON.stringify(data) });
    markClean();
    cancelSupplierForm();
    await reloadRefs();
    await loadSuppliers();
    status('Supplier saved');
  } catch (err) {
    applyCustomerErrors('sup', err.fields || {}, err.message || 'Could not save supplier');
  } finally {
    if (button) button.disabled = false;
  }
}

let supplierModalSaving = false;

async function openAddSupplierModal() {
  markNewDraftDetour();
  fillPartyForm('ns', null);
  fillSupplierExtras('ns', null);
  document.getElementById('supplier-modal').classList.remove('hidden');
  syncPageView();
  history.pushState({ faber: 'supplier' }, '', location.href);
  await fillNextSupplierNumber('ns-number');
  document.getElementById('ns-name').focus();
}

function closeSupplierModal() {
  if (!confirmLeave()) return;
  document.getElementById('supplier-modal').classList.add('hidden');
  syncPageView();
  viewDirty = false;
  if (history.state && history.state.faber === 'supplier') history.back();
}

async function saveSupplierFromModal() {
  if (supplierModalSaving) return;
  supplierModalSaving = true;
  const button = document.getElementById('ns-save');
  if (button) button.disabled = true;
  try {
    const data = readSupplierExtras('ns', readPartyFields('ns', SUPPLIER_FIELDS));
    const fields = customerFieldErrors(data);
    if (Object.keys(fields).length) {
      applyCustomerErrors('ns', fields, 'Please fix the highlighted fields.');
      return;
    }
    const created = await api('/suppliers', { method: 'POST', body: JSON.stringify(data) });
    if (!state.suppliers.some(row => row.id === created.id)) state.suppliers.push(created);
    const host = document.getElementById('po-supplier-search');
    if (host && host._typeahead) {
      host.dataset.value = String(created.id);
      host._typeahead.set(created.id, customerOptionLabel(created));
    }
    markClean();
    closeSupplierModal();
    status('Added supplier ' + created.name);
  } catch (err) {
    applyCustomerErrors('ns', err.fields || {}, err.message || 'Could not save supplier');
  } finally {
    supplierModalSaving = false;
    if (button) button.disabled = false;
  }
}

function poMaterialsHtml(materials) {
  return (materials || []).map(row => {
    const code = row.sku || '';
    const name = row.name || '';
    const qty = row.quantity == null ? '' : ' × ' + row.quantity + (row.unit ? ' ' + row.unit : '');
    const codeHtml = row.stock_id ? recordAnchor('stock', row.stock_id, code || name || 'Material') : esc(code);
    const desc = code && name ? ' <span class="part-desc">' + esc(name) + '</span>' : (code ? '' : esc(name));
    return codeHtml + desc + esc(qty);
  }).join('<br>');
}

function renderMoMaterials(part) {
  const slot = document.getElementById('mo-materials');
  if (!slot) return;
  const lines = part && part.bom && part.bom.lines ? part.bom.lines : [];
  const materials = lines.filter(line => line.stock_id).map(line => {
    const item = stockOf(line.stock_id);
    return { stock_id: line.stock_id, sku: item ? item.sku : '', name: item ? item.name : '', quantity: line.quantity, unit: item ? item.unit : '' };
  });
  slot.innerHTML = materials.length ? '<strong>Materials</strong><br>' + poMaterialsHtml(materials) : '';
}

function productGroupLabel(stock) {
  const group = stock && (state.productGroups || []).find(row => row.id === Number(stock.product_group_id));
  return group ? ((group.code || '') + ' ' + (group.name || '')).trim() : '';
}

function emptyPoLine() {
  return { id: null, stock_id: '', quantity: '', unit_price: '', supplier_part_no: '', expected_date: '', received: 0 };
}

function ensurePoBlankRow() {
  if (!state.poDraft) return;
  const lines = state.poDraft.lines || [];
  const last = lines[lines.length - 1];
  if (!last || last.stock_id) lines.push(emptyPoLine());
  state.poDraft.lines = lines;
}

function readPoLines() {
  if (!state.poDraft) return;
  state.poDraft.lines.forEach((line, index) => {
    const qty = document.getElementById('po-qty-' + index);
    const price = document.getElementById('po-price-' + index);
    const part = document.getElementById('po-part-' + index);
    const due = document.getElementById('po-line-due-' + index);
    if (qty) line.quantity = qty.value;
    if (price) line.unit_price = price.value;
    if (part) line.supplier_part_no = part.value;
    if (due) line.expected_date = due.value;
  });
  const supplier = document.getElementById('po-supplier');
  if (supplier && supplier.value) state.poDraft.supplier_id = Number(supplier.value);
  const due = document.getElementById('po-due');
  if (due) state.poDraft.expected_date = due.value;
  const terms = document.getElementById('po-terms');
  if (terms) state.poDraft.delivery_terms = terms.value;
}

function fillPoLinePrice(line, autoSupplier) {
  const stock = stockOf(line.stock_id);
  if (!stock) return;
  const best = Costing.cheapestSupplier(stock);
  if (autoSupplier && !state.poDraft.supplier_id && best) {
    state.poDraft.supplier_id = Number(best.supplier_id);
    const host = document.getElementById('po-supplier-search');
    const supplier = supplierById(best.supplier_id);
    if (host && host._typeahead && supplier) host._typeahead.set(supplier.id, customerOptionLabel(supplier));
  }
  const offer = (stock.suppliers || []).find(row => Number(row.supplier_id) === Number(state.poDraft.supplier_id));
  if (offer) {
    line.unit_price = offer.price;
    line.supplier_part_no = offer.supplier_part_no || '';
  } else if (best) {
    line.unit_price = best.price;
    line.supplier_part_no = '';
  } else {
    line.unit_price = Number(stock.cost) || 0;
    line.supplier_part_no = '';
  }
}

function repricePoForSupplier() {
  (state.poDraft.lines || []).forEach(line => {
    const stock = stockOf(line.stock_id);
    if (!stock) return;
    const offer = (stock.suppliers || []).find(row => Number(row.supplier_id) === Number(state.poDraft.supplier_id));
    if (offer) {
      line.unit_price = offer.price;
      line.supplier_part_no = offer.supplier_part_no || '';
    }
  });
}

function poHintHtml() {
  const lines = (state.poDraft && state.poDraft.lines) || [];
  const groups = new Map();
  const cheaper = [];
  lines.forEach(line => {
    const stock = stockOf(line.stock_id);
    if (!stock) return;
    const best = Costing.cheapestSupplier(stock);
    if (!best) return;
    if (!groups.has(best.supplier_id)) groups.set(best.supplier_id, []);
    groups.get(best.supplier_id).push(stockLabel(stock));
    if (state.poDraft.supplier_id && Number(best.supplier_id) !== Number(state.poDraft.supplier_id)) {
      const supplier = supplierById(best.supplier_id);
      cheaper.push(esc(stockLabel(stock)) + ' is cheaper from ' + esc(supplier ? customerOptionLabel(supplier) : 'another supplier') + ' at ' + aud(best.price) + '/' + esc(stock.unit || 'unit') + (best.lead_time_days == null || best.lead_time_days === '' ? '' : ' (lead ' + esc(best.lead_time_days) + ' days)'));
    }
  });
  const parts = [];
  if (groups.size > 1) {
    const summary = Array.from(groups.entries()).map(([id, names]) => {
      const supplier = supplierById(id);
      return esc(supplier ? customerOptionLabel(supplier) : 'Supplier') + ': ' + names.map(name => esc(name)).join(', ');
    }).join('. ');
    parts.push('Lowest prices come from more than one supplier. ' + summary + '. This PO keeps the supplier you chose.');
  }
  cheaper.forEach(text => parts.push(text));
  return parts.map(text => '<div>' + text + '</div>').join('');
}

function poLineSubtotal(line) {
  return Costing.round2((Number(line.quantity) || 0) * (Number(line.unit_price) || 0));
}

function refreshPoTotals() {
  const slot = document.getElementById('po-totals');
  if (!slot || !state.poDraft) return;
  const lines = (state.poDraft.lines || []).filter(line => line.stock_id);
  const qty = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0), 0);
  const floor = hideMoney();
  if (floor) {
    slot.textContent = 'Total quantity ' + qty;
    return;
  }
  const total = lines.reduce((sum, line) => sum + poLineSubtotal(line), 0);
  slot.textContent = 'Total quantity ' + qty + ' · Total ' + aud(total);
}

function renderPoLines() {
  const root = document.getElementById('po-lines');
  const hints = document.getElementById('po-hints');
  if (!root || !state.poDraft) return;
  const floor = hideMoney();
  const saved = !!state.poDraft.id;
  ensurePoBlankRow();
  const rows = state.poDraft.lines.map((line, index) => {
    const stock = stockOf(line.stock_id);
    const blank = !line.stock_id;
    const locked = Number(line.received) > 0;
    const desc = stock ? (stock.name || '') : '';
    const group = productGroupLabel(stock);
    const item = floor || state.poDraft.readOnly
      ? `<div>${stock ? recordAnchor('stock', stock.id, stock.sku || stock.name || '') : ''}</div><span class="po-item-desc">${esc(desc)}</span>`
      : `<div class="typeahead-host" id="po-mat-${index}" data-search="stock" data-split="name" data-row="${index}" data-field="po-material" data-value="${esc(line.stock_id || '')}"></div><span class="po-item-desc">${esc(desc)}</span>`;
    const received = saved ? `<td>${esc(line.received || 0)}</td><td>${esc(line.outstanding == null ? '' : line.outstanding)}</td>` : '';
    const money = floor ? '' : `<td><input id="po-price-${index}" type="number" step="0.001" value="${esc(line.unit_price)}"${state.poDraft.readOnly ? ' readonly' : ''}></td>
      <td class="right" id="po-sub-${index}">${blank ? '' : aud(poLineSubtotal(line))}</td>`;
    const remove = state.poDraft.readOnly || blank ? '' : `<button type="button" class="btn-small btn-danger" data-action="remove-po-line" data-row="${index}"${locked ? ' disabled' : ''}>Delete</button>`;
    return `<tr>
      <td>${esc(group)}</td>
      <td>${item}</td>
      <td><input id="po-part-${index}" value="${esc(line.supplier_part_no || '')}"${state.poDraft.readOnly ? ' readonly' : ''}></td>
      <td><input id="po-qty-${index}" type="number" step="any" min="${locked ? esc(line.received) : '0'}" value="${esc(line.quantity)}"${state.poDraft.readOnly ? ' readonly' : ''}></td>
      ${received}
      ${money}
      <td><input id="po-line-due-${index}" type="date" value="${esc(line.expected_date || '')}"${state.poDraft.readOnly ? ' readonly' : ''}></td>
      <td>${remove}</td>
    </tr>`;
  }).join('');
  root.innerHTML = `<div class="table-scroll"><table class="dense po-lines-table"><thead><tr>
    <th>Product group</th><th>Item</th><th>Vendor part no.</th><th>Ordered quantity</th>
    ${saved ? '<th>Received</th><th>Outstanding</th>' : ''}
    ${floor ? '' : '<th>Price</th><th>Subtotal</th>'}
    <th>Expected date</th><th>Delete</th>
  </tr></thead><tbody>${rows}</tbody></table></div>`;
  if (!state.poDraft.readOnly) bindRecordSearches(root);
  if (hints) hints.innerHTML = floor ? '' : poHintHtml();
  refreshPoTotals();
}

function addPoLine() {
  if (!state.poDraft) state.poDraft = { supplier_id: '', lines: [] };
  readPoLines();
  ensurePoBlankRow();
  renderPoLines();
}

function closePoForm() {
  const leavingRecord = !isEmbed() && /^#po\//.test(location.hash || '');
  if (leavingRecord && !confirmLeave()) return;
  state.poDraft = null;
  hideEl('add-po-form');
  hideEl('po-detail');
  setRecordMode('procurement', false);
  markClean();
  if (leavingRecord) goBack();
}

async function loadPOs() {
  const list = await loadDocumentList('purchase-orders');
  state.purchaseOrders = list.rows;
  mountDocumentList(document.getElementById('po-table'), 'purchase-orders', DocumentLists.purchaseSets(listHelpers()), list.shown, row => '#po/' + row.id, list.mode, list.views);
}

function docActions(kind) {
  return `<button type="button" class="btn-secondary" data-action="print-doc" data-kind="${kind}">Print</button>
    <button type="button" class="btn-secondary" data-action="save-pdf" data-kind="${kind}">Save as PDF</button>
    <button type="button" class="btn-secondary" data-action="email-doc" data-kind="${kind}">Email</button>`;
}

function renderPoDetail(row) {
  const root = document.getElementById('po-detail');
  if (!root || !row) return;
  state.poDocument = row;
  setRecordMode('procurement', true);
  fillPoEditor(row);
  root.classList.remove('hidden');
  const floor = !canEdit('procurement');
  const receipts = (row.receipts || []).map(receipt => `<tr>
      <td>${esc(receipt.number)}</td>
      <td>${esc(formatDateAU(receipt.received_at) || '')}</td>
      <td>${esc(receipt.received_by_name || '')}</td>
      <td>${esc(receipt.quantity || 0)}</td>
      <td>${esc(receipt.notes || '')}</td>
      <td>${(receipt.files || []).map(file => `<a href="${esc(file.drive_url)}" target="_blank" rel="noopener">${esc(file.name || 'Document')}</a>`).join('<br>')}</td>
      <td>${canEdit('procurement') ? `<button type="button" class="btn-small" data-action="edit-receipt" data-id="${receipt.id}">Edit</button> <button type="button" class="btn-small btn-danger" data-action="delete-receipt" data-id="${receipt.id}">Delete</button>` : ''}</td>
    </tr>`).join('');
  const bills = !canView('bills') ? '' : `<h2>Supplier bills</h2>
    ${canEdit('bills') ? '<button type="button" data-action="create-bill">+ Supplier bill</button>' : ''}
    <div class="table-scroll"><table class="dense"><thead><tr><th>Number</th><th>Supplier invoice</th><th>Invoice date</th><th>Due</th><th>Total</th><th>Paid</th><th>Status</th><th>Xero</th></tr></thead><tbody>
      ${(row.bills || []).map(bill => `<tr>
        <td><a href="#bill/${bill.id}">${esc(bill.number)}</a></td>
        <td>${esc(bill.supplier_invoice_number || '')}</td>
        <td>${esc(formatDateAU(bill.invoice_date) || '')}</td>
        <td>${esc(formatDateAU(bill.due_date) || '')}</td>
        <td>${aud(bill.total || 0)}</td>
        <td>${aud(bill.amount_paid || 0)}</td>
        <td>${esc(statusLabel(bill.status))}</td>
        <td>${esc(bill.xero_label || bill.xero_status || 'Not sent')}${bill.last_error ? ' <span class="error">' + esc(bill.last_error) + '</span>' : ''}</td>
      </tr>`).join('') || '<tr><td colspan="8">No bills yet</td></tr>'}
    </tbody></table></div>`;
  root.innerHTML = `<div class="record-page">${auditNote(row)}
    <p>Supplier number ${row.supplier_id && !floor ? recordAnchor('supplier', row.supplier_id, row.supplier_number || '—') : esc(row.supplier_number || '—')}</p>
    <p>Supplier name ${row.supplier_id && !floor ? recordAnchor('supplier', row.supplier_id, row.supplier || '—') : esc(row.supplier || '—')}</p>
    <p>Status ${esc(statusLabel(row.status || ''))}</p>
    <h2>Goods received</h2>
    ${canReceiveGoods() ? '<button type="button" data-action="receive-goods">+ Goods received</button>' : ''}
    <div class="table-scroll"><table class="dense"><thead><tr><th>Number</th><th>Date</th><th>Received by</th><th>Qty</th><th>Notes</th><th>Documents</th><th></th></tr></thead><tbody>${receipts || '<tr><td colspan="7">Nothing received yet</td></tr>'}</tbody></table></div>
    ${bills}
  </div>`;
  const form = document.getElementById('add-po-form');
  if (form) form.scrollIntoView({ block: 'start' });
}

function docLinkFields(files) {
  const rows = (files && files.length ? files : [{ name: '', drive_url: '' }]).map((file, index) => `<div class="inline-row doc-link">
      <label class="field"><span>Label</span><input class="doc-name" value="${esc(file.name || '')}"></label>
      <label class="field"><span>Google Drive URL</span><input class="doc-url" value="${esc(file.drive_url || '')}" placeholder="https://drive.google.com/..."></label>
    </div>`).join('');
  return rows + '<button type="button" class="btn-small" data-action="add-doc-link">+ Document link</button>';
}

function readDocLinks() {
  return Array.from(document.querySelectorAll('#flow-body .doc-link')).map(row => ({
    name: row.querySelector('.doc-name').value,
    drive_url: row.querySelector('.doc-url').value,
  })).filter(row => row.drive_url.trim());
}

function openReceiptModal(receipt) {
  const order = state.poDocument;
  if (!order) return;
  const received = new Map();
  (order.receipts || []).forEach(row => {
    if (receipt && row.id === receipt.id) return;
    (row.lines || []).forEach(line => {
      received.set(line.purchase_order_line_id, (received.get(line.purchase_order_line_id) || 0) + Number(line.quantity || 0));
    });
  });
  const current = new Map((receipt && receipt.lines || []).map(line => [line.purchase_order_line_id, line.quantity]));
  const rows = (order.lines || []).map(line => {
    const outstanding = Math.max(0, Number(line.quantity || 0) - (received.get(line.id) || 0));
    const value = current.has(line.id) ? current.get(line.id) : outstanding;
    return `<tr data-line="${line.id}">
      <td>${esc(line.sku || '')}</td>
      <td>${esc(line.name || '')}</td>
      <td>${esc(outstanding)}</td>
      <td><input class="recv-qty" type="number" min="0" step="any" value="${esc(value)}"></td>
    </tr>`;
  }).join('');
  state.flow = { kind: 'receipt', id: receipt && receipt.id };
  openFlowModal(receipt ? 'Edit goods receipt' : 'Goods received', `
    <label class="field"><span>Date</span><input id="grn-date" type="date" value="${esc((receipt && receipt.received_at) || todayInput())}"></label>
    <div class="table-scroll"><table class="dense"><thead><tr><th>Material code</th><th>Description</th><th>Outstanding</th><th>Received qty</th></tr></thead><tbody>${rows}</tbody></table></div>
    <label class="field"><span>Notes</span><textarea id="grn-notes">${esc((receipt && receipt.notes) || '')}</textarea></label>
    <h3>Documents</h3>
    <p class="hint">Paste a Google Drive link. It opens in a new tab. Nothing is uploaded.</p>
    <div id="doc-links">${docLinkFields(receipt && receipt.files)}</div>
    <div class="row-actions"><button type="button" data-action="save-receipt">Save</button><button type="button" class="btn-secondary" data-action="close-flow">Back</button></div>`);
}

function openBillModal() {
  const order = state.poDocument;
  if (!order || !canEdit('bills')) return;
  const days = order.payment_terms_days;
  const invoiceDate = todayInput();
  let due = invoiceDate;
  if (days != null && days !== '') {
    const date = new Date(invoiceDate + 'T00:00:00');
    date.setDate(date.getDate() + Number(days));
    due = date.toISOString().slice(0, 10);
  }
  const rows = (order.lines || []).map(line => `<tr data-line="${line.id}">
      <td>${esc(line.sku || '')}</td>
      <td>${esc(line.name || '')}</td>
      <td><input class="bill-qty" type="number" min="0" step="any" value="${esc(line.quantity)}"></td>
      <td><input class="bill-price" type="number" min="0" step="0.01" value="${esc(line.unit_price || 0)}"></td>
    </tr>`).join('');
  state.flow = { kind: 'bill' };
  openFlowModal('Supplier bill', `
    <p>Supplier ${esc(order.supplier_number || '')} ${esc(order.supplier || '')}</p>
    <label class="field"><span>Supplier invoice number</span><input id="bill-supplier-no" placeholder="As printed on the supplier invoice"></label>
    <div class="inline-row">
      <label class="field"><span>Invoice date</span><input id="bill-date" type="date" value="${esc(invoiceDate)}"></label>
      <label class="field"><span>Due date</span><input id="bill-due" type="date" value="${esc(due)}"></label>
    </div>
    <div class="table-scroll"><table class="dense"><thead><tr><th>Material code</th><th>Description</th><th>Qty</th><th>Unit price AUD</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">GST is 10%. The total includes GST.</p>
    <label class="field"><span>Notes</span><textarea id="bill-notes"></textarea></label>
    <h3>Documents</h3>
    <div id="doc-links">${docLinkFields([])}</div>
    <div class="row-actions"><button type="button" data-action="save-bill">Save</button><button type="button" class="btn-secondary" data-action="close-flow">Back</button></div>`);
}

async function reloadPo(id) {
  const row = await api('/purchase-orders/' + (id || (state.poDocument && state.poDocument.id)));
  state.poDocument = row;
  renderPoDetail(row);
  return row;
}

async function saveReceipt() {
  const order = state.poDocument;
  if (!order) return;
  const lines = Array.from(document.querySelectorAll('#flow-body tr[data-line]')).map(row => ({
    purchase_order_line_id: Number(row.dataset.line),
    quantity: Number(row.querySelector('.recv-qty').value) || 0,
  }));
  const body = {
    received_at: document.getElementById('grn-date').value,
    notes: document.getElementById('grn-notes').value,
    lines,
    files: readDocLinks(),
    row_version: state.flow && state.flow.row_version,
  };
  try {
    if (state.flow && state.flow.id) await api('/goods-receipts/' + state.flow.id, { method: 'PUT', body: JSON.stringify(body) });
    else await api('/purchase-orders/' + order.id + '/receipts', { method: 'POST', body: JSON.stringify(body) });
    closeFlowModal();
    await reloadPo();
    status('Goods receipt saved');
  } catch (err) { status(err.message, true); }
}

async function saveBill() {
  const order = state.poDocument;
  if (!order) return;
  const lines = Array.from(document.querySelectorAll('#flow-body tr[data-line]')).map(row => ({
    purchase_order_line_id: Number(row.dataset.line),
    quantity: Number(row.querySelector('.bill-qty').value) || 0,
    unit_price: Number(row.querySelector('.bill-price').value) || 0,
  }));
  try {
    const bill = await api('/purchase-orders/' + order.id + '/bills', {
      method: 'POST',
      body: JSON.stringify({
        supplier_invoice_number: document.getElementById('bill-supplier-no').value,
        invoice_date: document.getElementById('bill-date').value,
        due_date: document.getElementById('bill-due').value,
        notes: document.getElementById('bill-notes').value,
        lines,
        files: readDocLinks(),
      }),
    });
    closeFlowModal();
    await reloadPo();
    status('Saved ' + bill.number);
    renderBillDetail(bill);
  } catch (err) { status(err.message, true); }
}

async function sendBillToXero(id) {
  try {
    const bill = await api('/supplier-bills/' + id + '/xero', { method: 'POST', body: '{}' });
    if (state.poDocument && state.poDocument.id === bill.purchase_order_id) await reloadPo(bill.purchase_order_id);
    renderBillDetail(bill);
    status(bill.last_error ? bill.last_error : ('Draft bill sent to Xero — ' + (bill.xero_status || 'DRAFT')), !!bill.last_error);
  } catch (err) { status(err.message, true); }
}

function renderBillDetail(bill) {
  const root = document.getElementById('bill-detail');
  if (!root || !bill) return;
  state.bill = bill;
  revealSection('bills');
  setRecordMode('bills', true);
  root.classList.remove('hidden');
  const lines = (bill.lines || []).map(line => `<tr><td>${esc(line.sku || '')}</td><td>${esc(line.name || '')}</td><td>${esc(line.quantity)}</td><td>${aud(line.unit_price || 0)}</td><td>${aud(line.line_total || 0)}</td></tr>`).join('');
  const files = (bill.files || []).map(file => `<a href="${esc(file.drive_url)}" target="_blank" rel="noopener">${esc(file.name || 'Document')}</a>`).join('<br>');
  root.innerHTML = `<div class="record-page"><div class="record-top">${backButtonHtml()}<h1>${esc(bill.number)}</h1></div>${auditNote(bill)}
    <div class="row-actions"><h2 style="margin:0">${esc(bill.number)}</h2>
      <button type="button" data-action="send-bill-xero" data-id="${bill.id}">Send to Xero as draft bill</button>
      ${deleteButtonHtml('delete-bill', bill.id)}
    </div>
    ${bill.last_error ? `<p class="error">${esc(bill.last_error)}</p>` : ''}
    <p>Supplier invoice number ${esc(bill.supplier_invoice_number || '—')}</p>
    <p>Supplier ${esc(bill.supplier_number || '')} ${esc(bill.supplier || '')}</p>
    <p>Purchase order ${bill.purchase_order_id ? `<a href="#po/${bill.purchase_order_id}">${esc(bill.po_number || 'PO')}</a>` : '—'}</p>
    <p>Invoice date ${esc(formatDateAU(bill.invoice_date) || '—')} · Due ${esc(formatDateAU(bill.due_date) || '—')}</p>
    <p>Subtotal ${aud(bill.subtotal || 0)} · GST ${aud(bill.gst || 0)} · Total ${aud(bill.total || 0)} · Paid ${aud(bill.amount_paid || 0)}</p>
    <p>Status ${esc(statusLabel(bill.status))} · Xero ${esc(bill.xero_label || bill.xero_status || 'Not sent')}</p>
    <p>${files || ''}</p>
    <div class="table-scroll"><table class="dense"><thead><tr><th>Material code</th><th>Description</th><th>Qty</th><th>Unit price</th><th>Line total</th></tr></thead><tbody>${lines}</tbody></table></div>
  </div>`;
  root.scrollIntoView({ block: 'start' });
}

async function loadBills() {
  const [rows, views] = await Promise.all([api('/supplier-bills'), listViews('supplier-bills')]);
  state.supplierBills = rows;
  mountRows(document.getElementById('bills-table'), 'supplier-bills', [
    { key: 'number', label: 'Number', value: row => row.number || '', html: row => recordAnchor('bill', row.id, row.number || '') },
    { key: 'supplier_invoice_number', label: 'Supplier invoice', value: row => row.supplier_invoice_number || '' },
    { key: 'supplier_number', label: 'Supplier number', value: row => row.supplier_number || '', html: row => supplierPageLink(row.supplier_id, row.supplier_number) },
    { key: 'supplier', label: 'Supplier name', value: row => row.supplier || '', html: row => supplierPageLink(row.supplier_id, row.supplier) },
    { key: 'po_number', label: 'PO', value: row => row.po_number || '', html: row => row.purchase_order_id ? recordAnchor('po', row.purchase_order_id, row.po_number || '') : esc(row.po_number || '') },
    { key: 'invoice_date', label: 'Invoice date', type: 'date', value: row => formatDateAU(row.invoice_date), sortValue: row => row.invoice_date || '' },
    { key: 'due_date', label: 'Due', type: 'date', value: row => formatDateAU(row.due_date), sortValue: row => row.due_date || '' },
    { key: 'total', label: 'Total', type: 'number', value: row => listMoney(row.total || 0), sortValue: row => Number(row.total) || 0 },
    { key: 'amount_paid', label: 'Paid', type: 'number', value: row => listMoney(row.amount_paid || 0), sortValue: row => Number(row.amount_paid) || 0 },
    { key: 'status', label: 'Status', type: 'status', value: row => statusLabel(row.status) },
    { key: 'xero', label: 'Xero', value: row => row.xero_label || row.xero_status || 'Not sent' },
  ], rows, row => '#bill/' + row.id, views);
}

async function loadDocumentNumbers() {
  try {
    const row = await api('/document-numbers');
    const grn = document.getElementById('grn-next');
    const bil = document.getElementById('bil-next');
    const hint = document.getElementById('doc-next');
    if (grn) grn.value = row.grn.next;
    if (bil) bil.value = row.bil.next;
    if (hint) hint.textContent = 'Next goods receipt is ' + row.grn.prefix + String(row.grn.next).padStart(5, '0') + '. Next supplier bill is ' + row.bil.prefix + String(row.bil.next).padStart(5, '0') + '.';
  } catch (err) { /* company page is admin only */ }
}

async function saveDocumentNumbers() {
  try {
    await api('/document-numbers', {
      method: 'PUT',
      body: JSON.stringify({
        grn_start: Number(document.getElementById('grn-next').value),
        bil_start: Number(document.getElementById('bil-next').value),
      }),
    });
    await loadDocumentNumbers();
    status('Numbers saved');
  } catch (err) { status(err.message, true); }
}

function fillPoEditor(row) {
  const floor = !canEdit('procurement');
  state.poDraft = {
    id: row && row.id || null,
    row_version: row && row.row_version,
    supplier_id: row && row.supplier_id || '',
    expected_date: row && row.expected_date || '',
    delivery_terms: row && row.delivery_terms || '',
    readOnly: floor,
    lines: ((row && row.lines) || []).map(line => ({
      id: line.id,
      stock_id: line.stock_id || '',
      quantity: line.quantity,
      unit_price: line.unit_price,
      supplier_part_no: line.supplier_part_no || '',
      expected_date: line.expected_date || '',
      received: line.received || 0,
      outstanding: line.outstanding,
    })),
  };
  const title = document.getElementById('po-form-title');
  if (title) title.textContent = row && row.po_number ? row.po_number : 'New purchase order';
  const due = document.getElementById('po-due');
  if (due) { due.value = state.poDraft.expected_date || ''; due.readOnly = floor; }
  const terms = document.getElementById('po-terms');
  if (terms) terms.outerHTML = termsSelect('po-terms', state.poDraft.delivery_terms || '');
  const termsNow = document.getElementById('po-terms');
  if (termsNow) termsNow.disabled = floor;
  const host = document.getElementById('po-supplier-search');
  if (host) host.dataset.value = state.poDraft.supplier_id || '';
  const actions = document.getElementById('po-form-actions');
  if (actions) {
    const saved = !!(row && row.id);
    actions.innerHTML = `<button type="button" class="btn-secondary record-back" onclick="closePoForm()">Back</button>
      <h2 id="po-form-title" style="margin:0">${row && row.po_number ? esc(row.po_number) : 'New purchase order'}</h2>
      <span class="record-spacer"></span>
      ${saved && !floor ? docActions('po') : ''}
      ${saved && !floor ? deleteButtonHtml('delete-po', row.id) : ''}
      ${floor ? '' : '<button type="button" class="btn-primary" id="po-save" onclick="addPO()">Save</button>'}`;
  }
  if (row && row.id) state.poDocument = row;
  else state.poDocument = null;
  document.getElementById('add-po-form').classList.remove('hidden');
  bindRecordSearches(document.getElementById('add-po-form'));
  renderPoLines();
}

async function showAddPO() {
  await ensureDeliveryTerms();
  setRecordMode('procurement', true);
  hideEl('po-detail');
  await loadRefs();
  fillPoEditor(null);
}

async function addPO() {
  readPoLines();
  const supplierId = state.poDraft && state.poDraft.supplier_id;
  const lines = (state.poDraft && state.poDraft.lines || []).filter(line => line.stock_id).map(line => ({
    id: line.id || undefined,
    stock_id: Number(line.stock_id),
    quantity: Number(line.quantity) || 1,
    unit_price: line.unit_price === '' ? null : Number(line.unit_price),
    supplier_part_no: line.supplier_part_no || '',
    expected_date: line.expected_date || '',
  }));
  if (!supplierId && !lines.length) { status('Choose a supplier, or add a material.', true); return; }
  const payload = {
    supplier_id: supplierId || null,
    expected_date: state.poDraft.expected_date || '',
    delivery_terms: state.poDraft.delivery_terms || '',
    lines,
  };
  try {
    const saved = state.poDraft.id
      ? await api('/purchase-orders/' + state.poDraft.id, { method: 'PUT', body: JSON.stringify(Object.assign({ row_version: state.poDraft.row_version }, payload)) })
      : await api('/purchase-orders', { method: 'POST', body: JSON.stringify(payload) });
    state.poDocument = saved;
    await loadPOs();
    status('Purchase order saved');
    navigate('#po/' + saved.id);
  } catch (err) { status(err.message, true); }
}

async function loadMOs() {
  const [rows, views] = await Promise.all([api('/manufacturing-orders'), listViews('manufacturing-orders')]);
  state.manufacturingOrders = rows;
  mountRows(document.getElementById('mo-table'), 'manufacturing-orders', [
    { key: 'number', label: 'MO', value: row => row.mo_number || '', html: row => recordAnchor('mo', row.id, row.mo_number || '') },
    { key: 'part_number', label: 'Part number', value: row => { const part = (state.parts || []).find(item => item.id === Number(row.part_id)); return part ? (part.number || '') : ''; }, html: row => { const part = (state.parts || []).find(item => item.id === Number(row.part_id)); return part && part.number ? recordAnchor('part', part.id, part.number) : ''; } },
    { key: 'description', label: 'Description', value: row => { const part = (state.parts || []).find(item => item.id === Number(row.part_id)); return part ? (part.name || '') : (row.product || ''); }, html: row => { const part = (state.parts || []).find(item => item.id === Number(row.part_id)); const label = part ? (part.name || '') : (row.product || ''); return part && label ? recordAnchor('part', part.id, label) : esc(label); } },
    { key: 'qty', label: 'Qty', type: 'number', value: row => row.quantity, sortValue: row => Number(row.quantity) || 0 },
    { key: 'material_code', label: 'Material code', value: row => (row.materials || []).map(item => item.sku || '').filter(Boolean).join(', '), html: row => materialFieldLinks(row.materials, 'sku') },
    { key: 'material_description', label: 'Material description', value: row => (row.materials || []).map(item => item.name || '').filter(Boolean).join(', '), html: row => materialFieldLinks(row.materials, 'name') },
    { key: 'status', label: 'Status', type: 'status', value: row => row.status || '' },
    { key: 'due', label: 'Due', type: 'date', value: row => formatDateAU(row.due_date), sortValue: row => row.due_date || '' },
    { key: 'created', label: 'Created', type: 'date', value: row => formatDateAU(row.created_at), sortValue: row => row.created_at || '' },
  ], rows, row => '#mo/' + row.id, views);
}

function renderMoDetail(row) {
  const root = document.getElementById('mo-detail');
  if (!root || !row) return;
  setRecordMode('production', true);
  hideEl('add-mo-form');
  root.classList.remove('hidden');
  root.innerHTML = `<div class="record-page"><div class="record-top">${backButtonHtml()}<h1>${esc(row.mo_number)}</h1></div>${auditNote(row)}<h2>${esc(row.mo_number)}</h2>
    <p>Part number ${row.part_id ? recordAnchor('part', row.part_id, ((state.parts || []).find(item => item.id === Number(row.part_id)) || {}).number || 'Part') : '—'}</p>
    <p>Description ${esc(((state.parts || []).find(item => item.id === Number(row.part_id)) || {}).name || row.product || '')}</p>
    <p>Quantity ${esc(row.quantity)}</p>
    <p>Status ${esc(row.status || '')}</p>
    <p>Due ${esc(formatDateAU(row.due_date) || '—')}</p>
    <p>Created ${esc(formatDateAU(row.created_at) || '—')}</p>
    <div>${poMaterialsHtml(row.materials)}</div>
    ${deleteButtonHtml('delete-mo', row.id)}</div>`;
  root.scrollIntoView({ block: 'start' });
}

function closeAddMO() {
  hideEl('add-mo-form');
  setRecordMode('production', false);
  markClean();
}

async function showAddMO() {
  setRecordMode('production', true);
  hideEl('mo-detail');
  document.getElementById('add-mo-form').classList.remove('hidden');
  const materials = document.getElementById('mo-materials');
  if (materials) materials.innerHTML = '';
  await loadRefs();
  const host = document.getElementById('mo-part-search');
  if (host) host.dataset.value = '';
  bindRecordSearches(document.getElementById('add-mo-form'));
}

async function addMO() {
  const partId = document.getElementById('mo-part').value;
  await api('/manufacturing-orders', {
    method: 'POST',
    body: JSON.stringify({
      product: document.getElementById('mo-product').value,
      quantity: +document.getElementById('mo-qty').value || 1,
      due_date: document.getElementById('mo-due') ? document.getElementById('mo-due').value : '',
      part_id: partId || null,
    }),
  });
  closeAddMO();
  loadMOs();
}

document.addEventListener('click', event => {
  const link = event.target.closest && event.target.closest('a.record-link, a.customer-link');
  if (!link) return;
  const href = link.getAttribute('href') || '';
  if (!new RegExp('^#(' + POPUP_KINDS + ')/\\d+$').test(href)) return;
  if (isEmbed()) return;
  event.preventDefault();
  if (!confirmLeave()) return;
  readQuoteEditor();
  readOrderEditor();
  markNewDraftDetour();
  const from = location.hash || '#dashboard';
  const editorOpen = ['quote-editor', 'order-editor', 'part-editor', 'stock-record', 'add-po-form'].some(id => {
    const el = document.getElementById(id);
    return el && !el.classList.contains('hidden');
  });
  if (editorOpen) holdReturn = from;
  leftStartPage = true;
  history.pushState({ faber: 'record', from }, '', href);
  applyRoute();
});

window.addEventListener('message', event => {
  if (event.origin !== window.location.origin) return;
  if (!event.data) return;
  if (event.data.type === 'aprp-close-view') {
    closeViewModal();
    return;
  }
  if (event.data.type === 'aprp-stock-saved' && event.data.stock) {
    const saved = event.data.stock;
    const index = state.stock.findIndex(row => row.id === saved.id);
    if (index >= 0) state.stock[index] = saved;
    else state.stock.push(saved);
    if (state.quote) state.quote.lines.forEach((_, line) => refreshCosts('ql-' + line));
    if (state.partDraft) refreshCosts('part');
    if (document.getElementById('stock') && !document.getElementById('stock').classList.contains('hidden') && !isEmbed()) loadStock();
    return;
  }
  if (event.data.type !== 'aprp-part-saved' || !event.data.part) return;
  applySavedPartToOpenQuote(event.data.part);
});

function orderInvoicesSection(order) {
  if (!order || !order.id || hideMoney()) return '';
  const rows = order.invoices || [];
  const body = rows.length
    ? rows.map(row => {
      const number = row.invoice_number || 'Invoice';
      const link = canView('invoices') ? recordAnchor('invoice', row.id, number) : esc(number);
      return `<tr>
        <td>${link}</td>
        <td>${esc(formatDateAU(row.invoice_date || row.created_at) || '—')}</td>
        <td class="right">${aud(row.total || 0)}</td>
        <td>${statusPillHtml(row.status || 'draft')}</td>
      </tr>`;
    }).join('')
    : '<tr><td colspan="4">No invoices yet</td></tr>';
  const canNewInvoice = canSeePrices() && canEdit('invoices') && order.status !== 'invoiced' && order.status !== 'cancelled';
  return `<div class="record-card" id="order-invoices">
    <div class="record-card-head">
      <h3>Invoices</h3>
      ${canNewInvoice ? '<button type="button" class="btn-secondary" data-action="create-invoice">New invoice</button>' : ''}
    </div>
    <div class="table-scroll"><table class="dense order-invoices-table"><thead><tr><th>Invoice</th><th>Date</th><th class="right">Total (inc GST)</th><th>Status</th></tr></thead><tbody>${body}</tbody></table></div>
  </div>`;
}

function orderDeliveriesSection(order) {
  if (!order || !order.id) return '';
  const rows = order.delivery_dockets || [];
  const showInvoice = canInvoiceFromDocket();
  const body = rows.length
    ? rows.map(row => {
      const number = row.number || 'Delivery docket';
      const docketLink = canView('dockets') ? recordAnchor('docket', row.id, number) : esc(number);
      const invoiced = !!(row.invoiced || row.invoice_id);
      const invoiceNumber = row.invoice_number || '';
      const invoiceCell = invoiced
        ? ('Invoiced ' + (canView('invoices') && row.invoice_id ? recordAnchor('invoice', row.invoice_id, invoiceNumber || 'Invoice') : esc(invoiceNumber || '')).trim())
        : 'Not invoiced';
      const create = showInvoice && !invoiced
        ? `<button type="button" class="btn-small btn-secondary" data-action="invoice-order-docket" data-id="${row.id}">Create invoice</button>`
        : '';
      return `<tr>
        <td>${docketLink}</td>
        <td>${esc(formatDateAU(row.docket_date) || '—')}</td>
        <td>${statusPillHtml(row.status || 'draft')}</td>
        <td>${invoiceCell}</td>
        ${showInvoice ? `<td class="row-actions">${create}</td>` : ''}
      </tr>`;
    }).join('')
    : `<tr><td colspan="${showInvoice ? 5 : 4}">No deliveries yet</td></tr>`;
  return `<div class="record-card" id="order-deliveries">
    <div class="record-card-head">
      <h3>Deliveries</h3>
      ${canCreateDocket() ? '<button type="button" class="btn-secondary" data-action="create-docket">New delivery</button>' : ''}
    </div>
    <div class="table-scroll"><table class="dense order-deliveries-table"><thead><tr><th>Docket</th><th>Date</th><th>Status</th><th>Invoice status</th>${showInvoice ? '<th></th>' : ''}</tr></thead><tbody>${body}</tbody></table></div>
  </div>`;
}

let creatingOrderDocketInvoice = false;
async function createInvoiceFromOrderDocket(docketId) {
  if (!docketId || !canInvoiceFromDocket() || creatingOrderDocketInvoice) return;
  if (orderHasUnsavedChanges()) {
    status('Save your changes to the sales order first.', true);
    return;
  }
  creatingOrderDocketInvoice = true;
  try {
    const saved = await api('/delivery-dockets/' + docketId + '/invoice', {
      method: 'POST',
      body: JSON.stringify({ invoice_date: todayInput() }),
    });
    status('Created invoice ' + saved.invoice_number);
    if (state.order && state.order.id) state.order = await api('/orders/' + state.order.id);
    navigate('#invoice/' + saved.id);
  } catch (err) {
    status(err.message, true);
  } finally {
    creatingOrderDocketInvoice = false;
  }
}

function lineWorksList(order, line) {
  if (line && Array.isArray(line.works_orders) && line.works_orders.length) return line.works_orders;
  return ((order && order.works_orders) || []).filter(row => Number(row.order_item_id) === Number(line && line.id));
}

function lineWorksHtml(order, line) {
  const rows = lineWorksList(order, line);
  if (!rows.length) return '<span class="hint">—</span>';
  return rows.map(row => recordAnchor('wo', row.id, (row.number || 'Works order') + (row.status ? ' (' + statusLabel(row.status) + ')' : ''))).join(', ');
}

function orderFullyReleased(order) {
  const lines = (order && order.lines) || [];
  if (!order || !order.id || !lines.length) return false;
  return lines.every(line => {
    const ordered = Number(line.ordered != null ? line.ordered : line.quantity) || 0;
    const released = Number(line.released) || 0;
    if (!(ordered > 0)) return true;
    return released + 1e-9 >= ordered;
  });
}

function releaseWorksButtonHtml(order) {
  if (orderFullyReleased(order)) {
    return '<button type="button" class="btn-secondary" data-action="release-works" disabled title="Fully released">Fully released</button>';
  }
  return '<button type="button" class="btn-secondary" data-action="release-works">Release to production</button>';
}

function lineReadyQty(line) {
  if (line && line.ready != null && line.ready !== '') return Math.max(0, Number(line.ready) || 0);
  const finished = Number(line && line.finished) || 0;
  const delivered = Number(line && line.delivered) || 0;
  const ordered = Number(line && (line.ordered != null ? line.ordered : line.quantity)) || 0;
  return Math.max(0, Math.min(finished - delivered, ordered - delivered));
}

function lineDocketLimit(line) {
  const finished = Number(line && line.finished) || 0;
  const delivered = Number(line && line.delivered) || 0;
  return Math.max(0, Math.round((finished - delivered) * 100) / 100);
}

function openFlowModal(title, html) {
  const modal = document.getElementById('flow-modal');
  document.getElementById('flow-title').textContent = title;
  document.getElementById('flow-body').innerHTML = html;
  modal.classList.remove('hidden');
  syncPageView();
  history.pushState({ faber: 'flow' }, '', location.href);
}

function closeFlowModal() {
  const modal = document.getElementById('flow-modal');
  if (modal) modal.classList.add('hidden');
  syncPageView();
  const body = document.getElementById('flow-body');
  if (body) body.innerHTML = '';
  state.flow = null;
}

function flowLines() {
  const lines = [];
  document.querySelectorAll('#flow-body tr[data-line]').forEach(row => {
    const box = row.querySelector('.flow-include');
    if (box && !box.checked) return;
    const due = row.querySelector('.flow-due');
    lines.push({
      include: true,
      order_item_id: Number(row.dataset.line),
      quantity: Number(row.querySelector('.flow-qty').value),
      due_date: due ? due.value : '',
    });
  });
  return lines;
}

function orderHasUnsavedChanges() {
  const section = document.getElementById('orders');
  const editor = document.getElementById('order-editor');
  return !!(section && editor && !section.classList.contains('hidden') && !editor.classList.contains('hidden') && formDirty);
}

async function openReleaseModal() {
  if (!state.order || !state.order.id) return;
  if (orderHasUnsavedChanges()) {
    status('Save your changes to the sales order first.', true);
    return;
  }
  state.order = await api('/orders/' + state.order.id);
  const order = state.order;
  if (orderFullyReleased(order)) {
    renderOrder();
    return;
  }
  state.flow = { kind: 'release', orderId: order.id };
  const rows = (order.lines || []).filter(line => {
    const outstanding = line.outstanding != null ? Number(line.outstanding) : Math.max(0, (Number(line.quantity) || 0) - (Number(line.released) || 0));
    return outstanding > 1e-9;
  }).map(line => {
    const outstanding = line.outstanding != null ? line.outstanding : Math.max(0, (Number(line.quantity) || 0) - (Number(line.released) || 0));
    return `<tr data-line="${line.id}">
      <td><input type="checkbox" class="flow-include" checked></td>
      <td>${esc(line.part_number || '')}</td>
      <td>${esc(line.part_name || '')}</td>
      <td><input class="flow-qty" type="number" step="any" min="0" max="${esc(outstanding)}" value="${esc(outstanding)}"></td>
      <td><input class="flow-due" type="date" value="${esc(orderLineDue(line, order))}"></td>
      <td>${esc(outstanding)}</td>
    </tr>`;
  }).join('');
  openFlowModal('Release to production', `
    <p class="hint">Each ticked line becomes its own works order. Quantity defaults to what is still unreleased. The due date defaults to the line due date. You cannot release more than the remaining quantity.</p>
    <div class="table-scroll"><table class="dense"><thead><tr><th></th><th>Part number</th><th>Description</th><th>Quantity</th><th>Due date</th><th>Outstanding</th></tr></thead><tbody>${rows || '<tr><td colspan="6">Every line is already released.</td></tr>'}</tbody></table></div>
    <p id="flow-warn" class="error"></p>
    <div class="row-actions">
      <button type="button" data-action="submit-flow">Release</button>
    </div>`);
}

function docketLineSource(order, entry, docket) {
  return ((order && order.lines) || []).find(row => Number(row.id) === Number(entry.order_item_id))
    || ((docket && docket.lines) || []).find(row => Number(row.order_item_id) === Number(entry.order_item_id));
}

function docketLineAllowed(line, docket, entry) {
  if (docket) {
    const docketLine = (docket.lines || []).find(row => Number(row.order_item_id) === Number(entry.order_item_id));
    if (docketLine && docketLine.allowed != null) return Number(docketLine.allowed);
  }
  return lineDocketLimit(line);
}

function deliveredExcludingDocket(line, docket, allowed) {
  if (docket) return Math.max(0, Math.round(((Number(line.finished) || 0) - Number(allowed || 0)) * 100) / 100);
  return Number(line.delivered) || 0;
}

function worksCoverPlan(works, need) {
  const sorted = (works || []).slice().sort((a, b) => Number(a.id) - Number(b.id));
  const finished = sorted.reduce((sum, wo) => sum + (Number(wo.finished_qty) || 0), 0);
  let remaining = Math.max(0, Math.round(((Number(need) || 0) - finished) * 100) / 100);
  return sorted.map(wo => {
    const quantity = Number(wo.quantity) || 0;
    const current = Number(wo.finished_qty) || 0;
    const add = Math.min(Math.max(0, quantity - current), remaining);
    remaining = Math.max(0, Math.round((remaining - add) * 100) / 100);
    const target = Math.round((current + add) * 100) / 100;
    return {
      id: wo.id,
      number: wo.number || '',
      quantity,
      finished_qty: current,
      row_version: wo.row_version,
      target,
      short: current + 1e-9 < target,
    };
  });
}

function docketLineIssues(order, lines, docket) {
  const issues = [];
  (lines || []).forEach(entry => {
    if (!(Number(entry.quantity) > 0)) return;
    const line = docketLineSource(order, entry, docket);
    if (!line) return;
    const works = lineWorksList(order, line.id ? line : { id: entry.order_item_id, works_orders: line.works_orders });
    const active = works.filter(row => row.status !== 'cancelled');
    const allowed = docketLineAllowed(line, docket, entry);
    if (!active.length) {
      issues.push({
        order_item_id: entry.order_item_id,
        label: line.part_number || line.part_name || 'This line',
        quantity: entry.quantity,
        allowed: 0,
        unfinished: [],
        plan: [],
        no_works: true,
      });
      return;
    }
    if (Number(entry.quantity) > allowed + 1e-9) {
      const delivered = deliveredExcludingDocket(line, docket, allowed);
      const plan = worksCoverPlan(active, delivered + Number(entry.quantity));
      issues.push({
        order_item_id: entry.order_item_id,
        label: line.part_number || line.part_name || 'This line',
        quantity: entry.quantity,
        allowed,
        works: active,
        unfinished: plan.filter(row => row.short),
        plan,
        no_works: false,
      });
    }
  });
  return issues;
}

function docketWarnHtml(issues, canFinish) {
  const over = (issues || []).filter(issue => !issue.no_works);
  const missing = (issues || []).filter(issue => issue.no_works);
  const shortLines = over.flatMap(issue => ((issue.unfinished && issue.unfinished.length) ? issue.unfinished : (issue.plan || [])).map(row => {
    const name = row.number || 'Works order';
    return `<p>${esc(name)}: ${esc(row.finished_qty || 0)} finished, ${esc(issue.quantity)} on this docket.</p>`;
  }));
  const missingLines = missing.map(issue => `<p>${esc(issue.label)} has not been released to production, so it cannot go on a delivery docket.</p>`);
  const canEnter = canFinish && over.some(issue => (issue.plan || []).length);
  const accessNote = over.length && !canFinish
    ? '<p>You need someone with works order access to enter the finished quantity.</p>'
    : '';
  const enterBtn = canEnter
    ? '<button type="button" data-action="docket-enter-finished">Enter finished qty</button>'
    : '';
  return `
    ${over.length ? '<p>The quantity on this docket is more than what\'s marked as finished on the works order.</p>' : ''}
    ${shortLines.join('')}
    ${missingLines.join('')}
    ${over.length ? '<p>Enter the amount actually finished on the next screen so the works order accounts for this delivery.</p>' : ''}
    ${accessNote}
    <div class="row-actions">
      ${enterBtn}
      <button type="button" class="btn-secondary" data-action="docket-warn-back">Back</button>
    </div>`;
}

function showDocketOverFinishedModal(issues) {
  const modal = document.getElementById('docket-warn-modal');
  const body = document.getElementById('docket-warn-body');
  if (!modal || !body) return;
  state.docketWarn = { issues: issues || [] };
  body.innerHTML = docketWarnHtml(issues, canUpdateWorks());
  modal.classList.remove('hidden');
  syncPageView();
}

function closeDocketWarnModal() {
  const modal = document.getElementById('docket-warn-modal');
  if (modal) modal.classList.add('hidden');
  const body = document.getElementById('docket-warn-body');
  if (body) body.innerHTML = '';
  syncPageView();
}

function closeDocketFinishedModal() {
  const modal = document.getElementById('docket-finished-modal');
  if (modal) modal.classList.add('hidden');
  const body = document.getElementById('docket-finished-body');
  if (body) body.innerHTML = '';
  syncPageView();
}

function openDocketFinishedQtyModal() {
  if (!canUpdateWorks()) {
    status('You need someone with works order access to enter the finished quantity.', true);
    return;
  }
  const issues = (state.docketWarn && state.docketWarn.issues) || [];
  const rows = [];
  issues.forEach(issue => {
    (issue.plan || []).forEach(row => {
      if (!rows.some(item => Number(item.id) === Number(row.id))) rows.push(row);
    });
  });
  const body = document.getElementById('docket-finished-body');
  const modal = document.getElementById('docket-finished-modal');
  if (!body || !modal) return;
  body.innerHTML = `
    <div class="table-scroll"><table class="dense"><thead><tr><th>WO</th><th>Quantity</th><th>Current finished</th><th>Finished qty</th></tr></thead><tbody>
      ${rows.map(row => `<tr data-wo="${row.id}" data-row-version="${esc(row.row_version || '')}">
        <td>${esc(row.number || '')}</td>
        <td>${esc(row.quantity)}</td>
        <td>${esc(row.finished_qty || 0)}</td>
        <td><input class="docket-finished-qty" type="number" step="any" min="${esc(isAdmin() ? 0 : row.finished_qty)}" max="${esc(row.quantity)}" value="${esc(row.target)}"></td>
      </tr>`).join('') || '<tr><td colspan="4">No works orders to update</td></tr>'}
    </tbody></table></div>
    <p id="docket-finished-warn" class="error"></p>
    <div class="row-actions">
      <button type="button" data-action="docket-finished-save">Save &amp; close</button>
      <button type="button" class="btn-secondary" data-action="docket-finished-cancel">Cancel</button>
    </div>`;
  modal.classList.remove('hidden');
  syncPageView();
}

function paintDocketReadyCells() {
  if (creatingDocketFlow() && state.order) {
    document.querySelectorAll('#flow-body tr[data-line]').forEach(row => {
      const line = (state.order.lines || []).find(item => Number(item.id) === Number(row.dataset.line));
      if (!line || !row.cells[5]) return;
      row.cells[5].textContent = String(lineReadyQty(line));
    });
    return;
  }
  const docket = state.docket;
  const root = document.getElementById('docket-detail');
  if (!docket || !root) return;
  (docket.lines || []).forEach(line => {
    const input = document.getElementById('docket-line-' + line.id);
    const row = input && input.closest('tr');
    if (row && row.cells[4]) row.cells[4].textContent = String(line.ready != null ? line.ready : (line.allowed || 0));
  });
}

async function refreshDocketReadyKeepingQtys() {
  const kept = currentDocketDraftLines();
  if (creatingDocketFlow() && state.flow && state.flow.orderId) {
    state.order = await api('/orders/' + state.flow.orderId);
    paintDocketReadyCells();
    kept.forEach(entry => {
      const row = document.querySelector('#flow-body tr[data-line="' + entry.order_item_id + '"]');
      const input = row && row.querySelector('.flow-qty');
      if (input) input.value = entry.quantity;
    });
    return;
  }
  if (!state.docket) return;
  const fresh = await api('/delivery-dockets/' + state.docket.id);
  (state.docket.lines || []).forEach(line => {
    const next = (fresh.lines || []).find(row => Number(row.id) === Number(line.id));
    if (!next) return;
    line.ready = next.ready;
    line.allowed = next.allowed;
    line.finished = next.finished;
    line.delivered = next.delivered;
    line.works_orders = next.works_orders;
  });
  if (state.docket.order_id) {
    try { state.order = await api('/orders/' + state.docket.order_id); } catch (err) { /* ready cells still use the docket payload */ }
  }
  paintDocketReadyCells();
  kept.forEach(entry => {
    const input = document.getElementById('docket-line-' + entry.id);
    if (input) input.value = entry.quantity;
  });
}

async function saveDocketFinishedQty() {
  if (!canUpdateWorks()) {
    status('You need someone with works order access to enter the finished quantity.', true);
    return;
  }
  const warn = document.getElementById('docket-finished-warn');
  if (warn) warn.textContent = '';
  const works_orders = [];
  document.querySelectorAll('#docket-finished-modal tr[data-wo]').forEach(row => {
    const input = row.querySelector('.docket-finished-qty');
    const entry = {
      id: Number(row.dataset.wo),
      finished_qty: input && input.value.trim() !== '' ? Number(input.value) : '',
    };
    if (row.dataset.rowVersion) entry.row_version = Number(row.dataset.rowVersion);
    works_orders.push(entry);
  });
  try {
    const saved = await api('/works-orders/finished-qty', {
      method: 'POST',
      body: JSON.stringify({ works_orders }),
    });
    if (saved.order) state.order = saved.order;
    closeDocketFinishedModal();
    closeDocketWarnModal();
    await refreshDocketReadyKeepingQtys();
    status('Saved finished quantity');
  } catch (err) {
    if (warn) warn.textContent = err.message;
    else status(err.message, true);
  }
}

async function openDocketModal() {
  if (orderHasUnsavedChanges()) {
    status('Save your changes to the sales order first.', true);
    return;
  }
  await ensureDeliveryTerms();
  if (!state.order || !state.order.id) return;
  state.order = await api('/orders/' + state.order.id);
  const order = state.order;
  state.flow = { kind: 'docket', orderId: order.id };
  const rows = (order.lines || []).map(line => {
    const ordered = line.ordered != null ? line.ordered : line.quantity;
    const delivered = line.delivered || 0;
    const ready = lineReadyQty(line);
    const checked = Number(ready) > 0 ? 'checked' : '';
    return `<tr data-line="${line.id}">
      <td><input type="checkbox" class="flow-include" ${checked}></td>
      <td>${esc(line.part_number || '')}</td>
      <td>${esc(line.part_name || '')}</td>
      <td>${esc(ordered)}</td>
      <td>${esc(delivered)}</td>
      <td>${esc(ready)}</td>
      <td><input class="flow-qty" type="number" step="any" min="0" value="${esc(ready)}"></td>
      <td>${esc(line.unit || 'pcs')}</td>
      <td>${esc(formatDateAU(orderLineDue(line, order)) || '—')}</td>
    </tr>`;
  }).join('');
  openFlowModal('Create delivery docket', `
    <p class="hint">This docket starts at the ready quantity: finished goods that have not been delivered, capped at what is still ordered. Partial deliveries are allowed. A line cannot go on a docket until it has a works order, and the quantity cannot be more than finished quantity that is not yet delivered. Numbers run DEL03500, DEL03501, and so on.</p>
    <div class="inline-row">
      <label class="field"><span>Date</span><input id="dd-date" type="date" value="${esc(todayInput())}"></label>
      <label class="field"><span>Customer PO</span><input id="dd-po" value="${esc(order.customer_po || '')}"></label>
      <label class="field"><span>Packages</span><input id="dd-packages" type="number" min="0" step="1" value="1"></label>
      <label class="field"><span>Delivered by</span><input id="dd-by" placeholder="Name"></label>
      <label class="field"><span>Delivery terms</span>${termsSelect('dd-terms', order.delivery_terms)}</label>
    </div>
    <label class="field"><span>Delivery address</span><textarea id="dd-address">${esc(order.customer_address || '')}</textarea></label>
    <label class="field"><span>Notes</span><input id="dd-notes" placeholder="Notes"></label>
    <div class="table-scroll"><table class="dense"><thead><tr><th></th><th>Part number</th><th>Description</th><th>Ordered</th><th>Delivered</th><th>Ready</th><th>This docket</th><th>Unit</th><th>Due date</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p id="flow-warn" class="error"></p>
    <div class="row-actions">
      <button type="button" data-action="submit-flow">Create delivery docket</button>
    </div>`);
}

async function openInvoiceModal(source) {
  await ensureDeliveryTerms();
  state.flow = source || { kind: 'invoice' };
  const chosen = (state.order && state.order.delivery_terms) || (state.docket && state.docket.delivery_terms) || 'CUSTOMER PICKUP';
  if (source && source.docketId) {
    openFlowModal('Create invoice', `
      <p class="hint">This invoices the quantities on this delivery docket that are not yet invoiced, at the sales order prices. It will not invoice a quantity that is already on an invoice. GST is 10%. The due date is 30 days after the invoice date.</p>
      <label class="field"><span>Invoice date</span><input id="inv-date" type="date" value="${esc(todayInput())}"></label>
      <label class="field"><span>Delivery terms</span>${termsSelect('inv-terms', chosen)}</label>
      <p id="flow-warn" class="error"></p>
      <button type="button" data-action="submit-flow">Create invoice</button>`);
    return;
  }
  const order = state.order;
  const rows = ((order && order.lines) || []).map(line => {
    const ordered = Number(line.ordered != null ? line.ordered : line.quantity) || 0;
    const invoiced = Number(line.invoiced) || 0;
    const left = Math.max(0, Math.round((ordered - invoiced) * 100) / 100);
    const delivered = Number(line.delivered) || 0;
    const qty = delivered > 0 ? Math.max(0, Number(line.to_invoice) || 0) : left;
    return `<tr data-line="${line.id}">
      <td><input type="checkbox" class="flow-include" ${qty > 0 ? 'checked' : ''}></td>
      <td>${esc(line.part_number || '')}</td>
      <td>${esc(line.part_name || '')}</td>
      <td><input class="flow-qty" type="number" step="any" min="0" value="${esc(qty)}"></td>
      <td>${esc(left)}</td>
    </tr>`;
  }).join('');
  openFlowModal('Create invoice', `
    <p class="hint">Tick the lines to invoice. If a quantity has been delivered and not yet invoiced, that is the starting quantity. Otherwise it starts at the ordered quantity that is not yet invoiced. A delivery is not required. The total invoiced for a line cannot be more than the ordered quantity. GST is 10%. The due date is 30 days after the invoice date.</p>
    <label class="field"><span>Invoice date</span><input id="inv-date" type="date" value="${esc(todayInput())}"></label>
    <label class="field"><span>Delivery terms</span>${termsSelect('inv-terms', chosen)}</label>
    <div class="table-scroll"><table class="dense"><thead><tr><th></th><th>Part number</th><th>Description</th><th>Quantity</th><th>Left to invoice</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p id="flow-warn" class="error"></p>
    <button type="button" data-action="submit-flow">Create invoice</button>`);
}

let flowSaving = false;

function creatingDocketFlow() {
  const modal = document.getElementById('flow-modal');
  return !!(state.flow && state.flow.kind === 'docket' && modal && !modal.classList.contains('hidden'));
}

function currentDocketDraftLines() {
  if (creatingDocketFlow()) return flowLines();
  const docket = state.docket;
  if (!docket) return [];
  return (docket.lines || []).map(line => {
    const input = document.getElementById('docket-line-' + line.id);
    return {
      id: line.id,
      include: true,
      order_item_id: line.order_item_id,
      quantity: input ? Number(input.value) : Number(line.quantity),
    };
  });
}

async function submitFlow(confirmed) {
  if (flowSaving || !state.flow) return;
  flowSaving = true;
  const warn = document.getElementById('flow-warn');
  if (warn) warn.textContent = '';
  closeDocketWarnModal();
  closeDocketFinishedModal();
  try {
    const flow = state.flow;
    let saved;
    if (flow.kind === 'release') {
      saved = await api('/orders/' + flow.orderId + '/works-orders', {
        method: 'POST',
        body: JSON.stringify({ lines: flowLines() }),
      });
      status('Released ' + saved.map(row => row.number).join(', '));
    } else if (flow.kind === 'docket') {
      const lines = flowLines();
      const issues = docketLineIssues(state.order, lines);
      if (issues.length) {
        showDocketOverFinishedModal(issues);
        flowSaving = false;
        return;
      }
      saved = await api('/orders/' + flow.orderId + '/delivery-dockets', {
        method: 'POST',
        body: JSON.stringify({
          lines,
          docket_date: document.getElementById('dd-date').value,
          customer_po: document.getElementById('dd-po').value,
          packages: Number(document.getElementById('dd-packages').value) || 0,
          delivered_by: document.getElementById('dd-by').value,
          delivery_terms: document.getElementById('dd-terms') ? document.getElementById('dd-terms').value : '',
          address: document.getElementById('dd-address').value,
          notes: document.getElementById('dd-notes').value,
        }),
      });
      status('Created delivery docket ' + saved.number);
      closeFlowModal();
      if (state.order && state.order.id) state.order = await api('/orders/' + state.order.id);
      navigate('#docket/' + saved.id);
      return;
    } else {
      const payload = { invoice_date: document.getElementById('inv-date').value };
      const terms = document.getElementById('inv-terms');
      if (terms) payload.delivery_terms = terms.value;
      if (!flow.docketId) payload.lines = flowLines();
      const path = flow.docketId ? '/delivery-dockets/' + flow.docketId + '/invoice' : '/orders/' + flow.orderId + '/invoices';
      saved = await api(path, { method: 'POST', body: JSON.stringify(payload) });
      status('Created invoice ' + saved.invoice_number);
      closeFlowModal();
      if (state.order && state.order.id) state.order = await api('/orders/' + state.order.id);
      navigate('#invoice/' + saved.id);
      return;
    }
    closeFlowModal();
    if (state.order && state.order.id) {
      state.order = await api('/orders/' + state.order.id);
      if (document.getElementById('order-editor') && !document.getElementById('order-editor').classList.contains('hidden')) renderOrder();
    }
    if (state.docket && state.docket.id && document.getElementById('docket-detail') && !document.getElementById('docket-detail').classList.contains('hidden')) {
      state.docket = await api('/delivery-dockets/' + state.docket.id);
      renderDocketDetail();
    }
  } catch (err) {
    if (state.flow && state.flow.kind === 'docket' && (err.needs_finish || /not been released|Finished quantity not yet delivered/.test(err.message || ''))) {
      const issues = docketLineIssues(state.order, flowLines());
      showDocketOverFinishedModal(issues.length ? issues : [{
        label: 'This docket',
        quantity: '',
        allowed: err.allowed,
        unfinished: err.unfinished || [],
        plan: [],
        no_works: !err.needs_finish,
      }]);
      if (warn) warn.textContent = err.message;
    } else if (err.confirm) {
      if (warn) warn.textContent = err.message;
      const confirmButton = document.getElementById('flow-confirm');
      if (confirmButton) confirmButton.classList.remove('hidden');
    } else if (warn) warn.textContent = err.message;
    else status(err.message, true);
  } finally {
    flowSaving = false;
  }
}

function floorBucket(row, bucket, today, weekEnd) {
  if (!row || row.status === 'finished' || row.status === 'cancelled') return false;
  const due = String(row.due_date || '').slice(0, 10);
  if (bucket === 'overdue') return !!due && due < today;
  if (bucket === 'due_today') return due === today;
  if (bucket === 'due_week') return !!due && due > today && due <= weekEnd;
  if (bucket === 'in_progress') return row.status === 'in_progress';
  if (bucket === 'not_started') return row.status === 'not_started';
  return false;
}

async function loadWorks() {
  let [rows, views] = await Promise.all([api('/works-orders'), listViews('works')]);
  const bucket = state.worksBucket || '';
  state.worksBucket = '';
  if (bucket && state.floor && state.floor.today) {
    const today = state.floor.today;
    const end = state.floor.week_end;
    rows = rows.filter(row => floorBucket(row, bucket, today, end));
    status(FLOOR_TILES.find(item => item[0] === bucket)[1] + ' works orders');
  }
  state.worksOrders = rows;
  mountRows(document.getElementById('works-table'), 'works', [
    { key: 'number', label: 'WO number', value: row => row.number || '', html: row => recordAnchor('wo', row.id, row.number || '') },
    { key: 'order', label: 'SO number', value: row => row.order_number || '', html: row => row.order_id ? recordAnchor('order', row.order_id, row.order_number || '') : esc(row.order_number || '') },
    { key: 'customer_number', label: 'Customer number', value: row => row.customer_number || '', html: row => customerPageLink(row.customer_id, row.customer_number) },
    { key: 'customer_name', label: 'Customer name', value: row => row.customer_name || '', html: row => customerPageLink(row.customer_id, row.customer_name) },
    { key: 'part_number', label: 'Part number', value: row => row.part_number || '', html: row => row.part_id ? recordAnchor('part', row.part_id, row.part_number || '') : esc(row.part_number || '') },
    { key: 'description', label: 'Description', value: row => row.part_name || '', html: row => row.part_id && row.part_name ? recordAnchor('part', row.part_id, row.part_name) : esc(row.part_name || '') },
    { key: 'qty', label: 'Qty', type: 'number', value: row => row.quantity, sortValue: row => Number(row.quantity) || 0 },
    { key: 'due', label: 'Due date', type: 'date', value: row => formatDateAU(row.due_date), sortValue: row => row.due_date || '' },
    { key: 'status', label: 'Status', type: 'status', value: row => statusLabel(row.status) },
    { key: 'created', label: 'Created date', type: 'date', value: row => formatDateAU(row.created_at), sortValue: row => row.created_at || '' },
  ], rows, row => '#wo/' + row.id, views);
}

async function openWorks(id) {
  const row = await api('/works-orders/' + id);
  state.worksOrder = row;
  revealSection('works');
  setRecordMode('works', true);
  renderWorksDetail();
}

function renderWorksDetail() {
  const wo = state.worksOrder;
  const root = document.getElementById('works-detail');
  if (!root || !wo) return;
  root.classList.remove('hidden');
  const materials = (wo.materials || []).map(line => `<tr>
    <td>${line.stock_id ? recordAnchor('stock', line.stock_id, line.sku || 'Material') : esc(line.sku || '')}</td>
    <td>${esc(line.name || '')}</td>
    <td>${esc(line.quantity)}</td>
    <td>${esc(line.unit || '')}</td>
  </tr>`).join('');
  const operations = (wo.operations || []).map(line => `<tr>
    <td><input type="checkbox" data-action="wo-op" data-op="${line.id}" ${line.done ? 'checked' : ''} ${canUpdateWorks() ? '' : 'disabled'}></td>
    <td>${esc(line.description || '')}</td>
    <td>${esc(line.setup_min)}</td>
    <td>${esc(line.cycle_min)}</td>
  </tr>`).join('');
  const finished = wo.status === 'finished' || wo.status === 'cancelled';
  root.innerHTML = `<div class="record-page">
    <div class="record-top no-print">${backButtonHtml()}<h1>${esc(wo.number)}</h1>${statusPillHtml(wo.status)}</div>
    ${auditNote(wo)}
    <div class="row-actions no-print"><h2 style="margin:0">${esc(wo.number)}</h2><span class="tag">${esc(statusLabel(wo.status))}</span>
      ${isAdmin() && wo.status === 'finished' ? '<button type="button" class="btn-secondary" data-action="reopen-works">Put back into production</button>' : ''}
      ${canUpdateWorks() && wo.status !== 'cancelled' && wo.status !== 'finished' ? '<button type="button" class="btn-secondary" data-action="cancel-works">Cancel</button>' : ''}
      ${(pageAtDefault('works') ? currentRole() === 'workshop' : canCreateDocket()) && wo.order_id ? '<button type="button" data-action="docket-from-works">Create delivery docket</button>' : ''}
      ${deleteButtonHtml('delete-works', wo.id)}
    </div>
    <div class="grid-2">
      <p>SO number ${wo.order_id ? recordAnchor('order', wo.order_id, wo.order_number || 'Order') : '—'}</p>
      <p>Customer number ${wo.customer_id ? customerPageLink(wo.customer_id, wo.customer_number || '—') : '—'}</p>
      <p>Customer name ${wo.customer_id ? customerPageLink(wo.customer_id, wo.customer_name || '—') : '—'}</p>
      <p>Part number ${wo.part_id ? recordAnchor('part', wo.part_id, wo.part_number || 'Part') : esc(wo.part_number || '—')}</p>
      <p>Description ${esc(wo.part_name || '')}</p>
      <p>Quantity ${esc(wo.quantity)}</p>
      <p>Due ${esc(formatDateAU(wo.due_date) || '—')}</p>
      <p>Finished ${esc(wo.finished_qty || 0)} on ${esc(formatDateAU(wo.finished_at) || '—')}</p>
    </div>
    <h3>Materials</h3>
    <div class="table-scroll"><table class="dense"><thead><tr><th>Code</th><th>Description</th><th>Quantity</th><th>Unit</th></tr></thead><tbody>${materials || '<tr><td colspan="4">No BOM on this part</td></tr>'}</tbody></table></div>
    <h3>Operations</h3>
    <div class="table-scroll"><table class="dense"><thead><tr><th>Done</th><th>Operation</th><th>Setup min</th><th>Run min / unit</th></tr></thead><tbody>${operations || '<tr><td colspan="4">No routing on this part</td></tr>'}</tbody></table></div>
    ${worksHoursHtml(wo)}
    ${finished || !canUpdateWorks() ? '' : `<div class="inline-row no-print">
      <label class="field"><span>Finished quantity</span><input id="wo-finish-qty" type="number" step="any" min="0" value="${esc(wo.quantity)}"></label>
      <label class="field"><span>Finished date</span><input id="wo-finish-date" type="date" value="${esc(todayInput())}"></label>
      <button type="button" data-action="finish-works">Mark finished</button>
    </div>`}
    ${isAdmin() && wo.status !== 'cancelled' ? `<div class="inline-row no-print">
      <label class="field"><span>Finished quantity</span><input id="wo-admin-finished-qty" type="number" step="any" min="0" max="${esc(wo.quantity)}" value="${esc(wo.finished_qty || 0)}"></label>
      <button type="button" data-action="save-works-finished-qty">Save finished qty</button>
    </div>` : ''}
  </div>`;
  root.scrollIntoView({ block: 'start' });
}

async function toggleWorksOp(operationId, done) {
  const wo = state.worksOrder;
  if (!wo) return;
  state.worksOrder = await api('/works-orders/' + wo.id + '/operations/' + operationId, {
    method: 'POST',
    body: JSON.stringify({ done: !!done }),
  });
  renderWorksDetail();
}

async function finishWorks() {
  const wo = state.worksOrder;
  if (!wo) return;
  state.worksOrder = await api('/works-orders/' + wo.id + '/finish', {
    method: 'POST',
    body: JSON.stringify({
      quantity: Number(document.getElementById('wo-finish-qty').value),
      finished_at: document.getElementById('wo-finish-date').value,
    }),
  });
  if (state.order && Number(state.order.id) === Number(state.worksOrder.order_id)) {
    state.order = await api('/orders/' + state.order.id);
  }
  renderWorksDetail();
  status(state.worksOrder.status === 'finished' ? ('Finished ' + state.worksOrder.number) : ('Saved finished quantity on ' + state.worksOrder.number));
}

async function saveWorksFinishedQty() {
  const wo = state.worksOrder;
  if (!wo || !isAdmin()) return;
  try {
    const value = document.getElementById('wo-admin-finished-qty').value.trim();
    if (value === '') throw new Error('Finished quantity is required');
    state.worksOrder = await api('/works-orders/' + wo.id + '/finished-qty', {
      method: 'POST',
      body: JSON.stringify({
        finished_qty: Number(value),

        row_version: wo.row_version,
      }),
    });
    if (state.order && Number(state.order.id) === Number(state.worksOrder.order_id)) {
      state.order = await api('/orders/' + state.order.id);
    }
    renderWorksDetail();
    status('Saved finished quantity on ' + state.worksOrder.number);
  } catch (err) {
    status(err.message, true);
  }
}

async function reopenWorks() {
  const wo = state.worksOrder;
  if (!wo || !isAdmin()) return;
  try {
    state.worksOrder = await api('/works-orders/' + wo.id + '/reopen', {
      method: 'POST',
      body: JSON.stringify({ row_version: wo.row_version }),
    });
    if (state.order && Number(state.order.id) === Number(state.worksOrder.order_id)) {
      state.order = await api('/orders/' + state.order.id);
    }
    renderWorksDetail();
    status('Put ' + state.worksOrder.number + ' back into production');
  } catch (err) {
    status(err.message, true);
  }
}

async function cancelWorks() {
  const wo = state.worksOrder;
  if (!wo) return;
  if (!confirm('Cancel ' + wo.number + '?')) return;
  state.worksOrder = await api('/works-orders/' + wo.id, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) });
  renderWorksDetail();
  status('Cancelled ' + state.worksOrder.number);
}

async function loadDockets() {
  const [rows, views] = await Promise.all([api('/delivery-dockets'), listViews('delivery-dockets')]);
  state.dockets = rows;
  mountRows(document.getElementById('dockets-table'), 'dockets', [
    { key: 'number', label: 'Docket', value: row => row.number || '', html: row => recordAnchor('docket', row.id, row.number || '') },
    { key: 'order', label: 'SO number', value: row => row.order_number || '', html: row => row.order_id ? recordAnchor('order', row.order_id, row.order_number || '') : esc(row.order_number || '') },
    { key: 'customer_number', label: 'Customer number', value: row => row.customer_number || '', html: row => customerPageLink(row.customer_id, row.customer_number) },
    { key: 'customer_name', label: 'Customer name', value: row => row.customer_name || '', html: row => customerPageLink(row.customer_id, row.customer_name) },
    { key: 'part_number', label: 'Part number', value: row => (row.lines || []).map(line => line.part_number || '').filter(Boolean).join(', '), html: row => lineFieldLinks(row.lines, 'part_number') },
    { key: 'description', label: 'Description', value: row => (row.lines || []).map(line => line.part_name || '').filter(Boolean).join(', '), html: row => lineFieldLinks(row.lines, 'part_name') },
    { key: 'date', label: 'Date', type: 'date', value: row => formatDateAU(row.docket_date), sortValue: row => row.docket_date || '' },
    { key: 'status', label: 'Status', type: 'status', value: row => statusLabel(row.status) },
    { key: 'signed', label: 'Signed', value: row => row.signed ? 'Signed' : (row.photos_saved ? 'Photos saved, awaiting signature' : '') },
    { key: 'packages', label: 'Packages', type: 'number', value: row => row.packages, sortValue: row => Number(row.packages) || 0 },
    { key: 'by', label: 'Delivered by', value: row => row.delivered_by || '' },
    { key: 'created', label: 'Created date', type: 'date', value: row => formatDateAU(row.created_at), sortValue: row => row.created_at || '' },
  ], rows, row => '#docket/' + row.id, views);
}

async function openDocket(id) {
  await ensureDeliveryTerms();
  const row = await api('/delivery-dockets/' + id);
  state.docket = row;
  revealSection('dockets');
  setRecordMode('dockets', true);
  renderDocketDetail();
}

function docHead(company, title, number) {
  const name = (company && company.name) || '';
  const abn = company && company.abn ? company.abn : '';
  return `<header class="doc-head">
    <div><strong>${esc(name)}</strong><div>ABN ${esc(abn)}</div></div>
    <div class="doc-title"><h2>${esc(title)}</h2><div>${esc(number || '')}</div></div>
  </header>`;
}

function renderDocketDetail() {
  const docket = state.docket;
  const root = document.getElementById('docket-detail');
  if (!root || !docket) return;
  root.classList.remove('hidden');
  const canEditLines = canEdit('dockets') && !docket.signed;
  const canSaveDocket = canEdit('dockets') && !docket.signed;
  const lines = (docket.lines || []).map(line => `<tr>
    <td>${line.part_id ? recordAnchor('part', line.part_id, line.part_number || 'Part') : esc(line.part_number || '')}</td>
    <td>${esc(line.part_name || '')}</td>
    <td>${esc(line.ordered != null ? line.ordered : (line.ordered_qty || ''))}</td>
    <td>${esc(line.delivered || 0)}</td>
    <td>${esc(line.ready != null ? line.ready : (line.allowed || 0))}</td>
    <td>${canEditLines ? `<input id="docket-line-${line.id}" class="docket-line-qty" type="number" step="any" min="0" value="${esc(line.quantity)}">` : esc(line.quantity)}</td>
    <td>${esc(line.unit || '')}</td>
    <td>${esc(formatDateAU(line.due_date) || '—')}</td>
  </tr>`).join('');
  root.innerHTML = `<div class="record-page${docket.signed ? ' is-locked' : ''}">
    <div class="record-top no-print">
      ${backButtonHtml()}
      <h1>${esc(docket.number || 'Delivery docket')}</h1>
      ${statusPillHtml(docket.status)}
      <span class="record-spacer"></span>
      ${canSaveDocket ? '<button type="button" class="btn-primary" data-action="save-docket">Save</button>' : ''}
      ${canInvoiceFromDocket() ? '<button type="button" class="btn-secondary" data-action="invoice-docket">Create invoice</button>' : ''}
      ${docActions('docket')}
      ${docket.signed
        ? (isAdmin() ? `<button type="button" class="btn-danger" data-action="delete-docket" data-id="${docket.id}">Delete docket</button>` : '')
        : deleteButtonHtml('delete-docket', docket.id)}
    </div>
    ${docHead(docket.company, 'Delivery docket', docket.number)}
    ${auditNote(docket)}
    <div class="grid-2">
      <p>Customer number ${docket.customer_id ? customerPageLink(docket.customer_id, docket.customer_number || '—') : '—'}</p>
      <p>Customer name ${docket.customer_id ? customerPageLink(docket.customer_id, docket.customer_name || '—') : '—'}</p>
      <p>SO number ${docket.order_id ? recordAnchor('order', docket.order_id, docket.order_number || 'Order') : '—'}</p>
    </div>
    ${!docket.signed && docket.photos_saved ? '<p class="hint pickup-state">Photos saved, awaiting signature</p>' : ''}
    ${docket.signed ? `<div class="record-card pickup-proof"><h2>Pickup proof</h2><div class="pickup-proof-grid"><div>${docket.signature_data_url ? `<img class="pickup-signature" src="${esc(docket.signature_data_url)}" alt="Collector signature">` : ''}</div><div><p>Collector ${esc(docket.collector_name || '—')}</p><p>Signed ${esc(docket.signed_at_melbourne || '')}</p></div></div></div>` : ''}
    ${docket.has_photos && docket.photos_url ? `<p class="hint"><a href="${esc(docket.photos_url)}" target="_blank" rel="noopener">Photos</a></p>` : ''}
    <div class="inline-row">
      <label class="field"><span>Date</span><input id="docket-date" type="date" value="${esc(docket.docket_date || '')}"></label>
      <label class="field"><span>Customer PO</span><input id="docket-po" value="${esc(docket.customer_po || '')}"></label>
    </div>
    ${hideMoney() ? '' : `<div><strong>Customer PO files</strong>${poFileRows(docket.po_files, false)}</div>`}
    <div class="inline-row po-continued">
      <label class="field"><span>Packages</span><input id="docket-packages" type="number" min="0" step="1" value="${esc(docket.packages || 0)}"></label>
      <label class="field"><span>Delivered by</span><input id="docket-by" value="${esc(docket.delivered_by || '')}"></label>
      <label class="field"><span>Delivery terms</span>${termsSelect('docket-terms', docket.delivery_terms)}</label>
      <label class="field"><span>Status</span><select id="docket-status">
        <option value="draft" ${docket.status === 'draft' ? 'selected' : ''}>Draft</option>
        <option value="dispatched" ${docket.status === 'dispatched' ? 'selected' : ''}>Dispatched</option>
        <option value="delivered" ${docket.status === 'delivered' ? 'selected' : ''}>Delivered</option>
      </select></label>
    </div>
    <label class="field"><span>Delivery address</span><textarea id="docket-address">${esc(docket.address || '')}</textarea></label>
    <label class="field"><span>Notes</span><textarea id="docket-notes">${esc(docket.notes || '')}</textarea></label>
    <div class="table-scroll"><table class="dense"><thead><tr><th>Part number</th><th>Description</th><th>Ordered</th><th>Delivered</th><th>Ready</th><th>This docket</th><th>Unit</th><th>Due date</th></tr></thead><tbody>${lines}</tbody></table></div>
    <p id="docket-warn" class="error"></p>
  </div>`;
  if (docket.signed || !canEdit('dockets')) {
    root.querySelectorAll('input, textarea, select').forEach(el => {
      el.disabled = true;
    });
  }
  root.scrollIntoView({ block: 'start' });
}

async function saveDocket() {
  const docket = state.docket;
  if (!docket) return;
  const warn = document.getElementById('docket-warn');
  if (warn) warn.textContent = '';
  closeDocketWarnModal();
  closeDocketFinishedModal();
  if (docket.signed) {
    status('Signed delivery dockets cannot be edited', true);
    return;
  }
  const payload = {
    row_version: docket.row_version,
    docket_date: document.getElementById('docket-date').value,
    customer_po: document.getElementById('docket-po').value,
    packages: Number(document.getElementById('docket-packages').value) || 0,
    delivered_by: document.getElementById('docket-by').value,
    delivery_terms: document.getElementById('docket-terms') ? document.getElementById('docket-terms').value : '',
    status: document.getElementById('docket-status').value,
    address: document.getElementById('docket-address').value,
    notes: document.getElementById('docket-notes').value,
  };
  const lines = currentDocketDraftLines();
  const qtyChanged = lines.some(line => {
    const previous = (docket.lines || []).find(row => Number(row.id) === Number(line.id));
    return !previous || Number(previous.quantity) !== Number(line.quantity);
  });
  if (qtyChanged) {
    payload.lines = lines;
    if (!state.order || Number(state.order.id) !== Number(docket.order_id)) {
      try { state.order = await api('/orders/' + docket.order_id); } catch (err) { /* line checks still use the docket payload */ }
    }
    const issues = docketLineIssues(state.order, lines, docket);
    if (issues.length) {
      showDocketOverFinishedModal(issues);
      return;
    }
  }
  try {
    state.docket = await api('/delivery-dockets/' + docket.id, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    renderDocketDetail();
    status('Saved ' + state.docket.number);
  } catch (err) {
    if (err.needs_finish || /not been released|Finished quantity not yet delivered/.test(err.message || '')) {
      const issues = docketLineIssues(state.order, lines, docket);
      showDocketOverFinishedModal(issues.length ? issues : [{
        label: 'This docket',
        quantity: '',
        allowed: err.allowed,
        unfinished: err.unfinished || [],
        plan: [],
        no_works: !err.needs_finish,
      }]);
    }
    if (warn) warn.textContent = err.message;
    else status(err.message, true);
  }
}

async function openInvoice(id) {
  await ensureDeliveryTerms();
  const row = await api('/invoices/' + id);
  state.invoice = row;
  revealSection('invoices');
  setRecordMode('invoices', true);
  renderInvoiceDetail(row);
}

function invoiceIsLocked(row) {
  return !!(row && (row.status === 'paid' || String(row.paid_at || '').trim()));
}

function invoiceLineRows(row, locked) {
  const adminLines = locked && isAdmin();
  return (row.lines || []).map((line, index) => {
    if (locked && !adminLines) {
      return `<tr>
        <td>${line.part_id ? recordAnchor('part', line.part_id, line.part_number || 'Part') : esc(line.part_number || '')}</td>
        <td>${esc(line.part_name || '')}</td>
        <td>${esc(line.quantity)}</td>
        <td>${esc(line.unit || '')}</td>
        <td class="right">${aud(line.unit_price || 0)}</td>
        <td class="right">${aud(line.line_total || 0)}</td>
      </tr>`;
    }
    if (adminLines) {
      return `<tr data-row="${index}" data-id="${line.id || ''}" data-admin-lines="1">
        <td>${line.part_id ? recordAnchor('part', line.part_id, line.part_number || 'Part') : esc(line.part_number || '')}</td>
        <td>${esc(line.part_name || '')}</td>
        <td><input class="inv-line inv-qty" type="number" step="any" min="0" value="${esc(line.quantity)}" aria-label="Quantity"></td>
        <td>${esc(line.unit || '')}</td>
        <td><input class="inv-line inv-price" type="number" step="0.01" value="${esc(line.unit_price || 0)}" aria-label="Unit price"></td>
        <td class="right inv-line-total">${aud(line.line_total || 0)}</td>
      </tr>`;
    }
    return `<tr data-row="${index}" data-id="${line.id || ''}">
      <td><input class="inv-line inv-part" value="${esc(line.part_number || '')}" aria-label="Part number"></td>
      <td><input class="inv-line inv-desc" value="${esc(line.part_name || '')}" aria-label="Description"></td>
      <td><input class="inv-line inv-qty" type="number" step="any" min="0" value="${esc(line.quantity)}" aria-label="Quantity"></td>
      <td><input class="inv-line inv-unit" value="${esc(line.unit || 'pcs')}" aria-label="Unit"></td>
      <td><input class="inv-line inv-price" type="number" step="0.01" value="${esc(line.unit_price || 0)}" aria-label="Unit price"></td>
      <td class="right inv-line-total">${aud(line.line_total || 0)}</td>
      <td><button type="button" class="btn-small btn-danger" data-action="remove-invoice-line" data-row="${index}">Remove</button></td>
    </tr>`;
  }).join('');
}

function invoiceSheet(row) {
  const locked = invoiceIsLocked(row);
  const adminLines = locked && isAdmin();
  const lines = invoiceLineRows(row, locked);
  const lock = locked ? ' disabled' : '';
  const xeroApproved = row.xero_status === 'AUTHORISED' || row.xero_status === 'PAID';
  const xeroNote = (locked || xeroApproved) && invoiceHasXeroMarker(row)
    ? '<p class="hint xero-skip-note">Xero is not updated.</p>'
    : '';
  const dockets = (row.docket_numbers && row.docket_numbers.length)
    ? (row.docket_ids || []).map((id, index) => recordAnchor('docket', id, row.docket_numbers[index] || 'Docket')).join(', ')
    : 'Not delivered';
  return `<div class="record-page">
    <div class="record-top">
      ${backButtonHtml()}
      <h1>${esc(row.invoice_number || 'Invoice')}</h1>
      ${statusPillHtml(row.status || 'draft')}
      <span class="record-spacer"></span>
      ${canEdit('invoices') ? '<button type="button" class="btn-primary" data-action="save-invoice">Save</button>' : ''}
      ${docActions('invoice')}
      ${xeroActions(row)}
      ${deleteButtonHtml('delete-invoice', row.id)}
    </div>
    ${docHead(row.company, 'Tax Invoice', row.invoice_number)}
    ${auditNote(row)}
    <p>${xeroBadge(row)}${row.last_error ? ' <span class="hint">' + esc(row.last_error) + '</span>' : ''}</p>
    <div class="grid-2">
      <p>Customer number ${row.customer_id ? customerPageLink(row.customer_id, row.customer_number || '—') : '—'}</p>
      <p>Customer name ${row.customer_id ? customerPageLink(row.customer_id, row.customer_name || '—') : '—'}</p>
      <p>SO number ${row.order_id ? recordAnchor('order', row.order_id, row.order_number || 'Order') : '—'}</p>
      <p>Dockets ${dockets}</p>
      ${hideMoney() ? '' : `<div><strong>Customer PO files</strong>${poFileRows(row.po_files, false)}</div>`}
    </div>
    ${locked && !adminLines ? '<p class="hint">This invoice is paid. Change the status away from Paid to edit it.</p>' : ''}
    ${adminLines ? '<p class="hint">Admin can edit quantity and unit price on this paid invoice.</p>' : ''}
    ${xeroNote}
    <div class="inline-row">
      <label class="field"><span>Status</span><select id="invoice-status">
        ${row.order_id ? '' : `<option value="unpaid" ${row.status === 'unpaid' ? 'selected' : ''}>Unpaid</option>`}
        <option value="draft" ${row.status === 'draft' ? 'selected' : ''}>Draft</option>
        <option value="sent" ${row.status === 'sent' ? 'selected' : ''}>Sent</option>
        <option value="paid" ${row.status === 'paid' ? 'selected' : ''}>Paid</option>
      </select></label>
      <label class="field"><span>Paid date</span><input id="invoice-paid" type="date" value="${esc(row.paid_at || '')}"></label>
      <label class="field"><span>Due date</span><input id="invoice-due" type="date" value="${esc((row.due_date || '').slice(0, 10))}"${lock}></label>
      <label class="field"><span>Invoice date</span><input id="invoice-date" type="date" value="${esc((row.invoice_date || '').slice(0, 10))}"${lock}></label>
      <label class="field"><span>Discount %</span><input id="invoice-discount" type="number" step="0.01" value="${esc(row.discount_pct || 0)}"${lock}></label>
      <label class="field"><span>Delivery terms</span>${locked ? termsSelect('invoice-terms', row.delivery_terms).replace('<select ', '<select disabled ') : termsSelect('invoice-terms', row.delivery_terms)}</label>
      <label class="field"><span>Customer PO</span><input id="invoice-po" value="${esc(row.customer_po || '')}"${lock}></label>
      <label class="field"><span>Reference</span><input id="invoice-reference" value="${esc(row.reference || '')}"${lock}></label>
    </div>
    <label class="field"><span>Billing address</span><textarea id="invoice-billing"${lock}>${esc(row.billing_address || '')}</textarea></label>
    <label class="field"><span>Shipping address</span><textarea id="invoice-shipping"${lock}>${esc(row.shipping_address || '')}</textarea></label>
    <label class="field"><span>Notes</span><textarea id="invoice-notes"${lock}>${esc(row.notes || '')}</textarea></label>
    <div class="table-scroll"><table class="dense"><thead><tr><th>Part number</th><th>Description</th><th>Quantity</th><th>Unit</th><th>Unit price AUD</th><th>Line total</th>${locked ? '' : '<th></th>'}</tr></thead><tbody id="invoice-lines">${lines || '<tr><td colspan="6">No lines</td></tr>'}</tbody></table></div>
    ${locked ? '' : '<button type="button" class="btn-secondary" data-action="add-invoice-line">+ Add line</button>'}
    <div class="totals-block">
      <div><span>Subtotal</span><span id="invoice-subtotal">${aud(row.subtotal || 0)}</span></div>
      <div><span>GST 10%</span><span id="invoice-gst">${aud(row.gst || 0)}</span></div>
      <div class="totals-grand"><span>Total AUD</span><span id="invoice-total">${aud(row.total || 0)}</span></div>
    </div>
  </div>`;
}

function readInvoiceLines() {
  return Array.from(document.querySelectorAll('#invoice-lines tr[data-row]')).map(row => {
    const qty = Number(row.querySelector('.inv-qty').value);
    const price = Number(row.querySelector('.inv-price').value);
    const part = row.querySelector('.inv-part');
    const desc = row.querySelector('.inv-desc');
    const unit = row.querySelector('.inv-unit');
    return {
      id: row.dataset.id ? Number(row.dataset.id) : null,
      part_number: part ? part.value : '',
      part_name: desc ? desc.value : '',
      quantity: qty,
      unit: unit ? unit.value : 'pcs',
      unit_price: price,
      line_total: Costing.round2((qty || 0) * (price || 0)),
    };
  });
}

function readInvoiceEditor() {
  const invoice = state.invoice;
  if (!invoice || (invoiceIsLocked(invoice) && !isAdmin())) return;
  if (invoiceIsLocked(invoice) && isAdmin()) {
    if (document.querySelector('#invoice-lines tr[data-row]')) invoice.lines = readInvoiceLines();
    return;
  }
  const value = id => { const el = document.getElementById(id); return el ? el.value : ''; };
  invoice.due_date = value('invoice-due');
  invoice.invoice_date = value('invoice-date');
  invoice.discount_pct = Number(value('invoice-discount')) || 0;
  invoice.delivery_terms = value('invoice-terms');
  invoice.customer_po = value('invoice-po');
  invoice.reference = value('invoice-reference');
  invoice.billing_address = value('invoice-billing');
  invoice.shipping_address = value('invoice-shipping');
  invoice.notes = value('invoice-notes');
  if (document.querySelector('#invoice-lines tr[data-row]')) invoice.lines = readInvoiceLines();
}

function refreshInvoiceTotals() {
  let subtotal = 0;
  document.querySelectorAll('#invoice-lines tr[data-row]').forEach(row => {
    const qty = Number(row.querySelector('.inv-qty').value) || 0;
    const price = Number(row.querySelector('.inv-price').value) || 0;
    const total = Costing.round2(qty * price);
    const cell = row.querySelector('.inv-line-total');
    if (cell) cell.textContent = aud(total);
    subtotal += total;
  });
  const discountPct = Number((document.getElementById('invoice-discount') || {}).value) || 0;
  const discount = Costing.round2(subtotal * discountPct / 100);
  const net = Costing.round2(subtotal - discount);
  const gst = Costing.round2(net * 0.1);
  const set = (id, amount) => { const el = document.getElementById(id); if (el) el.textContent = aud(amount); };
  set('invoice-subtotal', subtotal);
  set('invoice-gst', gst);
  set('invoice-total', Costing.round2(net + gst));
}

async function saveInvoice() {
  const invoice = state.invoice;
  if (!invoice) return;
  const statusValue = document.getElementById('invoice-status').value;
  let paidAt = document.getElementById('invoice-paid').value;
  if (statusValue !== 'paid') paidAt = '';
  const payload = { status: statusValue, paid_at: paidAt, row_version: invoice.row_version };
  if (!invoiceIsLocked(invoice)) {
    readInvoiceEditor();
    Object.assign(payload, {
      due_date: invoice.due_date,
      invoice_date: invoice.invoice_date,
      discount_pct: invoice.discount_pct,
      delivery_terms: invoice.delivery_terms,
      customer_po: invoice.customer_po,
      reference: invoice.reference,
      billing_address: invoice.billing_address,
      shipping_address: invoice.shipping_address,
      notes: invoice.notes,
      lines: readInvoiceLines(),
    });
  } else if (isAdmin()) {
    const lines = readInvoiceLines().map(line => ({
      id: line.id,
      quantity: line.quantity,
      unit_price: line.unit_price,
    }));
    const changed = lines.some(line => {
      const previous = (invoice.lines || []).find(row => Number(row.id) === Number(line.id));
      return !previous || Number(previous.quantity) !== line.quantity || Number(previous.unit_price || 0) !== line.unit_price;
    });
    if (changed) payload.lines = lines;
  }
  state.invoice = await api('/invoices/' + invoice.id, { method: 'PUT', body: JSON.stringify(payload) });
  renderInvoiceDetail(state.invoice);
  status('Saved ' + state.invoice.invoice_number);
  watchXeroPending(state.invoice);
}

function vendorPairs(company, withPayment) {
  const rows = [
    { label: 'Vendor', value: company.name || '' },
    { label: 'Address', value: company.address || '' },
    { label: 'Phone', value: company.phone || '' },
    { label: 'Website', value: company.website || '' },
    { label: 'E-mail', value: company.email || '' },
    { label: 'Reg. no.', value: company.abn ? 'ABN ' + company.abn : '' },
  ];
  if (withPayment) {
    const details = [company.payment_details || '', company.payment_note || ''].filter(Boolean).join('\n');
    rows.push({ label: 'Payment details', value: details });
  } else if (company.payment_note) {
    rows.push({ label: 'Payment details', value: company.payment_note });
  }
  return rows;
}

function priceColumns() {
  return [
    { key: 'part', label: 'Part #' },
    { key: 'description', label: 'Part description' },
    { key: 'qty', label: 'Quantity', align: 'right' },
    { key: 'price', label: 'Price per UoM', align: 'right', money: true },
    { key: 'total', label: 'Subtotal', align: 'right', money: true },
  ];
}

function moneyTotals(subtotal, discountPct) {
  const discount = Costing.round2((Number(subtotal) || 0) * (Number(discountPct) || 0) / 100);
  const net = Costing.round2((Number(subtotal) || 0) - discount);
  const gst = Costing.round2(net * 0.1);
  return { discount, net, gst, total: Costing.round2(net + gst) };
}

function readOpenPrintFields(kind) {
  if (kind === 'quote') readQuoteEditor();
  if (kind === 'order') readOrderEditor();
  if (kind === 'docket' && state.docket) {
    const date = document.getElementById('docket-date');
    const po = document.getElementById('docket-po');
    const packages = document.getElementById('docket-packages');
    const by = document.getElementById('docket-by');
    const terms = document.getElementById('docket-terms');
    const address = document.getElementById('docket-address');
    if (date) state.docket.docket_date = date.value;
    if (po) state.docket.customer_po = po.value;
    if (packages) state.docket.packages = packages.value;
    if (by) state.docket.delivered_by = by.value;
    if (terms) state.docket.delivery_terms = terms.value;
    if (address) state.docket.address = address.value;
  }
  if (kind === 'invoice' && state.invoice) {
    const set = (id, key, numeric) => {
      const el = document.getElementById(id);
      if (!el) return;
      state.invoice[key] = numeric ? (Number(el.value) || 0) : el.value;
    };
    set('invoice-due', 'due_date');
    set('invoice-discount', 'discount_pct', true);
    set('invoice-terms', 'delivery_terms');
    set('invoice-reference', 'reference');
    set('invoice-billing', 'billing_address');
    set('invoice-shipping', 'shipping_address');
  }
}

async function renderDocPrint(kind) {
  if (typeof Print === 'undefined') return;
  const company = state.company || {};
  const host = document.getElementById('print-root');
  let model = null;
  if (kind === 'quote' && state.quote && state.quote.id) {
    const quote = state.quote;
    const customer = (state.customers || []).find(row => row.id === Number(quote.customer_id)) || {};
    const rows = [];
    let last = '';
    let subtotal = 0;
    (quote.lines || []).forEach(line => {
      const section = String(line.section || '').trim();
      if (section && section !== last) {
        rows.push({ heading: section });
        last = section;
      }
      if (!line.part_id && !line.number && !line.name) return;
      const cost = lineCost(line);
      subtotal += cost.lineTotal || 0;
      rows.push({ part: line.number || '', description: currentPartDescription(line), notes: currentPartNotes(line), qty: line.quantity, price: cost.unitPrice, total: cost.lineTotal });
    });
    const totals = Costing.documentTotals([subtotal]);
    model = {
      title: 'Quotation ' + (quote.quote_number || ''),
      docNumber: quote.quote_number || '',
      party: customer,
      totalInc: Print.money(totals.total),
      left: [
        { label: 'Date', value: formatDateAU(quote.created_at) },
        { label: 'Due date', value: formatDateAU(quote.valid_until) },
        { label: 'Customer', value: customer.name || quote.customer_name || '' },
        { label: 'Address', value: customer.address || quote.customer_address || '' },
        { label: 'Phone', value: customer.phone || quote.customer_phone || '' },
        { label: 'Order', value: quote.order_number || 'TBC' },
        { label: 'Reference', value: quote.reference || '' },
        { label: 'Delivery terms', value: quote.delivery_terms || '' },
        { label: 'REQUESTED BY', value: quote.requested_by || customer.contact || quote.customer_contact || '' },
      ],
      right: vendorPairs(company, false),
      columns: priceColumns(),
      rows,
      totals: [
        { label: 'Subtotal (ex GST)', amount: Print.money(totals.subtotal) },
        { label: 'GST 10%', amount: Print.money(totals.gst) },
        { label: 'Total (inc GST)', amount: Print.money(totals.total), bold: true },
      ],
    };
  } else if (kind === 'order' && state.order && state.order.id) {
    const order = state.order;
    const customer = (state.customers || []).find(row => row.id === Number(order.customer_id)) || {};
    let subtotal = 0;
    const rows = (order.lines || []).filter(line => line.part_id || line.part_number).map(line => {
      const total = orderLineAmount(line);
      subtotal += total;
      return { part: line.part_number || '', description: currentPartDescription(line), delivery: formatDateAU(orderLineDue(line, order)), qty: line.quantity, price: line.unit_price, total };
    });
    const totals = Costing.documentTotals([subtotal]);
    model = {
      title: 'Order confirmation ' + (order.order_number || ''),
      docNumber: order.order_number || '',
      party: customer,
      totalInc: Print.money(totals.total),
      left: [
        { label: 'Date', value: formatDateAU(order.created_at) },
        { label: 'Due date', value: formatDateAU(order.due_date) },
        { label: 'Customer', value: customer.name || order.customer_name || '' },
        { label: 'Billing address', value: customer.address || order.customer_address || '' },
        { label: 'Shipping address', value: order.shipping_address || customer.address || '' },
        { label: 'Phone', value: customer.phone || order.customer_phone || '' },
        { label: 'Reference', value: order.customer_po || '' },
        { label: 'Quote', value: order.quote_number || '' },
        { label: 'Delivery terms', value: order.delivery_terms || '' },
      ],
      right: vendorPairs(company, false).filter(row => row.label !== 'Payment details'),
      columns: [
        { key: 'part', label: 'Part #' },
        { key: 'description', label: 'Part description' },
        { key: 'delivery', label: 'Delivery date' },
        { key: 'qty', label: 'Quantity', align: 'right' },
        { key: 'price', label: 'Price per UoM', align: 'right', money: true },
        { key: 'total', label: 'Subtotal', align: 'right', money: true },
      ],
      rows,
      totals: [
        { label: 'Subtotal (ex GST)', amount: Print.money(totals.subtotal) },
        { label: 'GST 10%', amount: Print.money(totals.gst) },
        { label: 'Total (inc GST)', amount: Print.money(totals.total), bold: true },
      ],
    };
  } else if (kind === 'invoice' && state.invoice) {
    const row = state.invoice;
    const companyNow = row.company && row.company.address ? row.company : company;
    let qty = 0;
    const rows = (row.lines || []).map(line => {
      qty += Number(line.quantity) || 0;
      return {
        part: line.part_number || '',
        description: line.part_name || '',
        delivery: formatDateAU(line.delivery_date),
        qty: line.quantity,
        price: line.unit_price,
        total: line.line_total,
      };
    });
    const money = moneyTotals(row.subtotal, row.discount_pct);
    model = {
      title: 'Tax Invoice ' + (row.invoice_number || ''),
      docNumber: row.invoice_number || '',
      customerPo: row.customer_po || '',
      party: (state.customers || []).find(item => item.id === Number(row.customer_id)) || {},
      totalInc: Print.money(row.total || 0),
      left: [
        { label: 'Date', value: formatDateAU(row.invoice_date) },
        { label: 'Due date', value: formatDateAU(row.due_date) },
        { label: 'Customer', value: row.customer_name || '' },
        { label: 'Billing address', value: row.billing_address || '' },
        { label: 'Shipping address', value: row.shipping_address || '' },
        { label: 'Phone', value: row.phone || '' },
        { label: 'Order', value: row.order_number || '' },
        { label: 'Reference', value: row.reference || row.customer_po || '' },
        { label: 'Delivery terms', value: row.delivery_terms || '' },
      ],
      right: vendorPairs(companyNow, true),
      columns: [
        { key: 'part', label: 'Part #' },
        { key: 'description', label: 'Part description' },
        { key: 'delivery', label: 'Delivery date' },
        { key: 'qty', label: 'Quantity', align: 'right' },
        { key: 'price', label: 'Price per UoM', align: 'right', money: true },
        { key: 'total', label: 'Subtotal', align: 'right', money: true },
      ],
      rows,
      totals: [
        { label: 'Discount', mid: (Number(row.discount_pct) || 0) + '%', amount: Print.money(money.discount) },
        { label: 'Total', mid: String(qty), amount: Print.money(row.subtotal || 0) },
        { label: 'Tax', mid: '10%', amount: Print.money(row.gst || money.gst) },
        { label: 'Total including tax', amount: Print.money(row.total || money.total), bold: true },
      ],
    };
  } else if (kind === 'docket' && state.docket) {
    const docket = state.docket;
    const stored = (state.customers || []).find(item => item.id === Number(docket.customer_id)) || {};
    model = {
      title: 'Delivery docket ' + (docket.number || ''),
      docNumber: docket.number || '',
      party: Object.assign({
        purchasing_email: docket.purchasing_email || '',
        purchasing_name: docket.purchasing_name || '',
        email: docket.email || '',
        contact: docket.contact || '',
      }, stored),
      left: [
        { label: 'Date', value: formatDateAU(docket.docket_date) },
        { label: 'Customer', value: docket.customer_name || '' },
        { label: 'Shipping address', value: docket.address || '' },
        { label: 'Phone', value: docket.phone || '' },
        { label: 'Order', value: docket.order_number || '' },
        { label: 'Reference', value: docket.customer_po || '' },
        { label: 'Delivery terms', value: docket.delivery_terms || '' },
        { label: 'Packages', value: docket.packages || '' },
        { label: 'Delivered by', value: docket.delivered_by || '' },
      ],
      right: vendorPairs(company, false).filter(row => row.label !== 'Payment details'),
      columns: [
        { key: 'part', label: 'Part #' },
        { key: 'description', label: 'Part description' },
        { key: 'ordered', label: 'Ordered', align: 'right' },
        { key: 'delivered', label: 'Delivered', align: 'right' },
        { key: 'unit', label: 'Unit' },
        { key: 'due', label: 'Due date' },
      ],
      rows: (docket.lines || []).map(line => ({
        part: line.part_number || '',
        description: line.part_name || '',
        ordered: line.ordered_qty == null ? '' : line.ordered_qty,
        delivered: line.quantity,
        unit: line.unit || '',
        due: formatDateAU(line.due_date),
      })),
      signatures: true,
      signed: docket.signed && docket.signature_data_url ? {
        name: docket.collector_name || docket.delivered_by || '',
        date: docket.signed_at_melbourne || formatDateAU(docket.signed_at),
        image: docket.signature_data_url,
      } : null,
      photosUrl: docket.has_photos && docket.photos_url ? docket.photos_url : '',
    };
  } else if (kind === 'po' && state.poDocument) {
    const po = state.poDocument;
    const supplier = (state.suppliers || []).find(item => item.id === Number(po.supplier_id)) || {};
    let subtotal = 0;
    const rows = (po.lines || []).map(line => {
      const total = Number(line.line_total) || (Number(line.quantity) || 0) * (Number(line.unit_price) || 0);
      subtotal += total;
      return { part: line.sku || '', description: line.name || '', qty: line.quantity, unit: line.unit || '', price: line.unit_price, total };
    });
    const totals = Costing.documentTotals([subtotal]);
    model = {
      title: 'Purchase order ' + (po.po_number || ''),
      docNumber: po.po_number || '',
      party: supplier,
      totalInc: Print.money(totals.total),
      left: [
        { label: 'Date', value: formatDateAU(po.created_at) },
        { label: 'Due date', value: formatDateAU(po.expected_date) },
        { label: 'Supplier', value: po.supplier || supplier.name || '' },
        { label: 'Address', value: supplier.address || '' },
        { label: 'Phone', value: supplier.phone || '' },
        { label: 'Delivery terms', value: po.delivery_terms || '' },
      ],
      right: vendorPairs(company, false).filter(item => item.label !== 'Payment details'),
      columns: [
        { key: 'part', label: 'Part #' },
        { key: 'description', label: 'Part description' },
        { key: 'qty', label: 'Quantity', align: 'right' },
        { key: 'unit', label: 'Unit' },
        { key: 'price', label: 'Price per UoM', align: 'right', money: true },
        { key: 'total', label: 'Subtotal', align: 'right', money: true },
      ],
      rows,
      totals: [
        { label: 'Subtotal (ex GST)', amount: Print.money(totals.subtotal) },
        { label: 'GST 10%', amount: Print.money(totals.gst) },
        { label: 'Total (inc GST)', amount: Print.money(totals.total), bold: true },
      ],
    };
  }
  if (!host || !model) return;
  model.logo = (company && company.logo_url) || '/img/aston-logo.png';
  model.logoAlt = (company && (company.trading_name || company.name)) || 'Aston Precision';
  model.footerTerms = company.trading_terms || (state.invoice && state.invoice.company && state.invoice.company.trading_terms) || '';
  model.footerThanks = company.footer_thanks || (state.invoice && state.invoice.company && state.invoice.company.footer_thanks) || '';
  if (kind === 'invoice' && state.invoice && state.invoice.company && state.invoice.company.trading_terms) {
    model.footerTerms = state.invoice.company.trading_terms;
    model.footerThanks = state.invoice.company.footer_thanks || '';
  }
  model.fileName = Print.fileName(model.docNumber);
  state.printModel = model;
  await layoutDocument(model);
  return model;
}

function measureDocument(stage) {
  const probe = stage.querySelector('.mm-probe');
  const mm = probe ? probe.getBoundingClientRect().height / 10 : 3.78;
  const content = mm * (210 - 14 - 14);
  const head = stage.querySelector('.doc-head-block');
  const thead = stage.querySelector('thead');
  const tail = stage.querySelector('.doc-tail');
  const rows = Array.from(stage.querySelectorAll('tr[data-row]')).map(row => row.getBoundingClientRect().height);
  return {
    rows,
    firstRoom: content - (head ? head.getBoundingClientRect().height : 0) - (thead ? thead.getBoundingClientRect().height : 0),
    nextRoom: content - (thead ? thead.getBoundingClientRect().height : 0),
    tail: tail ? tail.getBoundingClientRect().height : 0,
  };
}

async function layoutDocument(model) {
  const stage = document.getElementById('pdf-stage');
  const root = document.getElementById('print-root');
  if (!stage || typeof Print === 'undefined') return;
  stage.style.left = '0px';
  stage.innerHTML = Print.measureHtml(model);
  const metrics = measureDocument(stage);
  const slices = Print.planSlices(metrics.rows, metrics.firstRoom, metrics.nextRoom, metrics.tail);
  const html = Print.pagesHtml(model, slices);
  stage.innerHTML = html;
  if (root) root.innerHTML = html;
  stage.style.left = '-4000px';
}

async function ensurePrint(kind) {
  readOpenPrintFields(kind);
  if (!state.company || !state.company.address) {
    try { state.company = await api('/company'); } catch (err) { if (err.status !== 403) throw err; }
  }
  if (!state.customers || !state.customers.length) {
    try { state.customers = await api('/customers'); } catch (err) { /* email falls back to a blank recipient */ }
  }
  if (kind === 'po') {
    const chosen = document.getElementById('po-terms') || document.getElementById('po-detail-terms');
    if (chosen && state.poDocument) state.poDocument.delivery_terms = chosen.value;
  }
  if (kind === 'po' && (!state.suppliers || !state.suppliers.length)) {
    try { state.suppliers = await api('/suppliers'); } catch (err) { /* sales email falls back to the main supplier email */ }
  }
  return renderDocPrint(kind);
}

async function printDocument(kind) {
  const model = await ensurePrint(kind);
  if (!model) return;
  const previous = document.title;
  document.title = model.docNumber || previous;
  const restore = () => {
    document.title = previous;
    window.removeEventListener('afterprint', restore);
  };
  window.addEventListener('afterprint', restore);
  window.print();
}

async function downloadPdf(kind) {
  const model = await ensurePrint(kind);
  if (!model) return;
  const stage = document.getElementById('pdf-stage');
  if (!stage || typeof html2pdf === 'undefined') {
    status('Could not save the PDF', true);
    return;
  }
  const pages = Array.from(stage.querySelectorAll('.sheet-page'));
  if (!pages.length) {
    status('Could not save the PDF', true);
    return;
  }
  stage.style.left = '0px';
  try {
    const canvasOpts = {
      margin: 0,
      html2canvas: { scale: 2, backgroundColor: '#ffffff', scrollX: 0, scrollY: 0, useCORS: true },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' },
      pagebreak: { mode: ['avoid-all', 'css', 'legacy'], avoid: 'tr' },
      image: { type: 'jpeg', quality: 0.95 },
    };
    const pdf = await html2pdf().set(Object.assign({ filename: model.fileName }, canvasOpts)).from(pages[0]).toPdf().get('pdf');
    for (let index = 1; index < pages.length; index++) {
      const canvas = await html2pdf().set(canvasOpts).from(pages[index]).toCanvas().get('canvas');
      pdf.addPage('a4', 'landscape');
      pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, 297, 210);
    }
    pdf.save(model.fileName);
  } catch (err) {
    status('Could not save the PDF', true);
  } finally {
    stage.style.left = '-4000px';
  }
}

async function emailDocument(kind, popup) {
  const model = await ensurePrint(kind);
  if (!model) {
    if (popup) popup.close();
    return;
  }
  const who = Print.recipient(kind, model.party);
  const draft = Print.emailDraft({
    kind,
    number: model.docNumber,
    customerPo: model.customerPo || '',
    contactName: who.name,
    total: kind === 'docket' ? '' : model.totalInc,
    to: who.email,
    cc: kind === 'docket' ? Print.docketCc(hideMoney() ? 'workshop' : currentRole(), state.company) : '',
    company: state.company || {},
  });
  if (popup) popup.location = draft.url;
  else window.open(draft.url, '_blank', 'noopener');
  await downloadPdf(kind);
}

function captureDeliveryTerms() {
  const rows = Array.from(document.querySelectorAll('#delivery-terms-editor [data-term]'));
  if (!rows.length) return (state.deliveryTerms || []).map(row => ({ id: row.id, label: row.label }));
  return rows.map(row => ({
    id: row.dataset.term ? Number(row.dataset.term) : null,
    label: row.querySelector('input').value,
  }));
}

function renderDeliveryTermsEditor() {
  const host = document.getElementById('delivery-terms-editor');
  if (!host) return;
  const rows = (state.deliveryTerms || []).map((row, index) => `<div class="inline-row" data-term="${row.id || ''}">
      <input class="term-label" value="${esc(row.label || '')}" aria-label="Delivery term ${index + 1}">
      <button type="button" class="btn-small btn-secondary" data-action="term-up" data-index="${index}">Up</button>
      <button type="button" class="btn-small btn-secondary" data-action="term-down" data-index="${index}">Down</button>
      <button type="button" class="btn-small btn-danger" data-action="term-remove" data-index="${index}">Remove</button>
    </div>`).join('');
  host.innerHTML = rows + `<div class="inline-row"><input id="term-new" placeholder="New delivery term" aria-label="New delivery term"><button type="button" data-action="term-add">Add</button></div>
    <button type="button" data-action="term-save">Save delivery terms</button>`;
}

function editDeliveryTerms(action, index) {
  const terms = captureDeliveryTerms();
  const at = Number(index);
  if (action === 'term-add') {
    const input = document.getElementById('term-new');
    const label = input ? input.value.trim() : '';
    if (!label) { status('Enter a delivery term.', true); return; }
    terms.push({ id: null, label });
  } else if (action === 'term-remove') {
    terms.splice(at, 1);
  } else if (action === 'term-up' && at > 0) {
    const [row] = terms.splice(at, 1);
    terms.splice(at - 1, 0, row);
  } else if (action === 'term-down' && at < terms.length - 1) {
    const [row] = terms.splice(at, 1);
    terms.splice(at + 1, 0, row);
  }
  state.deliveryTerms = terms.map((row, order) => ({ id: row.id, label: row.label, sort_order: order + 1 }));
  renderDeliveryTermsEditor();
}

async function saveDeliveryTerms() {
  try {
    const saved = await api('/delivery-terms', {
      method: 'PUT',
      body: JSON.stringify({ terms: captureDeliveryTerms() }),
    });
    state.deliveryTerms = saved;
    state.refsLoaded = true;
    renderDeliveryTermsEditor();
    status('Delivery terms saved');
  } catch (err) { status(err.message, true); }
}

async function savePoTerms() {
  if (!state.poDocument) return;
  const chosen = document.getElementById('po-terms') || document.getElementById('po-detail-terms');
  if (!chosen) return;
  try {
    state.poDocument = await api('/purchase-orders/' + state.poDocument.id, {
      method: 'PUT',
      body: JSON.stringify({ delivery_terms: chosen.value }),
    });
    const listed = (state.purchaseOrders || []).find(row => row.id === state.poDocument.id);
    if (listed) listed.delivery_terms = state.poDocument.delivery_terms;
    status('Delivery terms saved');
  } catch (err) { status(err.message, true); }
}

async function loadCompany() {
  try {
    state.company = await api('/company');
    loadDocumentNumbers();
    const set = (id, value) => { const el = document.getElementById(id); if (el) el.value = value || ''; };
    set('co-name', state.company.name);
    set('co-trading', state.company.trading_name);
    set('co-address', state.company.address);
    set('co-phone', state.company.phone);
    set('co-website', state.company.website);
    set('co-email', state.company.email);
    set('co-abn', state.company.abn);
    set('co-payment', state.company.payment_details);
    set('co-note', state.company.payment_note);
    set('co-terms', state.company.trading_terms);
    set('co-thanks', state.company.footer_thanks);
    set('co-po-note', state.company.po_delivery_note);
    const logo = document.getElementById('co-logo');
    if (logo) {
      logo.src = state.company.logo_url || '/img/aston-logo.png';
      logo.alt = state.company.trading_name || state.company.name || 'Aston Precision';
    }
    if (typeof applyCompanyBranding === 'function') applyCompanyBranding(state.company);
    state.deliveryTerms = await api('/delivery-terms');
    renderDeliveryTermsEditor();
  } catch (err) { status(err.message, true); }
}

async function saveCompany() {
  try {
    const saved = await api('/company', {
      method: 'PUT',
      body: JSON.stringify({
        name: document.getElementById('co-name').value,
        trading_name: document.getElementById('co-trading').value,
        address: document.getElementById('co-address').value,
        phone: document.getElementById('co-phone').value,
        website: document.getElementById('co-website').value,
        email: document.getElementById('co-email').value,
        abn: document.getElementById('co-abn').value,
        payment_details: document.getElementById('co-payment').value,
        payment_note: document.getElementById('co-note').value,
        trading_terms: document.getElementById('co-terms').value,
        footer_thanks: document.getElementById('co-thanks').value,
        po_delivery_note: document.getElementById('co-po-note').value,
      }),
    });
    const file = document.getElementById('co-logo-file');
    if (file && file.files && file.files[0]) {
      const body = new FormData();
      body.append('logo', file.files[0]);
      const uploaded = await fetch('/api/company/logo', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
        body,
      });
      const payload = await uploaded.json().catch(() => ({}));
      if (!uploaded.ok) throw new Error(payload.error || 'Could not save the logo');
      state.company = payload;
      file.value = '';
    } else {
      state.company = saved;
    }
    await loadCompany();
    await loadDocumentNumbers();
    status('Company details saved');
  } catch (err) { status(err.message, true); }
}

function xeroStatusText(row) {
  const status = row && row.xero_status || '';
  if (row && row.last_error && status !== 'AUTHORISED' && status !== 'PAID' && status !== 'DRAFT') return 'Error';
  if (status === 'PAID') return 'Paid';
  if (status === 'AUTHORISED') return 'Approved';
  if (status === 'DRAFT') return 'Draft in Xero';
  if (status === 'PENDING') return 'Sending';
  if (row && row.last_error) return 'Error';
  return 'Not sent';
}

function xeroBadge(row) {
  const label = xeroStatusText(row);
  const kind = label === 'Error' ? 'error' : (label === 'Sending' ? 'wait' : (label === 'Not sent' ? '' : 'ok'));
  return '<span class="xero-badge ' + kind + '">' + esc(label) + '</span>';
}

function xeroActions(row) {
  const approved = row.xero_status === 'AUTHORISED' || row.xero_status === 'PAID';
  const send = approved ? '' : '<button type="button" data-action="send-xero">' + (row.xero_invoice_id ? 'Resend' : 'Send to Xero') + '</button>';
  const open = row.xero_invoice_id
    ? '<a href="https://go.xero.com/AccountsReceivable/View.aspx?InvoiceID=' + encodeURIComponent(row.xero_invoice_id) + '" target="_blank" rel="noopener">Open in Xero</a>'
    : '';
  return send + open;
}

function watchXeroPending(row) {
  if (!row || row.xero_status !== 'PENDING') return;
  const id = row.id;
  setTimeout(async () => {
    if (!state.invoice || state.invoice.id !== id) return;
    try {
      const fresh = await api('/invoices/' + id);
      if (state.invoice && state.invoice.id === fresh.id) {
        state.invoice = fresh;
        renderInvoiceDetail(fresh);
      }
    } catch (err) { /* the badge stays on Sending until the next open */ }
  }, 1600);
}

async function sendInvoiceToXero() {
  const invoice = state.invoice;
  if (!invoice) return;
  try {
    state.invoice = await api('/invoices/' + invoice.id + '/xero', { method: 'POST', body: '{}' });
    renderInvoiceDetail(state.invoice);
    status(state.invoice.xero_status === 'PENDING' ? 'Sending ' + state.invoice.invoice_number + ' to Xero' : (state.invoice.last_error || 'Xero updated'));
    watchXeroPending(state.invoice);
  } catch (err) { status(err.message, true); }
}

function fillXeroSelect(id, rows, value, valueKey, labelKey) {
  const select = document.getElementById(id);
  if (!select) return;
  const options = (rows || []).map(row => ({ value: row[valueKey] || '', label: (row[valueKey] || '') + (row[labelKey] ? ' — ' + row[labelKey] : '') }));
  if (value && !options.some(row => row.value === value)) options.unshift({ value, label: value });
  if (!options.length) options.push({ value: value || '', label: value || '' });
  select.innerHTML = options.map(row => '<option value="' + esc(row.value) + '"' + (row.value === value ? ' selected' : '') + '>' + esc(row.label) + '</option>').join('');
}

async function loadPickupSettings() {
  try {
    const drive = await api('/google-drive');
    const status = document.getElementById('drive-status');
    const redirect = document.getElementById('drive-redirect');
    const message = document.getElementById('drive-message');
    if (status) status.textContent = drive.connected ? ('Connected. Folder: ' + (drive.folder_url || drive.folder_name)) : (drive.configured ? 'Google Drive is not connected.' : 'Set GOOGLE_DRIVE_CLIENT_ID and GOOGLE_DRIVE_CLIENT_SECRET, then connect.');
    if (redirect) redirect.textContent = 'Redirect URI: ' + (drive.redirect_uri || '') + '. Scope: ' + (drive.scope || '');
    if (message) message.textContent = drive.last_error || '';
  } catch (err) { status(err.message, true); }
}

async function connectGoogleDrive() {
  try {
    const started = await api('/google-drive/connect', { method: 'POST', body: '{}' });
    if (started.url) location.href = started.url;
  } catch (err) { status(err.message, true); }
}

async function loadXero() {
  try {
    const row = await api('/xero');
    state.xero = row;
    document.getElementById('xero-mode').value = row.mode || 'custom';
    document.getElementById('xero-client-id').value = row.client_id || '';
    document.getElementById('xero-client-secret').value = '';
    document.getElementById('xero-client-secret').placeholder = row.secret_set ? 'Saved — enter a new secret to replace it' : 'Client secret';
    document.getElementById('xero-redirect').value = row.redirect_uri || '';
    const redirectHint = document.getElementById('xero-redirect-hint');
    if (redirectHint) redirectHint.textContent = row.redirect_uri || '';
    const scopes = document.getElementById('xero-scopes');
    if (scopes && row.scopes) scopes.textContent = 'Scopes: ' + row.scopes;
    document.getElementById('xero-auto').checked = !!row.auto_send;
    fillXeroSelect('xero-account', row.accounts, row.sales_account || '200', 'code', 'name');
    fillXeroSelect('xero-tax', row.tax_rates, row.tax_type || 'OUTPUT', 'tax_type', 'name');
    const purchaseAccounts = (row.accounts || []).filter(account => /EXPENSE|DIRECTCOSTS/i.test(account.type || ''));
    fillXeroSelect('xero-purchases', purchaseAccounts, row.purchases_account || '300', 'code', 'name');
    fillXeroSelect('xero-purchases-tax', row.tax_rates, row.purchases_tax_type || 'INPUT', 'tax_type', 'name');
    const reconnect = document.getElementById('xero-reconnect');
    if (reconnect) {
      reconnect.textContent = row.needs_reconnect ? (row.last_error || 'Reconnect') : '';
      reconnect.classList.toggle('hidden', !row.needs_reconnect);
    }
    document.getElementById('xero-connect').textContent = row.needs_reconnect ? 'Reconnect' : 'Connect to Xero';
    document.getElementById('xero-org').textContent = row.connected ? ('Connected to ' + (row.tenant_name || 'Xero')) : 'Not connected';
    document.getElementById('xero-message').textContent = row.needs_reconnect ? '' : (row.last_error || '');
  } catch (err) { status(err.message, true); }
}

function xeroPayload() {
  return {
    mode: document.getElementById('xero-mode').value,
    client_id: document.getElementById('xero-client-id').value,
    client_secret: document.getElementById('xero-client-secret').value,
    sales_account: document.getElementById('xero-account').value,
    tax_type: document.getElementById('xero-tax').value,
    purchases_account: document.getElementById('xero-purchases') ? document.getElementById('xero-purchases').value : '',
    purchases_tax_type: document.getElementById('xero-purchases-tax') ? document.getElementById('xero-purchases-tax').value : 'INPUT',
    auto_send: document.getElementById('xero-auto').checked,
  };
}

async function saveXero() {
  try {
    state.xero = await api('/xero', { method: 'PUT', body: JSON.stringify(xeroPayload()) });
    await loadXero();
    status('Xero settings saved');
  } catch (err) { status(err.message, true); }
}

async function connectXero() {
  try {
    const saved = await api('/xero', { method: 'PUT', body: JSON.stringify(xeroPayload()) });
    const result = await api('/xero/connect', { method: 'POST', body: JSON.stringify({ mode: saved.mode }) });
    if (result.url) { window.location = result.url; return; }
    await loadXero();
    status(result.tenant_name ? 'Connected to ' + result.tenant_name : 'Connected to Xero');
  } catch (err) { status(err.message, true); }
}

async function testXero() {
  try {
    const result = await api('/xero/test', { method: 'POST', body: '{}' });
    await loadXero();
    status(result.tenant_name ? 'Xero connection works — ' + result.tenant_name : 'Xero connection works');
  } catch (err) { status(err.message, true); }
}

async function syncXeroPayments() {
  try {
    const result = await api('/xero/payments', { method: 'POST', body: '{}' });
    status(result.error ? result.error : ('Payment sync updated ' + (result.updated || 0) + ' invoice' + ((result.updated || 0) === 1 ? '' : 's')));
  } catch (err) { status(err.message, true); }
}

function auditNote(row) {
  if (!row || (!row.created_by_name && !row.updated_by_name)) return '';
  return `<p class="hint audit-note">Created by ${esc(row.created_by_name || '—')}. Last edited by ${esc(row.updated_by_name || '—')}.</p>`;
}

let editingUserId = null;
let userPermDraft = null;
let userPermReset = false;

function emptyPermDraft(role) {
  const source = (accessCatalog && accessCatalog.defaults && accessCatalog.defaults[role]) || null;
  const pages = {};
  PAGE_GROUPS.forEach(group => group.pages.forEach(page => {
    const row = source && source.pages && source.pages[page.id] ? source.pages[page.id] : { view: role === 'admin', edit: role === 'admin' };
    pages[page.id] = { view: !!row.view, edit: !!row.edit };
  }));
  return { see_prices: source ? !!source.see_prices : role !== 'workshop', pages };
}

function clonePermDraft(access) {
  const draft = emptyPermDraft('office');
  draft.see_prices = !!(access && access.see_prices);
  PAGE_GROUPS.forEach(group => group.pages.forEach(page => {
    const row = access && access.pages && access.pages[page.id] ? access.pages[page.id] : {};
    draft.pages[page.id] = { view: !!row.view, edit: !!row.edit };
  }));
  return draft;
}

function permDraftMatchesRole(role) {
  const defaults = emptyPermDraft(role);
  if (!userPermDraft) return true;
  if (!!userPermDraft.see_prices !== !!defaults.see_prices) return false;
  return PAGE_GROUPS.every(group => group.pages.every(page => {
    const a = userPermDraft.pages[page.id] || {};
    const b = defaults.pages[page.id] || {};
    return !!a.view === !!b.view && !!a.edit === !!b.edit;
  }));
}

async function ensureAccessCatalog() {
  if (accessCatalog) return accessCatalog;
  accessCatalog = await api('/access-catalog');
  return accessCatalog;
}

function renderUserPermissions() {
  const host = document.getElementById('user-permissions');
  if (!host) return;
  const role = document.getElementById('user-role').value;
  if (role === 'admin') {
    host.innerHTML = '<p class="hint">Admins always have full access. Users management stays admin-only.</p>';
    return;
  }
  if (isKioskRole(role)) {
    host.innerHTML = '<p class="hint">' + (role === 'clock' ? 'Clock users can only sign in at /clock.' : 'Pickup users can only sign in at /pickup.') + '</p>';
    return;
  }
  if (!userPermDraft) userPermDraft = emptyPermDraft(role);
  const see = !!userPermDraft.see_prices;
  host.innerHTML = `<div class="perm-toolbar">
      <label><input type="checkbox" id="perm-see-prices" ${see ? 'checked' : ''}> See prices and costs</label>
      <button type="button" class="btn-secondary" id="perm-reset">Reset to role defaults</button>
      <span class="perm-note">${userPermReset || permDraftMatchesRole(role) ? 'Using ' + roleLabel(role) + ' defaults' : 'Custom permissions'}</span>
    </div>
    ${PAGE_GROUPS.map(group => {
      const allView = group.pages.every(page => userPermDraft.pages[page.id] && userPermDraft.pages[page.id].view);
      const allEdit = group.pages.every(page => userPermDraft.pages[page.id] && userPermDraft.pages[page.id].edit);
      return `<div class="perm-group" data-group="${group.id}">
        <h3><span>${esc(group.label)}</span>
          <label class="perm-note"><input type="checkbox" data-perm-all="${group.id}" data-kind="view" ${allView ? 'checked' : ''}> All view</label>
          <label class="perm-note"><input type="checkbox" data-perm-all="${group.id}" data-kind="edit" ${allEdit ? 'checked' : ''}> All edit</label>
        </h3>
        <table><thead><tr><th>Page</th><th class="tick">View</th><th class="tick">Edit</th></tr></thead><tbody>
          ${group.pages.map(page => {
            const row = userPermDraft.pages[page.id] || { view: false, edit: false };
            const locked = page.money && !see;
            return `<tr>
              <td>${esc(page.label)}${page.money ? ' <span class="perm-note">needs prices</span>' : ''}</td>
              <td class="tick"><input type="checkbox" data-perm-page="${page.id}" data-kind="view" ${row.view && !locked ? 'checked' : ''} ${locked ? 'disabled' : ''}></td>
              <td class="tick"><input type="checkbox" data-perm-page="${page.id}" data-kind="edit" ${row.edit && !locked ? 'checked' : ''} ${locked ? 'disabled' : ''}></td>
            </tr>`;
          }).join('')}
        </tbody></table>
      </div>`;
    }).join('')}`;
}

function readUserPermissionsFromForm() {
  if (!userPermDraft) return;
  const see = document.getElementById('perm-see-prices');
  if (see) userPermDraft.see_prices = see.checked;
  document.querySelectorAll('#user-permissions [data-perm-page]').forEach(input => {
    const page = input.dataset.permPage;
    if (!userPermDraft.pages[page]) userPermDraft.pages[page] = { view: false, edit: false };
    if (input.dataset.kind === 'view') userPermDraft.pages[page].view = input.checked;
    if (input.dataset.kind === 'edit') userPermDraft.pages[page].edit = input.checked;
    if (userPermDraft.pages[page].edit) userPermDraft.pages[page].view = true;
    if (!userPermDraft.pages[page].view) userPermDraft.pages[page].edit = false;
  });
}

function onUserPermissionChange(event) {
  const target = event.target;
  if (!target || !document.getElementById('user-permissions') || !document.getElementById('user-permissions').contains(target)) return;
  const role = document.getElementById('user-role').value;
  if (target.id === 'perm-reset') {
    userPermDraft = emptyPermDraft(role);
    userPermReset = true;
    renderUserPermissions();
    return;
  }
  if (target.id === 'perm-see-prices') {
    userPermDraft.see_prices = target.checked;
    userPermReset = false;
    renderUserPermissions();
    return;
  }
  if (target.dataset.permAll) {
    const group = PAGE_GROUPS.find(item => item.id === target.dataset.permAll);
    (group ? group.pages : []).forEach(page => {
      if (page.money && !userPermDraft.see_prices) return;
      if (target.dataset.kind === 'edit') {
        userPermDraft.pages[page.id] = { view: target.checked || userPermDraft.pages[page.id].view, edit: target.checked };
        if (target.checked) userPermDraft.pages[page.id].view = true;
        if (!target.checked) userPermDraft.pages[page.id].edit = false;
      } else {
        userPermDraft.pages[page.id] = { view: target.checked, edit: target.checked ? userPermDraft.pages[page.id].edit : false };
      }
    });
    userPermReset = false;
    renderUserPermissions();
    return;
  }
  if (target.dataset.permPage) {
    readUserPermissionsFromForm();
    if (target.dataset.kind === 'edit' && target.checked) userPermDraft.pages[target.dataset.permPage].view = true;
    if (target.dataset.kind === 'view' && !target.checked) userPermDraft.pages[target.dataset.permPage].edit = false;
    userPermReset = false;
    renderUserPermissions();
  }
}

async function loadUsers() {
  const [rows, views] = await Promise.all([api('/users'), listViews('users')]);
  state.users = rows;
  mountRows(document.getElementById('users-table'), 'users', [
    { key: 'username', label: 'Username', value: row => row.username || '', html: row => recordAnchor('user', row.id, row.username || '') },
    { key: 'full_name', label: 'Name', value: row => row.full_name || '', html: row => row.full_name ? recordAnchor('user', row.id, row.full_name) : '' },
    { key: 'email', label: 'Email', value: row => row.email || '' },
    { key: 'role', label: 'Role', value: row => row.role_label || roleLabel(row.role) },
    { key: 'active', label: 'Active', value: row => row.active ? 'Yes' : 'No' },
    { key: 'last_login', label: 'Last login', type: 'date', value: row => formatDateAU(row.last_login), sortValue: row => row.last_login || '' },
  ], rows, row => '#user/' + row.id, views);
}

async function showAddUser() {
  editingUserId = null;
  setRecordMode('users', true);
  document.getElementById('user-form').classList.remove('hidden');
  document.getElementById('user-form-title').textContent = 'New user';
  document.getElementById('user-username').value = '';
  document.getElementById('user-full-name').value = '';
  document.getElementById('user-email').value = '';
  document.getElementById('user-role').value = 'office';
  document.getElementById('user-active').checked = true;
  document.getElementById('user-password').value = '';
  document.getElementById('user-password-label').textContent = 'Initial password';
  document.getElementById('user-audit').textContent = '';
  document.getElementById('user-error').textContent = '';
  await ensureAccessCatalog();
  userPermDraft = emptyPermDraft('office');
  userPermReset = true;
  renderUserPermissions();
  document.getElementById('user-username').focus();
}

function cancelUserForm() {
  const leavingRecord = !isEmbed() && /^#user\//.test(location.hash || '');
  if (leavingRecord && !confirmLeave()) return;
  editingUserId = null;
  document.getElementById('user-form').classList.add('hidden');
  setRecordMode('users', false);
  markClean();
  if (leavingRecord) goBack();
}

async function fillUserForm(row) {
  editingUserId = row.id;
  setRecordMode('users', true);
  document.getElementById('user-form').classList.remove('hidden');
  document.getElementById('user-form-title').textContent = row.username;
  document.getElementById('user-username').value = row.username || '';
  document.getElementById('user-full-name').value = row.full_name || '';
  document.getElementById('user-email').value = row.email || '';
  document.getElementById('user-role').value = row.role || 'office';
  document.getElementById('user-active').checked = row.active !== false;
  document.getElementById('user-password').value = '';
  document.getElementById('user-password-label').textContent = 'New password';
  document.getElementById('user-audit').textContent = [row.created_by_name ? 'Created by ' + row.created_by_name : '', row.updated_by_name ? 'Last edited by ' + row.updated_by_name : ''].filter(Boolean).join('. ');
  document.getElementById('user-error').textContent = '';
  await ensureAccessCatalog();
  userPermDraft = row.permissions ? clonePermDraft(row.permissions) : clonePermDraft(row.access || emptyPermDraft(row.role || 'office'));
  userPermReset = !row.permissions;
  renderUserPermissions();
}

async function openUser(id) {
  const row = await api('/users/' + id);
  await fillUserForm(row);
  return true;
}

async function saveUser() {
  const error = document.getElementById('user-error');
  const body = {
    username: document.getElementById('user-username').value,
    full_name: document.getElementById('user-full-name').value,
    email: document.getElementById('user-email').value,
    role: document.getElementById('user-role').value,
    active: document.getElementById('user-active').checked,
  };
  if (body.role === 'admin' || isKioskRole(body.role) || userPermReset || permDraftMatchesRole(body.role)) body.permissions = null;
  else body.permissions = userPermDraft;
  if (userPermReset) body.reset_permissions = true;
  const password = document.getElementById('user-password').value;
  if (password) body.password = password;
  try {
    if (editingUserId) await api('/users/' + editingUserId, { method: 'PUT', body: JSON.stringify(body) });
    else await api('/users', { method: 'POST', body: JSON.stringify(body) });
    markClean();
    cancelUserForm();
    await loadUsers();
    status('User saved');
  } catch (err) {
    if (error) error.textContent = err.message || 'Could not save user';
  }
}

function worksHoursHtml(wo) {
  const rows = (wo.actual_hours || []).map(row => `<tr class="${row.needs_fix ? 'needs-fix' : ''}">
    <td>${esc(row.description || '')}</td>
    <td>${esc(row.quoted_hours)}</td>
    <td>${esc(row.actual_hours)}</td>
  </tr>`).join('');
  if (!rows) return '';
  return `<h3>Actual hours</h3><div class="table-scroll"><table class="dense"><thead><tr><th>Operation</th><th>Quoted hours</th><th>Actual hours</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function melbourneInput(iso) {
  if (!iso) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const map = {};
  parts.forEach(part => { map[part.type] = part.value; });
  return map.year + '-' + map.month + '-' + map.day + 'T' + map.hour + ':' + map.minute;
}

function melbourneIso(local) {
  if (!local) return '';
  const [date, time] = local.split('T');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 4; i += 1) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(utc));
    const map = {};
    parts.forEach(part => { map[part.type] = part.value; });
    const seen = Date.UTC(Number(map.year), Number(map.month) - 1, Number(map.day), Number(map.hour), Number(map.minute), Number(map.second));
    const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
    utc += wanted - seen;
  }
  return new Date(utc).toISOString();
}

async function loadAttendance() {
  const [people, hours, entries] = await Promise.all([
    api('/employees'),
    api('/attendance/hours'),
    api('/attendance/entries'),
    api('/attendance/board').then(board => {
      const root = document.getElementById('attendance-board');
      root.innerHTML = '<h2>Live board</h2><div class="attendance-board">' + (board.people || []).map(person => {
        const state = person.state === 'in' ? 'Clocked in' : person.state === 'break' ? 'On break' : 'Clocked out';
        const job = person.job ? (' · ' + person.job.works_number + ' ' + person.job.operation + (person.job.paused ? ' paused' : '')) : '';
        return '<div>' + esc(person.name) + ': ' + esc(state + job) + '</div>';
      }).join('') + '</div>';
    }),
  ]);
  state.attendanceEmployees = people;
  const options = people.map(row => '<option value="' + row.id + '">' + esc(row.name) + '</option>').join('');
  ['att-sheet-employee', 'att-entry-employee', 'att-job-employee', 'att-review-employee'].forEach(id => {
    const select = document.getElementById(id);
    if (select) select.innerHTML = options;
  });
  document.getElementById('attendance-employees').innerHTML = '<table class="dense"><thead><tr><th>Name</th><th>Active</th><th></th></tr></thead><tbody>' +
    people.map(row => '<tr><td>' + esc(row.name) + '</td><td>' + (row.active ? 'Yes' : 'No') + '</td><td><button type="button" class="btn-small" onclick="editAttendanceEmployee(' + row.id + ')">Edit</button></td></tr>').join('') +
    '</tbody></table>';
  const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  document.getElementById('attendance-hours').innerHTML = '<table class="dense"><thead><tr><th>Day</th><th>Work day</th><th>Start</th><th>End</th><th>Unpaid break (minutes)</th><th>Normal hours</th></tr></thead><tbody>' +
    (hours.days || []).map(day => '<tr><td>' + names[day.weekday - 1] + '</td><td><input type="checkbox" data-day="' + day.weekday + '" data-field="work" ' + (day.is_work_day ? 'checked' : '') + '></td><td><input type="time" data-day="' + day.weekday + '" data-field="start" value="' + esc(day.start_time) + '"></td><td><input type="time" data-day="' + day.weekday + '" data-field="end" value="' + esc(day.end_time) + '"></td><td><input type="number" min="0" step="1" data-day="' + day.weekday + '" data-field="break" value="' + esc(day.unpaid_break_min || 0) + '"></td><td>' + esc(day.normal_hours) + '</td></tr>').join('') +
    '</tbody></table><p>Weekly normal hours: ' + esc(hours.weekly_normal_hours) + '</p>';
  document.getElementById('att-cutoff').value = hours.job_cutoff || '18:00';
  document.getElementById('att-grace').value = hours.grace_minutes == null ? 15 : hours.grace_minutes;
  if (!document.getElementById('att-leave-from').value) {
    const week = melbourneWeek();
    document.getElementById('att-leave-from').value = week.from;
    document.getElementById('att-leave-to').value = week.to;
  }
  loadAttendanceLeave();
  loadAttendanceHolidays();
  loadAttendanceReviews();
  const employeeName = id => {
    const row = people.find(item => item.id === id);
    return row ? row.name : '';
  };
  const entryRows = (entries.entries || []).map(row => '<tr><td>' + esc(employeeName(row.employee_id)) + '</td><td>' + esc(row.kind) + '</td><td>' + esc(melbourneStampAU(row.started_at)) + '</td><td>' + esc(row.ended_at ? melbourneStampAU(row.ended_at) : 'Open') + '</td><td>' + (row.auto_clock_out ? 'Auto clock-out' : '') + '</td><td><button type="button" class="btn-small" onclick="editAttendanceEntry(' + row.id + ')">Edit</button> <button type="button" class="btn-small btn-danger" onclick="deleteAttendanceEntry(' + row.id + ')">Delete</button></td></tr>').join('');
  const jobRows = (entries.jobs || []).map(row => '<tr class="' + (row.needs_fix ? 'needs-fix' : '') + '"><td>' + esc(employeeName(row.employee_id)) + '</td><td>Job</td><td>' + esc(melbourneStampAU(row.started_at)) + '</td><td>' + esc(row.ended_at ? melbourneStampAU(row.ended_at) : 'Running') + '</td><td>' + (row.needs_fix ? 'Cut-off, needs fix' : '') + '</td><td><button type="button" class="btn-small" onclick="editAttendanceJob(' + row.id + ')">Edit</button> <button type="button" class="btn-small btn-danger" onclick="deleteAttendanceJob(' + row.id + ')">Delete</button></td></tr>').join('');
  document.getElementById('attendance-entries').innerHTML = '<table class="dense"><thead><tr><th>Employee</th><th>Kind</th><th>Start</th><th>End</th><th>Flag</th><th></th></tr></thead><tbody>' + entryRows + jobRows + '</tbody></table>';
  document.getElementById('attendance-audit').innerHTML = '<ul>' + (entries.audit || []).map(row => '<li>' + esc((row.created_at || '') + ' ' + (row.actor || '') + ' ' + (row.detail || '')) + '</li>').join('') + '</ul>';
  state.attendanceEntries = entries;
}

function editAttendanceEmployee(id) {
  const row = (state.attendanceEmployees || []).find(item => item.id === id);
  if (!row) return;
  document.getElementById('att-emp-id').value = row.id;
  document.getElementById('att-emp-name').value = row.name || '';
  document.getElementById('att-emp-pin').value = '';
  document.getElementById('att-emp-active').checked = row.active !== false;
}

async function saveAttendanceEmployee() {
  const id = document.getElementById('att-emp-id').value;
  const body = {
    name: document.getElementById('att-emp-name').value,
    pin: document.getElementById('att-emp-pin').value,
    active: document.getElementById('att-emp-active').checked,
  };
  if (id) await api('/employees/' + id, { method: 'PUT', body: JSON.stringify(body) });
  else await api('/employees', { method: 'POST', body: JSON.stringify(body) });
  document.getElementById('att-emp-id').value = '';
  document.getElementById('att-emp-name').value = '';
  document.getElementById('att-emp-pin').value = '';
  status('Employee saved');
  loadAttendance();
}

async function saveAttendanceHours() {
  const days = [1, 2, 3, 4, 5, 6, 7].map(weekday => ({
    weekday,
    is_work_day: document.querySelector('[data-day="' + weekday + '"][data-field="work"]').checked,
    start_time: document.querySelector('[data-day="' + weekday + '"][data-field="start"]').value,
    end_time: document.querySelector('[data-day="' + weekday + '"][data-field="end"]').value,
    unpaid_break_min: Number(document.querySelector('[data-day="' + weekday + '"][data-field="break"]').value || 0),
  }));
  await api('/attendance/hours', { method: 'PUT', body: JSON.stringify({ days, job_cutoff: document.getElementById('att-cutoff').value || '18:00', grace_minutes: Number(document.getElementById('att-grace').value) }) });
  status('Working hours saved');
  loadAttendance();
}

async function loadAttendanceTimesheet() {
  const employee = document.getElementById('att-sheet-employee').value;
  const from = document.getElementById('att-sheet-from').value;
  const to = document.getElementById('att-sheet-to').value || from;
  const sheet = await api('/attendance/timesheet?employee_id=' + encodeURIComponent(employee) + '&from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to));
  const codes = sheet.leave_by_code || {};
  const codeText = Object.keys(codes).map(code => code + ' ' + codes[code] + ' h').join(' · ') || 'none';
  const dayRows = (sheet.days || []).map(row => {
    const leave = row.leave ? (row.leave.overridden ? (row.leave.code + ' ' + row.leave.hours + ' h overridden') : (row.leave.code + ' ' + row.leave.hours + ' h')) : '';
    const holiday = row.public_holiday ? ('PH ' + row.public_holiday_hours + ' h · ' + row.public_holiday) : '';
    return '<tr><td>' + esc(formatDateAU(row.date)) + '</td><td>' + esc(leave) + '</td><td>' + esc(holiday) + '</td></tr>';
  }).join('');
  document.getElementById('attendance-timesheet').innerHTML = '<p>Attendance ' + esc(sheet.attendance_hours) + ' h · Break ' + esc(sheet.break_hours) + ' h · Job ' + esc(sheet.job_hours) + ' h · Unallocated ' + esc(sheet.unallocated_hours) + ' h</p>' +
    '<p>Leave ' + esc(sheet.leave_hours || 0) + ' h (' + esc(codeText) + ') · Public holiday ' + esc(sheet.public_holiday_hours || 0) + ' h</p>' +
    '<table class="dense"><thead><tr><th>Works order</th><th>Operation</th><th>Hours</th></tr></thead><tbody>' +
    (sheet.jobs || []).map(row => '<tr class="' + (row.needs_fix ? 'needs-fix' : '') + '"><td>' + esc(row.works_number) + '</td><td>' + esc(row.operation) + '</td><td>' + esc(row.hours) + '</td></tr>').join('') +
    '</tbody></table>' +
    '<table class="dense"><thead><tr><th>Date</th><th>Leave</th><th>Public holiday</th></tr></thead><tbody>' + dayRows + '</tbody></table>';
}

function melbourneStampAU(iso) {
  if (!iso) return '';
  const local = melbourneInput(iso);
  return formatDateAU(local.slice(0, 10)) + ' ' + local.slice(11, 16);
}

function melbourneWeek() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(new Date());
  const map = {};
  parts.forEach(part => { map[part.type] = part.value; });
  const weekday = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[map.weekday] || 1;
  const start = new Date(Date.UTC(Number(map.year), Number(map.month) - 1, Number(map.day)));
  start.setUTCDate(start.getUTCDate() - (weekday - 1));
  const end = new Date(start);
  end.setUTCDate(start.getUTCDate() + 6);
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

function leaveCodeOptions(selected) {
  const codes = [
    ['AL', 'AL Annual leave'],
    ['PL', 'PL Personal leave'],
    ['LIL', 'LIL Leave in lieu'],
    ['LOP', 'LOP Leave without pay'],
  ];
  return codes.map(row => '<option value="' + row[0] + '"' + (row[0] === selected ? ' selected' : '') + '>' + row[1] + '</option>').join('');
}

async function loadAttendanceReviews() {
  const data = await api('/attendance/reviews');
  state.attendanceReviews = data;
  const rows = (data.rows || []).map((row, index) => '<tr><td>' + esc(formatDateAU(row.date)) + '</td><td>' + esc(row.employee_name) + '</td><td>' + esc(row.scheduled_start + '–' + row.scheduled_end) + '</td><td>' + esc(melbourneStampAU(row.first_in)) + '</td><td>' + esc(row.last_out ? melbourneStampAU(row.last_out) : 'Open') + '</td><td><button type="button" class="btn-small" onclick="acceptAttendanceReview(' + row.employee_id + ', \'' + row.date + '\')">Accept actual times</button> <button type="button" class="btn-small" onclick="fillAttendanceReview(' + index + ')">Rearrange</button></td></tr>').join('');
  document.getElementById('attendance-reviews').innerHTML = '<table class="dense"><thead><tr><th>Date</th><th>Employee</th><th>Scheduled</th><th>First in</th><th>Last out</th><th></th></tr></thead><tbody>' + (rows || '<tr><td colspan="6">No days need review.</td></tr>') + '</tbody></table>';
  document.getElementById('attendance-resolutions').innerHTML = '<table class="dense"><thead><tr><th>Date</th><th>Employee</th><th>Resolution</th><th></th></tr></thead><tbody>' +
    ((data.resolutions || []).map(row => '<tr><td>' + esc(formatDateAU(row.date)) + '</td><td>' + esc(row.employee_name) + '</td><td>' + esc(row.resolution === 'rearranged' ? ('Rearranged ' + row.start_time + '–' + row.end_time) : 'Accepted actual times') + '</td><td><button type="button" class="btn-small btn-danger" onclick="deleteAttendanceReview(' + row.id + ')">Remove</button></td></tr>').join('') || '<tr><td colspan="4">No day resolutions.</td></tr>') +
    '</tbody></table>';
}

function fillAttendanceReview(index) {
  const row = ((state.attendanceReviews && state.attendanceReviews.rows) || [])[index];
  if (!row) return;
  document.getElementById('att-review-employee').value = row.employee_id;
  document.getElementById('att-review-date').value = row.date;
  document.getElementById('att-review-start').value = row.scheduled_start;
  document.getElementById('att-review-end').value = row.scheduled_end;
  document.getElementById('att-review-out').value = '';
  document.getElementById('att-review-date').scrollIntoView({ block: 'center' });
}

async function acceptAttendanceReview(employeeId, date) {
  await api('/attendance/reviews', { method: 'POST', body: JSON.stringify({ employee_id: employeeId, date, resolution: 'accepted' }) });
  status('Actual times accepted');
  loadAttendance();
}

async function saveAttendanceReview() {
  const clockOut = document.getElementById('att-review-out').value;
  await api('/attendance/reviews', { method: 'POST', body: JSON.stringify({
    employee_id: Number(document.getElementById('att-review-employee').value),
    date: document.getElementById('att-review-date').value,
    resolution: 'rearranged',
    start_time: document.getElementById('att-review-start').value,
    end_time: document.getElementById('att-review-end').value,
    clock_out: clockOut ? melbourneIso(clockOut) : '',
  }) });
  status('Rearranged times saved');
  loadAttendance();
}

async function deleteAttendanceReview(id) {
  if (!confirm('Remove this day resolution?')) return;
  await api('/attendance/reviews/' + id, { method: 'DELETE' });
  loadAttendance();
}

async function loadAttendanceLeave() {
  const from = document.getElementById('att-leave-from').value;
  const to = document.getElementById('att-leave-to').value || from;
  const data = await api('/attendance/leave/suggestions?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to));
  state.attendanceLeave = data;
  const rows = (data.rows || []).map((row, index) => {
    const leave = row.leave;
    const overridden = row.kind === 'overridden';
    const actions = overridden
      ? (leave ? '<button type="button" class="btn-small btn-danger" onclick="deleteAttendanceLeave(' + leave.id + ')">Delete</button>' : '')
      : '<button type="button" class="btn-small" onclick="saveAttendanceLeave(' + index + ')">Save</button>' + (leave ? ' <button type="button" class="btn-small btn-danger" onclick="deleteAttendanceLeave(' + leave.id + ')">Delete</button>' : '');
    return '<tr><td>' + esc(formatDateAU(row.date)) + '</td><td>' + esc(row.employee_name) + '</td><td>' + esc(row.reason) + '</td><td>' + esc(row.worked_hours) + '</td><td>' + esc(row.default_hours) + '</td>' +
      '<td><select data-leave="' + index + '" data-field="code"' + (overridden ? ' disabled' : '') + '>' + leaveCodeOptions(leave ? leave.code : 'AL') + '</select></td>' +
      '<td><input data-leave="' + index + '" data-field="hours" type="number" step="0.01" min="0.01" value="' + esc(leave ? leave.hours : row.default_hours) + '"' + (overridden ? ' disabled' : '') + '></td>' +
      '<td>' + actions + '</td></tr>';
  }).join('');
  document.getElementById('attendance-leave').innerHTML = '<table class="dense"><thead><tr><th>Date</th><th>Employee</th><th>Reason</th><th>Worked hours</th><th>Leave hours</th><th>Code</th><th>Hours</th><th></th></tr></thead><tbody>' +
    (rows || '<tr><td colspan="8">No leave days in this range.</td></tr>') + '</tbody></table>';
}

async function saveAttendanceLeave(index) {
  const row = ((state.attendanceLeave && state.attendanceLeave.rows) || [])[index];
  if (!row) return;
  const body = {
    employee_id: row.employee_id,
    date: row.date,
    code: document.querySelector('[data-leave="' + index + '"][data-field="code"]').value,
    hours: document.querySelector('[data-leave="' + index + '"][data-field="hours"]').value,
  };
  if (row.leave) await api('/attendance/leave/' + row.leave.id, { method: 'PUT', body: JSON.stringify(body) });
  else await api('/attendance/leave', { method: 'POST', body: JSON.stringify(body) });
  status('Leave saved');
  loadAttendanceLeave();
}

async function deleteAttendanceLeave(id) {
  if (!confirm('Delete this leave record?')) return;
  await api('/attendance/leave/' + id, { method: 'DELETE' });
  loadAttendanceLeave();
}

async function loadAttendanceHolidays() {
  const rows = await api('/attendance/holidays');
  state.attendanceHolidays = rows;
  document.getElementById('attendance-holidays').innerHTML = '<table class="dense"><thead><tr><th>Date</th><th>Name</th><th></th></tr></thead><tbody>' +
    ((rows || []).map(row => '<tr><td>' + esc(formatDateAU(row.date)) + '</td><td>' + esc(row.name) + '</td><td><button type="button" class="btn-small btn-danger" onclick="deleteAttendanceHoliday(' + row.id + ')">Delete</button></td></tr>').join('') || '<tr><td colspan="3">No public holidays.</td></tr>') +
    '</tbody></table>';
}

async function saveAttendanceHoliday() {
  await api('/attendance/holidays', { method: 'POST', body: JSON.stringify({
    date: document.getElementById('att-holiday-date').value,
    name: document.getElementById('att-holiday-name').value,
  }) });
  document.getElementById('att-holiday-date').value = '';
  document.getElementById('att-holiday-name').value = '';
  status('Public holiday saved');
  loadAttendanceHolidays();
  loadAttendanceLeave();
}

async function deleteAttendanceHoliday(id) {
  if (!confirm('Delete this public holiday?')) return;
  await api('/attendance/holidays/' + id, { method: 'DELETE' });
  loadAttendanceHolidays();
  loadAttendanceLeave();
}

function editAttendanceEntry(id) {
  const row = ((state.attendanceEntries && state.attendanceEntries.entries) || []).find(item => item.id === id);
  if (!row) return;
  document.getElementById('att-entry-id').value = row.id;
  document.getElementById('att-entry-employee').value = row.employee_id;
  document.getElementById('att-entry-kind').value = row.kind;
  document.getElementById('att-entry-start').value = melbourneInput(row.started_at);
  document.getElementById('att-entry-end').value = melbourneInput(row.ended_at);
}

async function saveAttendanceEntry() {
  const id = document.getElementById('att-entry-id').value;
  const body = {
    employee_id: Number(document.getElementById('att-entry-employee').value),
    kind: document.getElementById('att-entry-kind').value,
    started_at: melbourneIso(document.getElementById('att-entry-start').value),
    ended_at: melbourneIso(document.getElementById('att-entry-end').value),
  };
  if (id) await api('/attendance/entries/' + id, { method: 'PUT', body: JSON.stringify(body) });
  else await api('/attendance/entries', { method: 'POST', body: JSON.stringify(body) });
  document.getElementById('att-entry-id').value = '';
  status('Entry saved');
  loadAttendance();
}

async function deleteAttendanceEntry(id) {
  if (!confirm('Delete this entry?')) return;
  await api('/attendance/entries/' + id, { method: 'DELETE' });
  loadAttendance();
}

function editAttendanceJob(id) {
  const row = ((state.attendanceEntries && state.attendanceEntries.jobs) || []).find(item => item.id === id);
  if (!row) return;
  document.getElementById('att-job-id').value = row.id;
  document.getElementById('att-job-employee').value = row.employee_id;
  document.getElementById('att-job-wo').value = row.works_order_id;
  document.getElementById('att-job-op').value = row.operation_id;
  document.getElementById('att-job-start').value = melbourneInput(row.started_at);
  document.getElementById('att-job-end').value = melbourneInput(row.ended_at);
  document.getElementById('att-job-qty').value = row.finished_qty == null ? '' : row.finished_qty;
}

async function saveAttendanceJob() {
  const id = document.getElementById('att-job-id').value;
  const body = {
    employee_id: Number(document.getElementById('att-job-employee').value),
    works_order_id: Number(document.getElementById('att-job-wo').value),
    operation_id: Number(document.getElementById('att-job-op').value),
    started_at: melbourneIso(document.getElementById('att-job-start').value),
    ended_at: melbourneIso(document.getElementById('att-job-end').value),
    finished_qty: document.getElementById('att-job-qty').value,
    needs_fix: false,
  };
  if (id) await api('/attendance/jobs/' + id, { method: 'PUT', body: JSON.stringify(body) });
  else await api('/attendance/jobs', { method: 'POST', body: JSON.stringify(body) });
  document.getElementById('att-job-id').value = '';
  status('Job saved');
  loadAttendance();
}

async function deleteAttendanceJob(id) {
  if (!confirm('Delete this job entry?')) return;
  await api('/attendance/jobs/' + id, { method: 'DELETE' });
  loadAttendance();
}

function worksHoursHtml(wo) {
  const rows = (wo.actual_hours || []).map(row => `<tr class="${row.needs_fix ? 'needs-fix' : ''}">
    <td>${esc(row.description || '')}</td>
    <td>${esc(row.quoted_hours)}</td>
    <td>${esc(row.actual_hours)}</td>
  </tr>`).join('');
  if (!rows) return '';
  return `<h3>Actual hours</h3><div class="table-scroll"><table class="dense"><thead><tr><th>Operation</th><th>Quoted hours</th><th>Actual hours</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function melbourneInput(iso) {
  if (!iso) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const map = {};
  parts.forEach(part => { map[part.type] = part.value; });
  return map.year + '-' + map.month + '-' + map.day + 'T' + map.hour + ':' + map.minute;
}

function melbourneIso(local) {
  if (!local) return '';
  const [date, time] = local.split('T');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 4; i += 1) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(utc));
    const map = {};
    parts.forEach(part => { map[part.type] = part.value; });
    const seen = Date.UTC(Number(map.year), Number(map.month) - 1, Number(map.day), Number(map.hour), Number(map.minute), Number(map.second));
    const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
    utc += wanted - seen;
  }
  return new Date(utc).toISOString();
}

document.addEventListener('click', event => {
  const navToggle = event.target.closest && event.target.closest('#nav-toggle');
  if (navToggle) {
    setNavOpen(!document.body.classList.contains('nav-open'));
    return;
  }
  if (event.target.closest && event.target.closest('#nav-scrim')) {
    setNavOpen(false);
    return;
  }
  const cat = event.target.closest && event.target.closest('.top-cats [data-group]');
  if (cat) {
    event.preventDefault();
    const first = firstVisiblePage(cat.dataset.group);
    if (first) navigate('#' + first);
    if (phoneLayout()) setNavOpen(false);
    return;
  }
  const menuLink = event.target.closest && event.target.closest('.app-header a[href^="#"]');
  if (menuLink) {
    event.preventDefault();
    const panel = document.getElementById('user-menu-panel');
    if (panel) panel.classList.add('hidden');
    navigate(menuLink.getAttribute('href'));
    if (phoneLayout()) setNavOpen(false);
    return;
  }
  const card = event.target.closest && event.target.closest('table.list-table tbody tr, .record-card table tbody tr, .record-page table tbody tr');
  if (phoneLayout() && card && !event.target.closest('a, button, input, select, textarea, label')) {
    const link = card.querySelector('a[href^="#"]');
    if (link) {
      event.preventDefault();
      navigate(link.getAttribute('href'));
      return;
    }
  }
  const userBtn = event.target.closest && event.target.closest('#user-menu-btn');
  const panel = document.getElementById('user-menu-panel');
  if (userBtn && panel) {
    const open = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !open);
    userBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    return;
  }
  if (panel && !event.target.closest('.user-menu')) panel.classList.add('hidden');
  if (event.target.closest && event.target.closest('#logout-btn')) {
    if (!confirmLeave()) return;
    logout();
  }
  if (event.target.closest && event.target.closest('#kiosk-block-logout')) {
    logout();
  }
});

if (typeof SignIn !== 'undefined') {
  SignIn.bindPasswordToggle(document.getElementById('password'), document.getElementById('password-toggle'));
  SignIn.bindClearOnType([
    document.getElementById('username'),
    document.getElementById('password'),
  ], () => setLoginError(''));
}
installBackButtons();
installTableHeadStick();
applyRoleNav();
if (location.hash === '#clock') location.replace('/clock');
if (token) {
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  const start = isEmbed() ? loadRefs().then(() => openFromHash()) : api('/me').then(data => {
    sessionUser = data.user;
    if (showKioskBlock(sessionUser)) return;
    applyRoleNav();
    if (!location.hash) history.replaceState(null, '', location.pathname + location.search + '#dashboard');
    return loadSignedInBranding().then(() => applyRoute());
  });
  start.catch(() => {});
}
setInterval(() => {
  const board = document.getElementById('dashboard');
  if (!token || !board || board.classList.contains('hidden')) return;
  loadFloor();
}, 5 * 60 * 1000);
let holdReturn = '';

window.addEventListener('popstate', () => {
  const open = pageViews();
  if (open.length) {
    open[open.length - 1].classList.add('hidden');
    syncPageView();
  }
});

window.addEventListener('hashchange', () => {
  if (phoneLayout()) setNavOpen(false);
  if (!token) return;
  leftStartPage = true;
  if (holdReturn && (location.hash || '#dashboard') === holdReturn) {
    holdReturn = '';
    pageViews().forEach(el => el.classList.add('hidden'));
    syncPageView();
    const record = (location.hash || '').match(/^#(order|quote|part|bom|routing|customer|supplier|stock|po|mo|invoice|bill|wo|docket|user)\//);
    const section = record ? RECORD_SECTION[record[1]] : (location.hash || '#dashboard').slice(1);
    if (section && document.getElementById(section)) {
      revealSection(section);
      setRecordMode(section, true);
    }
    return;
  }
  if (isEmbed()) openFromHash();
  else applyRoute();
});

document.addEventListener('input', noteFormEvent);
document.addEventListener('change', noteFormEvent);
window.addEventListener('beforeunload', event => {
  const root = visibleFormRoot();
  const dirty = !!root && (pageViews().length ? viewDirty : formDirty);
  if (!dirty) return;
  event.preventDefault();
  event.returnValue = '';
});
