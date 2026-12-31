const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.DATABASE_URL = process.env.ROLES_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_roles';
process.env.JWT_SECRET = 'roles-test-secret';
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
  return result.data.token;
}

test.before(async () => {
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  adminToken = await login('admin', 'admin123');
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  const { store } = require('../server');
  await store.getPool().end();
});

test.describe('roles', { concurrency: false }, () => {

test('the existing admin password still works after the users migration', async () => {
  const { store } = require('../server');
  const before = await store.query(`SELECT password, role FROM users WHERE lower(username) = 'admin'`);
  assert.equal(before.rows.length, 1);
  assert.equal(before.rows[0].role, 'admin');
  const hash = before.rows[0].password;
  assert.match(hash, /^\$2[aby]\$/);
  const sql = fs.readFileSync(path.join(__dirname, '../lib/sql/020_users_roles.sql'), 'utf8');
  await store.query(sql);
  const after = await store.query(`SELECT password, role, active, token_version, full_name FROM users WHERE lower(username) = 'admin'`);
  assert.equal(after.rows[0].password, hash);
  assert.equal(after.rows[0].role, 'admin');
  assert.equal(after.rows[0].active, true);
  assert.equal(Number(after.rows[0].token_version), 1);
  const again = await call('POST', '/api/login', { username: 'Admin', password: 'admin123' });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.equal(again.data.user.role, 'admin');
  assert.equal(again.data.user.role_label, 'Admin');
  assert.equal(again.data.user.password, undefined);
  const me = await call('GET', '/api/me', null, again.data.token);
  assert.equal(me.status, 200);
  assert.equal(me.data.user.username.toLowerCase(), 'admin');
});

test('office can run commercial documents and cannot open admin settings', async () => {
  const created = await call('POST', '/api/users', {
    username: 'Office.User', full_name: 'Office Person', email: 'office@example.com', role: 'office', password: 'office-pass-1',
  }, adminToken);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.role, 'office');
  const token = await login('office.user', 'office-pass-1');
  const customers = await call('GET', '/api/customers', null, token);
  assert.equal(customers.status, 200);
  const invoices = await call('GET', '/api/invoices', null, token);
  assert.equal(invoices.status, 200);
  const quotes = await call('GET', '/api/quotes', null, token);
  assert.equal(quotes.status, 200);
  const orders = await call('GET', '/api/orders', null, token);
  assert.equal(orders.status, 200);
  const purchase = await call('GET', '/api/purchase-orders', null, token);
  assert.equal(purchase.status, 200);
  for (const path of ['/api/users', '/api/xero', '/api/admin/backup']) {
    const denied = await call('GET', path, null, token);
    assert.equal(denied.status, 403, path + ' ' + JSON.stringify(denied.data));
  }
  const company = await call('PUT', '/api/company', { name: 'Nope' }, token);
  assert.equal(company.status, 403);
  const backup = await call('GET', '/api/admin/backup', null, token);
  assert.equal(backup.status, 403);
});

test('workshop can use the floor and receives no prices or costs', async () => {
  const created = await call('POST', '/api/users', {
    username: 'workshop', full_name: 'Floor Lead', email: 'floor@example.com', role: 'workshop', password: 'workshop-pass',
  }, adminToken);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const token = await login('workshop', 'workshop-pass');
  const parts = await call('GET', '/api/parts', null, token);
  assert.equal(parts.status, 200, JSON.stringify(parts.data));
  const partKeys = keysOf(parts.data);
  for (const key of ['unit_price', 'unit_cost', 'price', 'cost', 'net_cost', 'hourly_rate', 'selling_prices', 'total', 'margin_pct', 'markup_pct', 'payment_details']) {
    assert.equal(partKeys.has(key), false, key);
  }
  const boms = await call('GET', '/api/boms', null, token);
  assert.equal(boms.status, 200);
  assert.equal(keysOf(boms.data).has('cost'), false);
  const routings = await call('GET', '/api/routings', null, token);
  assert.equal(routings.status, 200);
  const routingKeys = keysOf(routings.data);
  assert.equal(routingKeys.has('hourly_rate'), false);
  assert.equal(routingKeys.has('fixed_cost'), false);
  assert.equal(routingKeys.has('variable_cost'), false);
  for (const path of ['/api/quotes', '/api/invoices', '/api/customers', '/api/users', '/api/xero', '/api/supplier-bills']) {
    const denied = await call('GET', path, null, token);
    assert.equal(denied.status, 403, path);
  }
  const part = parts.data.find(row => row.number === 'AP04655');
  assert.ok(part);
  const customer = await call('POST', '/api/customers', { number: 'CN00911', name: 'Workshop Yard' }, adminToken);
  assert.equal(customer.status, 200, JSON.stringify(customer.data));
  const order = await call('POST', '/api/orders', {
    customer_id: customer.data.id,
    due_date: '2026-12-31',
    lines: [{ part_id: part.id, quantity: 2, unit_price: 100 }],
  }, adminToken);
  assert.equal(order.status, 200, JSON.stringify(order.data));
  const released = await call('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 2, due_date: '2026-12-31' }],
  }, adminToken);
  assert.equal(released.status, 200, JSON.stringify(released.data));
  const works = await call('GET', '/api/works-orders/' + released.data[0].id, null, token);
  assert.equal(works.status, 200);
  const workKeys = keysOf(works.data);
  assert.equal(workKeys.has('unit_price'), false);
  assert.equal(workKeys.has('fixed_cost'), false);
  assert.equal(workKeys.has('cost'), false);
  assert.ok(works.data.operations[0].setup_min != null);
  const updated = await call('PUT', '/api/works-orders/' + released.data[0].id, { status: 'in_progress', notes: 'On the machine' }, token);
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.status, 'in_progress');
  const seen = await call('GET', '/api/orders/' + order.data.id, null, token);
  assert.equal(seen.status, 200);
  assert.equal(keysOf(seen.data).has('unit_price'), false);
  const lines = await call('GET', '/api/orders/lines', null, token);
  assert.equal(lines.status, 200);
  assert.equal(keysOf(lines.data).has('unit_price'), false);
  assert.equal(keysOf(lines.data).has('line_total'), false);
  const finished = await call('POST', '/api/works-orders/' + released.data[0].id + '/finish', { quantity: 2, finished_at: '2026-12-01' }, token);
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  const docket = await call('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 1 }],
  }, token);
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
  assert.equal(keysOf(docket.data).has('unit_price'), false);
  assert.equal(keysOf(docket.data).has('payment_details'), false);
  const listed = await call('GET', '/api/delivery-dockets', null, token);
  assert.equal(listed.status, 200);
  assert.ok(listed.data.some(row => row.id === docket.data.id));
});

