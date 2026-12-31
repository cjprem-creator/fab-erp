// Server-side access. Admin sees everything. Office and Workshop start from role
// defaults. A user row may store permission overrides; NULL keeps the role defaults.

const MONEY_KEYS = new Set([
  'unit_price', 'unit_cost', 'price', 'cost', 'total', 'line_total', 'subtotal', 'gst',
  'margin_pct', 'markup_pct', 'hourly_rate', 'net_cost', 'bom_cost', 'routing_cost',
  'fixed_cost', 'variable_cost', 'other_fixed_cost', 'other_variable_cost', 'piece_payment',
  'selling_prices', 'discount_pct', 'discount_amount', 'cost_breakdown', 'payment_details', 'payment_note',
  'yet_to_invoice', 'invoices',
  'material', 'labour', 'subcontract', 'setup', 'live', 'suppliers',
]);

const PO_FILE_KEYS = new Set(['po_files', 'po_attached']);

const ROLE_LABELS = { admin: 'Admin', office: 'Office', workshop: 'Workshop', clock: 'Clock', pickup: 'Pickup' };
const KIOSK_ROLES = new Set(['clock', 'pickup']);

const MONEY_PAGES = new Set(['quotes', 'invoices', 'bills', 'rates']);

const PAGE_GROUPS = [
  {
    id: 'sales',
    label: 'Sales',
    pages: [
      { id: 'orders', label: 'Orders' },
      { id: 'customers', label: 'CRM' },
      { id: 'quotes', label: 'Quotes', money: true },
      { id: 'dockets', label: 'Delivery dockets' },
      { id: 'invoices', label: 'Invoices', money: true },
    ],
  },
  {
    id: 'production',
    label: 'Production',
    pages: [
      { id: 'works', label: 'Works orders' },
      { id: 'parts', label: 'Parts' },
      { id: 'boms', label: 'BOMs' },
      { id: 'routings', label: 'Routings' },
      { id: 'production', label: 'Production' },
    ],
  },
  {
    id: 'purchasing',
    label: 'Purchasing',
    pages: [
      { id: 'procurement', label: 'Purchase orders' },
      { id: 'suppliers', label: 'Suppliers' },
      { id: 'stock', label: 'Stock' },
      { id: 'bills', label: 'Supplier bills', money: true },
    ],
  },
  {
    id: 'attendance',
    label: 'Time & attendance',
    pages: [
      { id: 'attendance', label: 'Time & attendance' },
    ],
  },
  {
    id: 'settings',
    label: 'Settings',
    pages: [
      { id: 'rates', label: 'Rates', money: true },
      { id: 'company', label: 'Company settings' },
      { id: 'xero', label: 'Xero' },
      { id: 'pickup', label: 'Pickup' },
    ],
  },
];

const PAGE_IDS = PAGE_GROUPS.flatMap(group => group.pages.map(page => page.id));

const PAGE_ROUTES = [
  { test: p => p.startsWith('/api/customers'), page: 'customers' },
  { test: p => p.startsWith('/api/suppliers'), page: 'suppliers' },
  { test: p => p.startsWith('/api/parts') || p.startsWith('/api/ap-laser') || p.startsWith('/api/costing'), page: 'parts' },
  { test: p => p.startsWith('/api/boms'), page: 'boms' },
  { test: p => p.startsWith('/api/routings'), page: 'routings' },
  { test: p => p.startsWith('/api/quotes'), page: 'quotes' },
  { test: p => p.startsWith('/api/orders'), page: 'orders' },
  { test: p => p.startsWith('/api/works-orders'), page: 'works' },
  { test: p => p.startsWith('/api/delivery-dockets'), page: 'dockets' },
  { test: p => p.startsWith('/api/invoices'), page: 'invoices' },
  { test: p => p.startsWith('/api/stock') || p.startsWith('/api/product-groups'), page: 'stock' },
  { test: p => p.startsWith('/api/purchase-orders') || p.startsWith('/api/goods-receipts'), page: 'procurement' },
  { test: p => p.startsWith('/api/supplier-bills'), page: 'bills' },
  { test: p => p.startsWith('/api/manufacturing-orders'), page: 'production' },
  { test: p => p.startsWith('/api/attendance') || p.startsWith('/api/employees'), page: 'attendance' },
  { test: p => p.startsWith('/api/rates') || p.startsWith('/api/workstation-groups') || p.startsWith('/api/settings/'), page: 'rates' },
  { test: p => p.startsWith('/api/company') || p.startsWith('/api/document-numbers') || p.startsWith('/api/delivery-terms'), page: 'company' },
  { test: p => p.startsWith('/api/xero'), page: 'xero' },
  { test: p => p.startsWith('/api/google-drive'), page: 'pickup' },
];

