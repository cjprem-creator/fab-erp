const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const access = require('../lib/access');

function oldAllowed(role, method, pathName) {
  if (role === 'admin') return true;
  const p = String(pathName || '').split('?')[0];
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

function registeredApiRoutes() {
  const src = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const routes = [];
  const pattern = /app\.(get|post|put|delete|patch)\('(\/api\/[^']+)'([^)]*)\)/g;
  let match;
  while ((match = pattern.exec(src))) {
    if (!match[3].includes('authenticate') || match[3].includes('authenticatePickup') || match[3].includes('authenticateClock')) continue;
    routes.push({
      method: match[1].toUpperCase(),
      path: match[2].replace(/:[A-Za-z]+/g, '1'),
    });
  }
  return routes;
}

function expectedDefault(role, method, pathName) {
  if (pathName === '/api/access-catalog') return false;
  let ok = oldAllowed(role, method, pathName);
  if (ok && role === 'workshop' && method === 'POST' && /^\/api\/delivery-dockets\/\d+\/invoice$/.test(pathName)) return false;
  return ok;
}

process.env.DATABASE_URL = process.env.PERMISSIONS_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_permissions';
process.env.JWT_SECRET = 'permissions-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

const { app, ready } = require('../server');

let base;
let server;
let adminToken;

function keysOf(value, found) {
  const set = found || new Set();
  if (Array.isArray(value)) value.forEach(item => keysOf(item, set));
  else if (value && typeof value === 'object') {
    Object.keys(value).forEach(key => {
      set.add(key);
      keysOf(value[key], set);
    });
  }
  return set;
}

async function call(method, urlPath, body, token) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

async function login(username, password) {
  const result = await call('POST', '/api/login', { username, password });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data;
}

test.before(async () => {
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  adminToken = (await login('admin', 'admin123')).token;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  const { store } = require('../server');
  await store.getPool().end();
});

test('role defaults match the current office and workshop access', () => {
  const office = access.roleDefaults('office');
  assert.equal(office.see_prices, true);
  assert.equal(office.pages.orders.edit, true);
  assert.equal(office.pages.rates.view, true);
  assert.equal(office.pages.rates.edit, false);
  assert.equal(office.pages.users, undefined);
  assert.equal(office.pages.attendance.view, false);
  const workshop = access.roleDefaults('workshop');
  assert.equal(workshop.see_prices, false);
  assert.equal(workshop.pages.parts.view, true);
  assert.equal(workshop.pages.parts.edit, false);
  assert.equal(workshop.pages.works.edit, true);
  assert.equal(workshop.pages.orders.view, true);
  assert.equal(workshop.pages.orders.edit, false);
  assert.equal(workshop.pages.quotes.view, false);
  assert.equal(access.allowed({ role: 'workshop', permissions: null }, 'POST', '/api/orders/1/delivery-dockets'), true);
  assert.equal(access.allowed({ role: 'workshop', permissions: null }, 'POST', '/api/purchase-orders/1/receipts'), true);
  assert.equal(access.allowed({ role: 'workshop', permissions: null }, 'PUT', '/api/works-orders/1'), true);
  assert.equal(access.allowed({ role: 'workshop', permissions: null }, 'GET', '/api/customers'), false);
  assert.equal(access.allowed({ role: 'office', permissions: null }, 'PUT', '/api/rates/1'), false);
  assert.equal(access.allowed({ role: 'office', permissions: null }, 'GET', '/api/users'), false);
  assert.equal(access.storedPermissions('office', office), null);
});

test('default office and workshop access matches the previous role rules on every API route', () => {
  const routes = registeredApiRoutes();
  assert.ok(routes.length > 80, 'expected the registered API routes');
  const mismatches = [];
  for (const role of ['office', 'workshop']) {
    for (const route of routes) {
      const actual = access.allowed({ role, permissions: null }, route.method, route.path);
      const expected = expectedDefault(role, route.method, route.path);
      if (actual !== expected) mismatches.push(role + ' ' + route.method + ' ' + route.path + ' got ' + actual + ' expected ' + expected);
    }
  }
  assert.deepEqual(mismatches, []);
  assert.equal(access.allowed({ role: 'workshop', permissions: null }, 'DELETE', '/api/works-orders/1'), false);
  assert.equal(access.allowed({ role: 'office', permissions: null }, 'POST', '/api/manufacturing-orders'), true);
  assert.equal(access.allowed({ role: 'office', permissions: null }, 'DELETE', '/api/manufacturing-orders/1'), true);
  assert.equal(access.allowed({ role: 'office', permissions: null }, 'GET', '/api/settings/quote-numbers'), false);
  assert.equal(access.allowed({
    role: 'workshop',
    permissions: { see_prices: false, pages: { quotes: { view: true, edit: false }, works: { view: true, edit: true }, parts: { view: true, edit: false }, boms: { view: true, edit: false }, routings: { view: true, edit: false }, orders: { view: true, edit: false }, dockets: { view: true, edit: false }, procurement: { view: true, edit: false } } },
  }, 'DELETE', '/api/works-orders/1'), false);
});

