const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');

const baseUrl = process.env.ADMIN_OVERRIDE_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_admin_overrides';

async function ensureDatabase(name) {
  const admin = new Client({ connectionString: baseUrl.replace(/\/[^/?]+(\?|$)/, '/postgres$1') });
  await admin.connect();
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!exists.rows.length) await admin.query('CREATE DATABASE ' + name);
  await admin.end();
}

let app;
let ready;
let store;
let base;
let server;
let adminToken;

async function api(method, urlPath, body, auth) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(auth === false ? {} : { Authorization: 'Bearer ' + (auth || adminToken) }),
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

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

let customerSeq = 81000;

async function seedDeliveredOrder() {
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  assert.ok(part, 'expected seeded part AP04655');
  customerSeq += 1;
  const createdCustomer = await api('POST', '/api/customers', { number: 'CN' + customerSeq, name: 'Override Yard ' + customerSeq });
  assert.equal(createdCustomer.status, 200, JSON.stringify(createdCustomer.data));
  const customer = createdCustomer.data;
  const order = await api('POST', '/api/orders', {
    customer_id: customer.id,
    due_date: '2026-12-31',
    lines: [{ part_id: part.id, quantity: 2, unit_price: 100 }],
  });
  assert.equal(order.status, 200, JSON.stringify(order.data));
  const released = await api('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 2 }],
  });
  assert.equal(released.status, 200, JSON.stringify(released.data));
  const finished = await api('POST', '/api/works-orders/' + released.data[0].id + '/finish', { quantity: 2, finished_at: '2026-12-01' });
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  const docket = await api('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 2 }],
    docket_date: '2026-12-02',
  });
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
  return { part, customer, order: order.data, docket: docket.data, works: released.data[0] };
}

test.before(async () => {
  await ensureDatabase('fab_admin_overrides');
  process.env.DATABASE_URL = baseUrl;
  process.env.JWT_SECRET = 'admin-override-test-secret';
  process.env.NODE_ENV = 'test';
  process.env.RESET_DB = '1';
  ({ app, ready, store } = require('../server'));
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const login = await api('POST', '/api/login', { username: 'admin', password: 'admin123' }, false);
  assert.equal(login.status, 200);
  adminToken = login.data.token;
  const office = await api('POST', '/api/users', {
    username: 'office.override', full_name: 'Office Override', role: 'office', password: 'office-override-1',
  });
  assert.equal(office.status, 200, JSON.stringify(office.data));
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await store.getPool().end();
});