function roleLabel(role) {
  return ROLE_LABELS[role] || role || '';
}

function isKioskRole(role) {
  return KIOSK_ROLES.has(role);
}

function emptyPages() {
  const pages = {};
  PAGE_IDS.forEach(id => { pages[id] = { view: false, edit: false }; });
  return pages;
}

function tick(pages, id, view, edit) {
  pages[id] = { view: !!view, edit: !!edit && !!view };
}

function roleDefaults(role) {
  const pages = emptyPages();
  if (role === 'admin') {
    PAGE_IDS.forEach(id => tick(pages, id, true, true));
    return { see_prices: true, pages };
  }
  if (role === 'office') {
    ['orders', 'customers', 'quotes', 'dockets', 'invoices',
      'works', 'parts', 'boms', 'routings',
      'procurement', 'suppliers', 'stock', 'bills'].forEach(id => tick(pages, id, true, true));
    tick(pages, 'rates', true, false);
    return { see_prices: true, pages };
  }
  if (role === 'workshop') {
    ['parts', 'boms', 'routings', 'orders', 'dockets', 'procurement'].forEach(id => tick(pages, id, true, false));
    tick(pages, 'works', true, true);
    return { see_prices: false, pages };
  }
  return { see_prices: false, pages };
}

function cloneAccess(access) {
  const pages = emptyPages();
  PAGE_IDS.forEach(id => {
    const row = access.pages && access.pages[id] ? access.pages[id] : {};
    tick(pages, id, row.view, row.edit);
  });
  return { see_prices: !!access.see_prices, pages };
}

function normalizePermissions(value) {
  if (value == null || value === '') return null;
  let raw = value;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (err) { return null; }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const pages = emptyPages();
  const source = raw.pages && typeof raw.pages === 'object' ? raw.pages : {};
  PAGE_IDS.forEach(id => {
    const row = source[id] || {};
    const edit = row.edit === true || row.edit === 'true' || row.edit === 1;
    const view = edit || row.view === true || row.view === 'true' || row.view === 1;
    tick(pages, id, view, edit);
  });
  return { see_prices: raw.see_prices === true || raw.see_prices === 'true' || raw.see_prices === 1, pages };
}

function sameAccess(left, right) {
  if (!!left.see_prices !== !!right.see_prices) return false;
  return PAGE_IDS.every(id => {
    const a = left.pages[id] || {};
    const b = right.pages[id] || {};
    return !!a.view === !!b.view && !!a.edit === !!b.edit;
  });
}

function storedPermissions(role, incoming) {
  if (role === 'admin' || isKioskRole(role)) return null;
  if (incoming == null) return null;
  const normalized = normalizePermissions(incoming);
  if (!normalized) return null;
  if (sameAccess(normalized, roleDefaults(role))) return null;
  return normalized;
}

function applyMoneyLock(access) {
  if (access.see_prices) return access;
  MONEY_PAGES.forEach(id => tick(access.pages, id, false, false));
  return access;
}