test('the last active admin cannot be deactivated or demoted', async () => {
  const me = await call('GET', '/api/me', null, adminToken);
  const id = me.data.user.id;
  const demote = await call('PUT', '/api/users/' + id, { role: 'office' }, adminToken);
  assert.equal(demote.status, 400);
  assert.match(demote.data.error, /at least one active Admin/);
  const off = await call('PUT', '/api/users/' + id, { active: false }, adminToken);
  assert.equal(off.status, 400);
  const second = await call('POST', '/api/users', {
    username: 'second-admin', full_name: 'Second Admin', role: 'admin', password: 'second-admin-pass',
  }, adminToken);
  assert.equal(second.status, 200, JSON.stringify(second.data));
  const now = await call('PUT', '/api/users/' + id, { role: 'office' }, adminToken);
  assert.equal(now.status, 200, JSON.stringify(now.data));
  const secondToken = await login('second-admin', 'second-admin-pass');
  const restored = await call('PUT', '/api/users/' + id, { role: 'admin', active: true }, secondToken);
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  const otherOff = await call('PUT', '/api/users/' + second.data.id, { active: false }, adminToken);
  assert.equal(otherOff.status, 200);
});

test('a deactivated user cannot log in or keep using an old token, and a role change applies immediately', async () => {
  const created = await call('POST', '/api/users', {
    username: 'temp.user', full_name: 'Temp User', role: 'office', password: 'temp-user-pass',
  }, adminToken);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const token = await login('TEMP.user', 'temp-user-pass');
  const ok = await call('GET', '/api/quotes', null, token);
  assert.equal(ok.status, 200);
  const changed = await call('PUT', '/api/users/' + created.data.id, { role: 'workshop' }, adminToken);
  assert.equal(changed.status, 200);
  const blocked = await call('GET', '/api/quotes', null, token);
  assert.equal(blocked.status, 403);
  const floor = await call('GET', '/api/parts', null, token);
  assert.equal(floor.status, 200);
  const off = await call('PUT', '/api/users/' + created.data.id, { active: false }, adminToken);
  assert.equal(off.status, 200);
  const stale = await call('GET', '/api/parts', null, token);
  assert.equal(stale.status, 401);
  const loginAgain = await call('POST', '/api/login', { username: 'temp.user', password: 'temp-user-pass' });
  assert.equal(loginAgain.status, 401);
  assert.match(loginAgain.data.error, /deactivated/);
});