test.describe('admin overrides and deliveries', { concurrency: false }, () => {

test('admin can edit delivered order line qty and price, office cannot, and invoices stay unchanged', async () => {
  const seeded = await seedDeliveredOrder();
  const invoice = await api('POST', '/api/delivery-dockets/' + seeded.docket.id + '/invoice', { invoice_date: '2026-12-03' });
  assert.equal(invoice.status, 200, JSON.stringify(invoice.data));
  const officeLogin = await api('POST', '/api/login', { username: 'office.override', password: 'office-override-1' }, false);
  const current = await api('GET', '/api/orders/' + seeded.order.id);
  const officeBlocked = await api('PUT', '/api/orders/' + seeded.order.id, {
    customer_id: seeded.customer.id,
    due_date: current.data.due_date,
    row_version: current.data.row_version,
    lines: [{ id: current.data.lines[0].id, part_id: seeded.part.id, quantity: 3, unit_price: 90 }],
  }, officeLogin.data.token);
  assert.equal(officeBlocked.status, 400);
  assert.match(officeBlocked.data.error, /delivered or invoiced/);
  const stale = await api('PUT', '/api/orders/' + seeded.order.id, {
    customer_id: seeded.customer.id,
    due_date: current.data.due_date,
    row_version: Number(current.data.row_version) - 1,
    lines: [{ id: current.data.lines[0].id, part_id: seeded.part.id, quantity: 3, unit_price: 90 }],
  });
  assert.equal(stale.status, 409);
  const saved = await api('PUT', '/api/orders/' + seeded.order.id, {
    customer_id: seeded.customer.id,
    due_date: current.data.due_date,
    row_version: current.data.row_version,
    lines: [{ id: current.data.lines[0].id, part_id: seeded.part.id, quantity: 3, unit_price: 90 }],
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(Number(saved.data.lines[0].quantity), 3);
  assert.equal(Number(saved.data.lines[0].unit_price), 90);
  assert.equal(Number(saved.data.total), 270);
  assert.equal(saved.data.production_status, 'In production');
  assert.ok(saved.data.row_version > current.data.row_version);
  const invoiceAfter = await api('GET', '/api/invoices/' + invoice.data.id);
  assert.equal(Number(invoiceAfter.data.lines[0].quantity), 2);
  assert.equal(Number(invoiceAfter.data.lines[0].unit_price), 100);
  const docketAfter = await api('GET', '/api/delivery-dockets/' + seeded.docket.id);
  assert.equal(Number(docketAfter.data.lines[0].quantity), 2);
  const audit = await store.query('SELECT updated_by FROM orders WHERE id = $1', [seeded.order.id]);
  assert.ok(audit.rows[0].updated_by);
});

test('admin can edit paid invoice lines and office stays locked', async () => {
  const seeded = await seedDeliveredOrder();
  const invoice = await api('POST', '/api/orders/' + seeded.order.id + '/invoices', {
    invoice_date: '2026-12-03',
    lines: [{ order_item_id: seeded.order.lines[0].id, quantity: 2 }],
  });
  assert.equal(invoice.status, 200, JSON.stringify(invoice.data));
  const paid = await api('PUT', '/api/invoices/' + invoice.data.id, {
    status: 'paid', paid_at: '2026-12-04', row_version: invoice.data.row_version,
  });
  assert.equal(paid.status, 200, JSON.stringify(paid.data));
  await store.query(
    'UPDATE invoices SET xero_invoice_id = $1, xero_status = $2, last_synced_at = $3 WHERE id = $4',
    ['xero-locked', 'AUTHORISED', '2026-12-04T00:00:00.000Z', invoice.data.id]
  );
  const officeLogin = await api('POST', '/api/login', { username: 'office.override', password: 'office-override-1' }, false);
  const current = await api('GET', '/api/invoices/' + invoice.data.id);
  const officeBlocked = await api('PUT', '/api/invoices/' + invoice.data.id, {
    row_version: current.data.row_version,
    lines: [{ id: current.data.lines[0].id, quantity: 1, unit_price: 50 }],
  }, officeLogin.data.token);
  assert.equal(officeBlocked.status, 400);
  assert.match(officeBlocked.data.error, /paid and cannot be edited/);
  const saved = await api('PUT', '/api/invoices/' + invoice.data.id, {
    status: 'paid',
    paid_at: '2026-12-04',
    row_version: current.data.row_version,
    lines: [{ id: current.data.lines[0].id, quantity: 1, unit_price: 50 }],
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(Number(saved.data.lines[0].quantity), 1);
  assert.equal(Number(saved.data.lines[0].unit_price), 50);
  assert.equal(Number(saved.data.subtotal), 50);
  assert.equal(Number(saved.data.gst), 5);
  assert.equal(Number(saved.data.total), 55);
  assert.equal(saved.data.xero_status, 'AUTHORISED');
  assert.notEqual(saved.data.xero_status, 'PENDING');
  const order = await api('GET', '/api/orders/' + seeded.order.id);
  assert.equal(Number(order.data.lines[0].quantity), 2);
  assert.equal(Number(order.data.yet_to_invoice), 150);
  assert.equal(order.data.invoice_status, 'Part invoiced');
});

test('admin docket qty edits stay inside the finished quantity and do not rewrite invoices', async () => {
  const seeded = await seedDeliveredOrder();
  const invoice = await api('POST', '/api/delivery-dockets/' + seeded.docket.id + '/invoice', { invoice_date: '2026-12-03' });
  assert.equal(invoice.status, 200, JSON.stringify(invoice.data));
  const unsigned = await api('GET', '/api/delivery-dockets/' + seeded.docket.id);
  const tooMany = await api('PUT', '/api/delivery-dockets/' + seeded.docket.id, {
    row_version: unsigned.data.row_version,
    lines: [{ id: unsigned.data.lines[0].id, order_item_id: unsigned.data.lines[0].order_item_id, quantity: 3 }],
  });
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.data.error, /Finished quantity not yet delivered/);
  const saved = await api('PUT', '/api/delivery-dockets/' + seeded.docket.id, {
    row_version: unsigned.data.row_version,
    lines: [{ id: unsigned.data.lines[0].id, order_item_id: unsigned.data.lines[0].order_item_id, quantity: 1 }],
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(Number(saved.data.lines[0].quantity), 1);
  const invoiceAfter = await api('GET', '/api/invoices/' + invoice.data.id);
  assert.equal(Number(invoiceAfter.data.lines[0].quantity), 2);
  const order = await api('GET', '/api/orders/' + seeded.order.id);
  assert.equal(Number(order.data.lines[0].delivered), 1);
  assert.equal(order.data.production_status, 'Completed');
  assert.equal(Number(order.data.lines[0].quantity), 2);
});

test('signed docket quantities stay locked for admin and office', async () => {
  const seeded = await seedDeliveredOrder();
  await store.query('UPDATE delivery_dockets SET signed_at = NOW(), status = $1 WHERE id = $2', ['delivered', seeded.docket.id]);
  const officeLogin = await api('POST', '/api/login', { username: 'office.override', password: 'office-override-1' }, false);
  const current = await api('GET', '/api/delivery-dockets/' + seeded.docket.id);
  assert.equal(current.data.signed, true);
  const officeBlocked = await api('PUT', '/api/delivery-dockets/' + seeded.docket.id, {
    row_version: current.data.row_version,
    lines: [{ id: current.data.lines[0].id, order_item_id: current.data.lines[0].order_item_id, quantity: 1 }],
  }, officeLogin.data.token);
  assert.equal(officeBlocked.status, 409);
  assert.match(officeBlocked.data.error, /Signed delivery dockets cannot be edited/);
  const adminBlocked = await api('PUT', '/api/delivery-dockets/' + seeded.docket.id, {
    row_version: current.data.row_version,
    lines: [{ id: current.data.lines[0].id, order_item_id: current.data.lines[0].order_item_id, quantity: 1 }],
  });
  assert.equal(adminBlocked.status, 409);
  assert.match(adminBlocked.data.error, /Signed delivery dockets cannot be edited/);
  const after = await api('GET', '/api/delivery-dockets/' + seeded.docket.id);
  assert.equal(Number(after.data.lines[0].quantity), 2);
  const appJs = require('fs').readFileSync(require('path').join(__dirname, '../public/app.js'), 'utf8');
  assert.match(appJs, /canEditLines = canEdit\('dockets'\) && !docket\.signed/);
  assert.equal(appJs.includes('signedAdminQty'), false);
});

test('workshop users see deliveries without prices and cannot create an invoice from a docket', async () => {
  const seeded = await seedDeliveredOrder();
  const workshop = await api('POST', '/api/users', {
    username: 'floor.deliveries', full_name: 'Floor Deliveries', role: 'workshop', password: 'floor-deliveries-1',
  });
  assert.equal(workshop.status, 200, JSON.stringify(workshop.data));
  const login = await api('POST', '/api/login', { username: 'floor.deliveries', password: 'floor-deliveries-1' }, false);
  const seen = await api('GET', '/api/orders/' + seeded.order.id, null, login.data.token);
  assert.equal(seen.status, 200, JSON.stringify(seen.data));
  assert.equal(seen.data.delivery_dockets.length, 1);
  assert.equal(seen.data.delivery_dockets[0].number, seeded.docket.number);
  assert.equal(seen.data.delivery_dockets[0].invoice_status, 'Not invoiced');
  const money = ['unit_price', 'unit_cost', 'price', 'cost', 'total', 'line_total', 'subtotal', 'gst', 'yet_to_invoice', 'invoices'];
  const found = keysOf(seen.data);
  money.forEach(key => assert.equal(found.has(key), false, key));
  const blocked = await api('POST', '/api/delivery-dockets/' + seeded.docket.id + '/invoice', { invoice_date: '2026-12-03' }, login.data.token);
  assert.equal(blocked.status, 403);
  const created = await api('POST', '/api/delivery-dockets/' + seeded.docket.id + '/invoice', { invoice_date: '2026-12-03' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const after = await api('GET', '/api/orders/' + seeded.order.id, null, login.data.token);
  assert.equal(after.data.delivery_dockets[0].invoiced, true);
  assert.equal(after.data.delivery_dockets[0].invoice_number, created.data.invoice_number);
  assert.equal(keysOf(after.data).has('total'), false);
});

test('the order page lists deliveries under invoices and keeps admin qty edits on screen', async () => {
  const fs = require('fs');
  const path = require('path');
  const appJs = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert.match(appJs, /orderInvoicesSection\(order\)\}\s*\$\{orderDeliveriesSection\(order\)/);
  assert.match(appJs, /data-action="invoice-order-docket"/);
  assert.match(appJs, /data-action="create-docket">New delivery/);
  assert.match(appJs, /data-action="create-invoice">New invoice/);
  assert.equal(appJs.includes('data-action="create-docket">Create delivery docket'), false);
  assert.match(appJs, /navigate\('#docket\/' \+ saved\.id\)/);
  assert.match(appJs, /navigate\('#invoice\/' \+ saved\.id\)/);
  assert.match(appJs, /Xero is not updated/);
  assert.match(appJs, /adminQtyPrice/);
  const access = require('../lib/access');
  assert.equal(access.allowed({ role: 'workshop' }, 'POST', '/api/delivery-dockets/1/invoice'), false);
  assert.equal(access.allowed({ role: 'office' }, 'POST', '/api/delivery-dockets/1/invoice'), true);
});

});