test('default office and workshop screens keep the previous controls', () => {
  const app = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert.match(app, /rates: \['admin'\]/);
  assert.match(app, /production: \['admin'\]/);
  assert.match(app, /function pageAtDefault\(page\)/);
  assert.match(app, /currentRole\(\) !== 'admin' && currentRole\(\) !== 'office'/);
  assert.match(app, /pageAtDefault\('works'\) \? currentRole\(\) === 'workshop'/);
  assert.match(app, /hideMoney\(\) \? '' : poAttachSection/);
  assert.match(app, /function orderInvoicesSection/);
  assert.match(app, /Total \(inc GST\)/);
  assert.match(app, /No invoices yet/);
  const invoicesFn = app.slice(app.indexOf('function orderInvoicesSection'), app.indexOf('function lineWorksList'));
  assert.equal(/ex GST/i.test(invoicesFn), false);
});

test.describe('permissions api', { concurrency: false }, () => {

test('existing users keep role defaults and the catalog stays admin-only', async () => {
  const created = await call('POST', '/api/users', {
    username: 'office.defaults', full_name: 'Office Defaults', role: 'office', password: 'office-defaults-1',
  }, adminToken);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.permissions, null);
  assert.equal(created.data.access.custom, false);
  assert.equal(created.data.access.see_prices, true);
  assert.equal(created.data.access.pages.quotes.edit, true);
  const catalog = await call('GET', '/api/access-catalog', null, adminToken);
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.data.groups.map(group => group.label), ['Sales', 'Production', 'Purchasing', 'Time & attendance', 'Settings']);
  const token = (await login('office.defaults', 'office-defaults-1')).token;
  const denied = await call('GET', '/api/access-catalog', null, token);
  assert.equal(denied.status, 403);
  const users = await call('GET', '/api/users', null, token);
  assert.equal(users.status, 403);
});

test('custom view-only access is enforced on the next request and lookups still work', async () => {
  const created = await call('POST', '/api/users', {
    username: 'viewer.orders', full_name: 'Order Viewer', role: 'office', password: 'viewer-orders-1',
    permissions: {
      see_prices: true,
      pages: {
        orders: { view: true, edit: false },
        parts: { view: true, edit: false },
      },
    },
  }, adminToken);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.access.custom, true);
  assert.equal(created.data.permissions.pages.orders.view, true);
  const session = await login('viewer.orders', 'viewer-orders-1');
  const token = session.token;
  assert.equal(session.user.access.pages.orders.edit, false);
  const orders = await call('GET', '/api/orders', null, token);
  assert.equal(orders.status, 200);
  const parts = await call('GET', '/api/parts', null, token);
  assert.equal(parts.status, 200);
  const customers = await call('GET', '/api/customers', null, token);
  assert.equal(customers.status, 403);
  const quotes = await call('GET', '/api/quotes', null, token);
  assert.equal(quotes.status, 403);
  const blocked = await call('POST', '/api/orders', { customer_id: 1, lines: [] }, token);
  assert.equal(blocked.status, 403);
  const company = await call('GET', '/api/company', null, token);
  assert.equal(company.status, 200);
  const changed = await call('PUT', '/api/users/' + created.data.id, {
    permissions: {
      see_prices: true,
      pages: { orders: { view: true, edit: true }, parts: { view: true, edit: false } },
    },
  }, adminToken);
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  const still = await call('GET', '/api/me', null, token);
  assert.equal(still.status, 200);
  assert.equal(still.data.user.access.pages.orders.edit, true);
});