function effective(user) {
  const role = (user && user.role) || '';
  if (role === 'admin') {
    const access = roleDefaults('admin');
    access.custom = false;
    access.admin = true;
    access.workshop_actions = false;
    return access;
  }
  const stored = normalizePermissions(user && user.permissions);
  const access = cloneAccess(stored || roleDefaults(role));
  applyMoneyLock(access);
  tick(access.pages, 'company', false, false);
  access.custom = !!stored;
  access.admin = false;
  access.workshop_actions = role === 'workshop';
  access.role = role;
  return access;
}

function canView(access, page) {
  return !!(access && access.pages && access.pages[page] && access.pages[page].view);
}

function canEdit(access, page) {
  return !!(access && access.pages && access.pages[page] && access.pages[page].edit);
}

function canSeePrices(user) {
  return !!effective(user).see_prices;
}

function asUser(userOrRole) {
  if (!userOrRole) return { role: '', permissions: null };
  if (typeof userOrRole === 'string') return { role: userOrRole, permissions: null };
  return userOrRole;
}

function stripKeys(value, keys) {
  if (Array.isArray(value)) return value.map(item => stripKeys(item, keys));
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  const out = {};
  Object.keys(value).forEach(key => {
    if (keys.has(key)) return;
    out[key] = stripKeys(value[key], keys);
  });
  return out;
}

function stripWorkshop(value) {
  return stripKeys(value, MONEY_KEYS);
}

function stripPoFiles(value) {
  return stripKeys(value, PO_FILE_KEYS);
}

function stripSensitive(value, options) {
  const hideMoney = !options || options.money !== false;
  const hidePo = !options || options.po !== false;
  let out = value;
  if (hideMoney) out = stripWorkshop(out);
  if (hidePo) out = stripPoFiles(out);
  return out;
}

function isRead(method) {
  return method === 'GET' || method === 'HEAD';
}

function alwaysAllowed(method, path) {
  if (path === '/api/me' || path === '/api/me/password' || path === '/api/login' || path === '/api/dashboard') return true;
  if (path === '/api/list-modes' || path.startsWith('/api/saved-views') || path === '/api/refs') return true;
  if (path === '/api/print/pdf') return true;
  if (path === '/api/company' && isRead(method)) return true;
  if (path === '/api/delivery-terms' && isRead(method)) return true;
  return false;
}

function adminOnly(path) {
  if (path.startsWith('/api/users') || path.startsWith('/api/admin') || path === '/api/access-catalog') return true;
  if (path === '/api/company' || path.startsWith('/api/company/')) return true;
  return false;
}

function lookupAllowed(access, user, method, path) {
  if (!isRead(method)) return false;
  const view = page => canView(access, page);
  if (path.startsWith('/api/customers')) {
    return view('customers') || canEdit(access, 'quotes') || canEdit(access, 'orders') || canEdit(access, 'invoices');
  }
  if (path.startsWith('/api/parts')) {
    return view('parts') || view('boms') || view('routings') || view('quotes') || view('orders') || view('works') || view('dockets') || view('invoices') || view('production');
  }
  if (path.startsWith('/api/boms')) return view('boms') || view('parts') || view('quotes');
  if (path.startsWith('/api/routings')) return view('routings') || view('parts') || view('quotes');
  if (path.startsWith('/api/stock')) {
    return view('stock') || view('procurement') || view('parts') || view('boms') || view('works') || view('production');
  }
  if (path.startsWith('/api/suppliers')) {
    return view('suppliers') || canEdit(access, 'procurement') || view('bills') || canEdit(access, 'stock');
  }
  if (path.startsWith('/api/product-groups')) {
    return view('stock') || view('parts') || view('procurement') || view('production') || view('boms');
  }
  if (path.startsWith('/api/workstation-groups')) {
    return view('parts') || view('routings') || view('production') || view('rates') || view('works');
  }
  if (path.startsWith('/api/rates')) {
    return view('rates') || (access.see_prices && (view('parts') || view('quotes') || view('routings')));
  }
  if (path.startsWith('/api/orders')) {
    return view('orders') || view('works') || view('dockets') || view('invoices');
  }
  if (path.startsWith('/api/quotes')) return view('quotes');
  if (path.startsWith('/api/works-orders')) return view('works') || view('orders') || view('dockets');
  if (path.startsWith('/api/delivery-dockets')) return view('dockets') || view('orders') || view('invoices');
  if (path.startsWith('/api/invoices')) return view('invoices');
  if (path.startsWith('/api/purchase-orders')) return view('procurement') || view('bills');
  if (path.startsWith('/api/manufacturing-orders')) {
    return view('production') || (!access.custom && user.role === 'office');
  }
  return false;
}

