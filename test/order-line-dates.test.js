const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const baseUrl = process.env.ORDER_LINE_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_order_lines';

async function ensureDatabase(name) {
  const admin = new Client({ connectionString: baseUrl.replace(/\/[^/?]+(\?|$)/, '/postgres$1') });
  await admin.connect();
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!exists.rows.length) await admin.query('CREATE DATABASE ' + name);
  await admin.end();
}

process.env.DATABASE_URL = baseUrl;
process.env.JWT_SECRET = 'order-line-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

const { app, ready, store } = require('../server');
const records = require('../lib/records');

let base;
let server;
let token;

async function api(method, urlPath, body, auth) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(auth === false ? {} : { Authorization: 'Bearer ' + (auth || token) }),
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

test.before(async () => {
  await ensureDatabase('fab_order_lines');
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const login = await api('POST', '/api/login', { username: 'admin', password: 'admin123' }, false);
  assert.equal(login.status, 200);
  token = login.data.token;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (store) await store.getPool().end();
});

test('order lines inherit a null due date and keep an edited line date', async () => {
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  const customer = await api('POST', '/api/customers', { number: 'CN00950', name: 'Line Date Yard' });
  assert.equal(customer.status, 200, JSON.stringify(customer.data));
  const created = await api('POST', '/api/orders', {
    customer_id: customer.data.id,
    due_date: '2026-12-18',
    lines: [
      { part_id: part.id, quantity: 2, unit_price: 10 },
      { part_id: part.id, quantity: 1, unit_price: 12, due_date: '2026-12-22' },
    ],
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.due_date, '2026-12-18');
  assert.equal(created.data.lines[0].due_date, null);
  assert.equal(created.data.lines[0].effective_due_date, '2026-12-18');
  assert.equal(created.data.lines[1].due_date, '2026-12-22');
  assert.equal(created.data.lines[1].effective_due_date, '2026-12-22');

  const listed = await api('GET', '/api/orders/lines');
  const rows = listed.data.filter(row => row.id === created.data.id).sort((a, b) => a.line_no - b.line_no);
  assert.equal(rows[0].due_date, '2026-12-18');
  assert.equal(rows[1].due_date, '2026-12-22');
  const collated = (await api('GET', '/api/orders')).data.find(row => row.id === created.data.id);
  assert.equal(collated.due_date, '2026-12-18');

  const moved = await api('PUT', '/api/orders/' + created.data.id, {
    customer_id: customer.data.id,
    due_date: '2026-12-20',
    row_version: created.data.row_version,
    lines: [
      { id: created.data.lines[0].id, part_id: part.id, quantity: 2, unit_price: 10, due_date: null },
      { id: created.data.lines[1].id, part_id: part.id, quantity: 1, unit_price: 12, due_date: '2026-12-22' },
    ],
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.due_date, '2026-12-20');
  assert.equal(moved.data.lines[0].due_date, null);
  assert.equal(moved.data.lines[0].effective_due_date, '2026-12-20');
  assert.equal(moved.data.lines[1].due_date, '2026-12-22');
  assert.ok(moved.data.row_version > created.data.row_version);

  const stored = await store.query('SELECT due_date FROM order_items WHERE order_id = $1 ORDER BY line_no, id', [created.data.id]);
  assert.equal(stored.rows[0].due_date, null);
  assert.equal(stored.rows[1].due_date, '2026-12-22');

  const released = await api('POST', '/api/orders/' + created.data.id + '/works-orders', {
    lines: [
      { order_item_id: moved.data.lines[0].id, quantity: 2 },
      { order_item_id: moved.data.lines[1].id, quantity: 1 },
    ],
  });
  assert.equal(released.status, 200, JSON.stringify(released.data));
  const dues = released.data.map(row => row.due_date).sort();
  assert.deepEqual(dues, ['2026-12-20', '2026-12-22']);

  const finished = await api('POST', '/api/works-orders/' + released.data[0].id + '/finish', { quantity: released.data[0].quantity, finished_at: '2026-12-17' });
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  const docket = await api('POST', '/api/orders/' + created.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: released.data[0].order_item_id, quantity: released.data[0].quantity }],
  });
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
  const detail = await api('GET', '/api/delivery-dockets/' + docket.data.id);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.lines[0].due_date, released.data[0].due_date);

  const deliveredId = released.data[0].order_item_id;
  const current = await api('GET', '/api/orders/' + created.data.id);
  const officeUser = await api('POST', '/api/users', {
    username: 'office.lines', full_name: 'Office Lines', role: 'office', password: 'office-lines-1',
  });
  assert.equal(officeUser.status, 200, JSON.stringify(officeUser.data));
  const officeLogin = await api('POST', '/api/login', { username: 'office.lines', password: 'office-lines-1' }, false);
  const locked = await api('PUT', '/api/orders/' + created.data.id, {
    customer_id: customer.data.id,
    due_date: '2026-12-20',
    row_version: current.data.row_version,
    lines: moved.data.lines.map(line => ({
      id: line.id,
      part_id: part.id,
      quantity: line.id === deliveredId ? Number(line.quantity) + 1 : line.quantity,
      unit_price: line.unit_price,
      due_date: line.due_date,
    })),
  }, officeLogin.data.token);
  assert.equal(locked.status, 400);
  assert.match(locked.data.error, /delivered or invoiced/);
});