test('money pages need see prices, and PO files are stripped without prices', async () => {
  const customer = await call('POST', '/api/customers', { number: 'CN00941', name: 'Price Yard' }, adminToken);
  assert.equal(customer.status, 200, JSON.stringify(customer.data));
  const part = (await call('GET', '/api/parts', null, adminToken)).data.find(row => row.number === 'AP04655');
  const order = await call('POST', '/api/orders', {
    customer_id: customer.data.id,
    due_date: '2026-12-31',
    customer_po: 'PO-HIDE',
    po_files: [{ name: 'Signed PO', drive_url: 'https://drive.google.com/file/d/abc123', drive_path: 'G:\\My Drive\\PO-HIDE.pdf' }],
    lines: [{ part_id: part.id, quantity: 1, unit_price: 80 }],
  }, adminToken);
  assert.equal(order.status, 200, JSON.stringify(order.data));
  assert.equal(order.data.po_files.length, 1);
  const created = await call('POST', '/api/users', {
    username: 'floor.noprice', full_name: 'No Price', role: 'workshop', password: 'floor-noprice-1',
    permissions: {
      see_prices: false,
      pages: {
        orders: { view: true, edit: false },
        quotes: { view: true, edit: true },
        parts: { view: true, edit: false },
      },
    },
  }, adminToken);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.access.pages.quotes.view, false);
  const token = (await login('floor.noprice', 'floor-noprice-1')).token;
  const quotes = await call('GET', '/api/quotes', null, token);
  assert.equal(quotes.status, 403);
  const seen = await call('GET', '/api/orders/' + order.data.id, null, token);
  assert.equal(seen.status, 200, JSON.stringify(seen.data));
  assert.equal(seen.data.customer_po, 'PO-HIDE');
  assert.equal(seen.data.po_files, undefined);
  assert.equal(seen.data.po_attached, undefined);
  const found = keysOf(seen.data);
  assert.equal(found.has('unit_price'), false);
  assert.equal(found.has('drive_url'), false);
  assert.equal(found.has('yet_to_invoice'), false);
  assert.equal(found.has('invoices'), false);
  assert.equal(seen.data.invoice_status, 'Not invoiced');
  assert.equal(seen.data.production_status, 'Not started');
  const attach = await call('POST', '/api/orders/' + order.data.id + '/po-files', {
    name: 'Nope', drive_url: 'https://drive.google.com/file/d/zzz',
  }, token);
  assert.equal(attach.status, 403);
  const priced = await call('PUT', '/api/users/' + created.data.id, {
    permissions: {
      see_prices: true,
      pages: {
        orders: { view: true, edit: false },
        quotes: { view: true, edit: false },
        parts: { view: true, edit: false },
      },
    },
  }, adminToken);
  assert.equal(priced.status, 200, JSON.stringify(priced.data));
  const quotesOk = await call('GET', '/api/quotes', null, token);
  assert.equal(quotesOk.status, 200);
  const withPo = await call('GET', '/api/orders/' + order.data.id, null, token);
  assert.equal(withPo.status, 200);
  assert.equal(withPo.data.po_files[0].drive_url, 'https://drive.google.com/file/d/abc123');
  assert.equal(Number(withPo.data.lines[0].unit_price), 80);
});

test('reset to role defaults restores workshop rights and backup includes permissions', async () => {
  const created = await call('POST', '/api/users', {
    username: 'reset.floor', full_name: 'Reset Floor', role: 'workshop', password: 'reset-floor-1',
    permissions: { see_prices: false, pages: { parts: { view: true, edit: false } } },
  }, adminToken);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const token = (await login('reset.floor', 'reset-floor-1')).token;
  const hidden = await call('GET', '/api/orders', null, token);
  assert.equal(hidden.status, 403);
  const reset = await call('PUT', '/api/users/' + created.data.id, { reset_permissions: true }, adminToken);
  assert.equal(reset.status, 200, JSON.stringify(reset.data));
  assert.equal(reset.data.permissions, null);
  const orders = await call('GET', '/api/orders', null, token);
  assert.equal(orders.status, 200);
  const backup = await fetch(base + '/api/admin/backup', { headers: { Authorization: 'Bearer ' + adminToken } });
  assert.equal(backup.status, 200);
  const zlib = require('zlib');
  const snapshot = JSON.parse(zlib.gunzipSync(Buffer.from(await backup.arrayBuffer())).toString('utf8'));
  assert.ok(snapshot.tables.users.columns.includes('permissions'));
});

});