function workshopAction(access, user, method, path) {
  if (!access.workshop_actions || user.role !== 'workshop') return false;
  const page = pageFor(path);
  if (page && !pageAtDefault(user, page)) return false;
  if (canView(access, 'dockets') && method === 'POST' && (path === '/api/delivery-dockets' || /^\/api\/orders\/\d+\/delivery-dockets$/.test(path))) {
    return true;
  }
  if (canView(access, 'works') && path.startsWith('/api/works-orders') && method !== 'DELETE') return true;
  if (canView(access, 'procurement') && (method === 'GET' || method === 'POST') && /^\/api\/purchase-orders\/\d+\/receipts$/.test(path)) {
    return true;
  }
  return false;
}

function pageFor(path) {
  const found = PAGE_ROUTES.find(route => route.test(path));
  return found ? found.page : '';
}

// Exact c87bab5 role rules. Used whenever a page is still at its role default.
function roleAllowed(role, method, path) {
  if (role === 'admin') return true;
  const p = String(path || '').split('?')[0];
  if (p === '/api/me' || p === '/api/me/password' || p === '/api/login' || p === '/api/dashboard') return true;
  if (p === '/api/list-modes' || p.startsWith('/api/saved-views') || p === '/api/refs') return true;
  if (p === '/api/print/pdf') return true;
  if (p === '/api/delivery-terms') return method === 'GET';
  if (p === '/api/company') return method === 'GET';
  if (p.startsWith('/api/users') || p.startsWith('/api/company') || p.startsWith('/api/xero') || p.startsWith('/api/admin') || p.startsWith('/api/document-numbers') || p.startsWith('/api/google-drive') || p.startsWith('/api/pickup/devices')) return false;
  if (p.startsWith('/api/attendance') || p.startsWith('/api/employees')) return false;
  if (p.startsWith('/api/supplier-bills')) return role === 'office';
  if (p.startsWith('/api/settings/')) return false;
  if (p.startsWith('/api/rates')) return role === 'office' && method === 'GET';
  if (p.startsWith('/api/manufacturing-orders')) return role === 'office';
  if (p.startsWith('/api/workstation-groups') || p.startsWith('/api/product-groups')) {
    return method === 'GET' || role === 'office';
  }
  if (role === 'office') return true;
  if (method === 'GET' && (p.startsWith('/api/parts') || p.startsWith('/api/boms') || p.startsWith('/api/routings') || p.startsWith('/api/stock') || p.startsWith('/api/product-groups') || p.startsWith('/api/workstation-groups'))) return true;
  if (p.startsWith('/api/works-orders')) return method === 'GET' || method === 'PUT' || method === 'POST';
  if (p.startsWith('/api/delivery-dockets') && (method === 'GET' || method === 'POST')) return true;
  if (method === 'POST' && /^\/api\/orders\/\d+\/delivery-dockets$/.test(p)) return true;
  if (method === 'GET' && (p === '/api/orders' || p === '/api/orders/lines')) return true;
  if (method === 'GET' && (p === '/api/purchase-orders' || p === '/api/purchase-orders/lines')) return true;
  if (method === 'GET' && /^\/api\/purchase-orders\/\d+$/.test(p)) return true;
  if ((method === 'GET' || method === 'POST') && /^\/api\/purchase-orders\/\d+\/receipts$/.test(p)) return true;
  if (method === 'GET' && /^\/api\/goods-receipts\/\d+$/.test(p)) return true;
  if (method === 'GET' && /^\/api\/orders\/\d+$/.test(p)) return true;
  return false;
}