test('workshop cannot edit orders and the order page edits lines inline', async () => {
  const created = await api('POST', '/api/users', {
    username: 'floor.lines', full_name: 'Floor Lines', role: 'workshop', password: 'floor-lines-1',
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const login = await api('POST', '/api/login', { username: 'floor.lines', password: 'floor-lines-1' }, false);
  const listed = await api('GET', '/api/orders');
  assert.equal(listed.status, 200, JSON.stringify(listed.data));
  assert.ok(listed.data[0], 'expected an order from the previous test');
  const order = listed.data[0];
  const blocked = await api('PUT', '/api/orders/' + order.id, {
    notes: 'nope',
    row_version: order.row_version,
    lines: order.lines,
  }, login.data.token);
  assert.equal(blocked.status, 403);

  const appJs = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  assert.equal(appJs.includes('edit-order-line'), false);
  assert.equal(appJs.includes('done-order-line'), false);
  assert.match(appJs, /data-action="save-order">Save order<\/button>'\}\s*\$\{order\.id && !floor \? docActions\('order'\)/);
  assert.match(appJs, /id="ol-\$\{index\}-due"/);
  assert.match(appJs, /hideMoney\(\)/);
  const sql = fs.readFileSync(path.join(__dirname, '../lib/sql/033_order_line_due_dates.sql'), 'utf8');
  assert.match(sql, /ADD COLUMN IF NOT EXISTS due_date text/);
  assert.equal(/NOT NULL/.test(sql), false);
});

test('the additive migration leaves existing order lines null', async () => {
  const client = new Client({ connectionString: baseUrl });
  await client.connect();
  const columns = await client.query(`
    SELECT is_nullable, data_type
    FROM information_schema.columns
    WHERE table_name = 'order_items' AND column_name = 'due_date'
  `);
  assert.equal(columns.rows[0].is_nullable, 'YES');
  await client.end();
});

test('saveOrder keeps inherited line dates when the header due date changes', () => {
  const data = {
    customers: [],
    parts: [{ id: 1, number: 'AP1', name: 'Plate', bom_id: null, routing_id: null }],
    boms: [],
    routings: [],
    orders: [],
    quotes: [],
    works_orders: [],
    delivery_dockets: [],
    invoices: [],
  };
  records.ensureShape(data);
  const order = records.saveOrder(data, null, {
    customer_id: null,
    due_date: '2026-12-18',
    lines: [
      { part_id: 1, quantity: 1, unit_price: 5 },
      { part_id: 1, quantity: 2, unit_price: 5, due_date: '2026-12-24' },
    ],
  }, 'SO1');
  assert.equal(order.lines[0].due_date, null);
  assert.equal(order.lines[1].due_date, '2026-12-24');
  const saved = records.saveOrder(data, order, {
    due_date: '2026-12-19',
    row_version: order.row_version,
    lines: [
      { id: order.lines[0].id, part_id: 1, quantity: 1, unit_price: 5 },
      { id: order.lines[1].id, part_id: 1, quantity: 2, unit_price: 5, due_date: '2026-12-24' },
    ],
  });
  assert.equal(saved.lines[0].due_date, null);
  assert.equal(records.effectiveLineDue(saved.lines[0], saved.due_date), '2026-12-19');
  assert.equal(saved.lines[1].due_date, '2026-12-24');
});