test('workshop can read sales orders without money and can prepare a delivery docket', async () => {
  const created = await call('POST', '/api/users', {
    username: 'floor.orders', full_name: 'Floor Orders', role: 'workshop', password: 'floor-orders-1',
  }, adminToken);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const token = await login('floor.orders', 'floor-orders-1');
  const customer = await call('POST', '/api/customers', {
    number: 'CN00912',
    name: 'Yard Dispatch',
    email: 'main@yard.example',
    contact: 'Main Desk',
    purchasing_name: 'Pat Buyer',
    purchasing_email: 'pat@yard.example',
  }, adminToken);
  assert.equal(customer.status, 200, JSON.stringify(customer.data));
  const part = (await call('GET', '/api/parts', null, adminToken)).data.find(row => row.number === 'AP04655');
  const order = await call('POST', '/api/orders', {
    customer_id: customer.data.id,
    due_date: '2026-12-31',
    customer_po: 'PO-FLOOR',
    lines: [{ part_id: part.id, quantity: 2, unit_price: 125 }],
  }, adminToken);
  assert.equal(order.status, 200, JSON.stringify(order.data));
  const blocked = await call('POST', '/api/orders', {
    customer_id: customer.data.id,
    lines: [{ part_id: part.id, quantity: 1, unit_price: 10 }],
  }, token);
  assert.equal(blocked.status, 403);
  const changed = await call('PUT', '/api/orders/' + order.data.id, { notes: 'changed on the floor', row_version: order.data.row_version }, token);
  assert.equal(changed.status, 403);
  const removed = await call('DELETE', '/api/orders/' + order.data.id, null, token);
  assert.equal(removed.status, 403);
  const list = await call('GET', '/api/orders', null, token);
  assert.equal(list.status, 200);
  const lines = await call('GET', '/api/orders/lines', null, token);
  assert.equal(lines.status, 200);
  const seen = await call('GET', '/api/orders/' + order.data.id, null, token);
  assert.equal(seen.status, 200);
  const money = ['unit_price', 'unit_cost', 'price', 'cost', 'total', 'line_total', 'subtotal', 'gst', 'discount_pct', 'discount_amount', 'payment_details', 'yet_to_invoice', 'invoices'];
  for (const payload of [list.data, lines.data, seen.data]) {
    const found = keysOf(payload);
    money.forEach(key => assert.equal(found.has(key), false, key));
  }
  assert.equal(seen.data.customer_number, customer.data.number);
  assert.equal(seen.data.customer_name, 'Yard Dispatch');
  assert.equal(seen.data.customer_po, 'PO-FLOOR');
  assert.equal(seen.data.lines[0].part_number, 'AP04655');
  assert.equal(Number(seen.data.lines[0].quantity), 2);
  const released = await call('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 2 }],
  }, adminToken);
  assert.equal(released.status, 200, JSON.stringify(released.data));
  const finished = await call('POST', '/api/works-orders/' + released.data[0].id + '/finish', { quantity: 2, finished_at: '2026-12-01' }, token);
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  const docket = await call('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 1 }],
  }, token);
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
  assert.equal(docket.data.purchasing_email, 'pat@yard.example');
  assert.equal(docket.data.email, 'main@yard.example');
  assert.equal(docket.data.purchasing_name, 'Pat Buyer');
  assert.equal(keysOf(docket.data).has('unit_price'), false);
  assert.equal(keysOf(docket.data).has('payment_details'), false);
  const company = await call('GET', '/api/company', null, token);
  assert.equal(company.status, 200);
  assert.equal(company.data.email, 'sales@astonprecision.com');
  assert.equal(company.data.payment_details, undefined);
  const pdf = await call('POST', '/api/print/pdf', {
    filename: 'DEL03500.pdf',
    html: '<section class="sheet-page"><h1>Delivery docket</h1></section>',
  }, token);
  assert.equal(pdf.status, 200);
});

test('a saved customer records who created it', async () => {
  const created = await call('POST', '/api/customers', { number: 'CN00913', name: 'Audit Yard' }, adminToken);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.created_by_name, 'Admin');
  const { store } = require('../server');
  const row = await store.query('SELECT created_by, updated_by FROM customers WHERE id = $1', [created.data.id]);
  assert.ok(row.rows[0].created_by);
  assert.equal(row.rows[0].created_by, row.rows[0].updated_by);
});

});