function pageAtDefault(user, page) {
  if (!page) return true;
  const role = (user && user.role) || '';
  if (role === 'admin') return true;
  const access = effective(user);
  const defaults = roleDefaults(role);
  const current = access.pages[page] || {};
  const base = defaults.pages[page] || {};
  return !!current.view === !!base.view && !!current.edit === !!base.edit;
}

function customAllowed(user, method, path) {
  const access = effective(user);
  const verb = String(method || 'GET').toUpperCase();
  const p = String(path || '').split('?')[0];
  if (workshopAction(access, user, verb, p)) return true;
  if (lookupAllowed(access, user, verb, p)) return true;
  if ((p.startsWith('/api/orders/') && p.includes('/po-files')) && !access.see_prices) return false;
  if (p.startsWith('/api/costing') || p.startsWith('/api/ap-laser')) {
    if (isRead(verb)) return canView(access, 'parts') || canView(access, 'quotes');
    return canEdit(access, 'parts') || canEdit(access, 'quotes');
  }
  if (p.startsWith('/api/workstation-groups') && !isRead(verb)) {
    return canEdit(access, 'rates') || canEdit(access, 'parts') || canEdit(access, 'routings');
  }
  if (p.startsWith('/api/product-groups') && !isRead(verb)) {
    return canEdit(access, 'stock') || canEdit(access, 'parts');
  }
  const page = pageFor(p);
  if (!page) return false;
  if (MONEY_PAGES.has(page) && !access.see_prices) return false;
  if (isRead(verb)) return canView(access, page);
  return canEdit(access, page);
}

function invoiceTightened(user, method, path) {
  const p = String(path || '').split('?')[0];
  return !canSeePrices(user) && String(method || '').toUpperCase() === 'POST' && /^\/api\/delivery-dockets\/\d+\/invoice$/.test(p);
}

function allowed(userOrRole, method, path) {
  const user = asUser(userOrRole);
  const role = user.role;
  if (role === 'admin') return true;
  const p = String(path || '').split('?')[0];
  const verb = String(method || 'GET').toUpperCase();
  if (isKioskRole(role)) return p === '/api/me';
  if (alwaysAllowed(verb, p)) return true;
  if (adminOnly(p) && !(p === '/api/company' && isRead(verb))) return false;
  if (invoiceTightened(user, verb, p)) return false;
  const page = pageFor(p);
  if (pageAtDefault(user, page)) return roleAllowed(role, verb, p);
  return customAllowed(user, verb, p);
}

function catalog() {
  return {
    groups: PAGE_GROUPS,
    money_pages: [...MONEY_PAGES],
    defaults: {
      admin: roleDefaults('admin'),
      office: roleDefaults('office'),
      workshop: roleDefaults('workshop'),
      clock: roleDefaults('clock'),
      pickup: roleDefaults('pickup'),
    },
  };
}

function publicAccess(user) {
  const access = effective(user);
  return {
    see_prices: access.see_prices,
    pages: access.pages,
    custom: !!access.custom,
    admin: !!access.admin,
    workshop_actions: !!access.workshop_actions,
  };
}

module.exports = {
  MONEY_KEYS,
  PO_FILE_KEYS,
  ROLE_LABELS,
  KIOSK_ROLES,
  MONEY_PAGES,
  PAGE_GROUPS,
  PAGE_IDS,
  roleLabel,
  isKioskRole,
  roleDefaults,
  normalizePermissions,
  storedPermissions,
  effective,
  canView,
  canEdit,
  canSeePrices,
  stripWorkshop,
  stripPoFiles,
  stripSensitive,
  allowed,
  roleAllowed,
  pageAtDefault,
  catalog,
  publicAccess,
};
