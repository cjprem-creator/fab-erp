const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');

const baseUrl = process.env.PO_NUMBER_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_po_numbers';

function swapDb(url, name) {
  return url.replace(/\/[^/?]+(\?|$)/, '/' + name + '$1');
}

async function ensureDatabase(name) {
  const admin = new Client({ connectionString: swapDb(baseUrl, 'postgres') });
  await admin.connect();
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!exists.rows.length) await admin.query('CREATE DATABASE ' + name);
  await admin.end();
}

process.env.DATABASE_URL = baseUrl;
process.env.JWT_SECRET = 'po-number-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

let app;
let ready;
let store;
let server;
let base;
let token;

async function api(method, urlPath, body) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test.before(async () => {
  await ensureDatabase('fab_po_numbers');
  ({ app, ready, store } = require('../server'));
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const login = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' }),
  });
  const session = await login.json();
  assert.equal(login.status, 200, JSON.stringify(session));
  token = session.token;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (store) await store.getPool().end();
});

test('purchase orders start at PO03800, skip deleted numbers, and move past a higher number', async () => {
  const supplier = await api('POST', '/api/suppliers', { name: 'PO Number Steel' });
  assert.equal(supplier.status, 200, JSON.stringify(supplier.data));

  const first = await api('POST', '/api/purchase-orders', { supplier_id: supplier.data.id, total: 1 });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.po_number, 'PO03800');

  const second = await api('POST', '/api/purchase-orders', { supplier_id: supplier.data.id, total: 2 });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(second.data.po_number, 'PO03801');

  const removed = await api('DELETE', '/api/purchase-orders/' + first.data.id);
  assert.equal(removed.status, 200, JSON.stringify(removed.data));

  const third = await api('POST', '/api/purchase-orders', { supplier_id: supplier.data.id, total: 3 });
  assert.equal(third.status, 200, JSON.stringify(third.data));
  assert.equal(third.data.po_number, 'PO03802');

  const listed = await api('GET', '/api/purchase-orders');
  const numbers = listed.data.map(row => row.po_number);
  assert.equal(new Set(numbers).size, numbers.length);
  assert.equal(numbers.includes('PO03800'), false);

  await store.query(
    `INSERT INTO purchase_orders (id, po_number, supplier, supplier_id, total) VALUES ($1, $2, $3, $4, $5)`,
    [9901, 'PO03850', supplier.data.name, supplier.data.id, 4]
  );
  const afterHigher = await api('POST', '/api/purchase-orders', { supplier_id: supplier.data.id, total: 5 });
  assert.equal(afterHigher.status, 200, JSON.stringify(afterHigher.data));
  assert.equal(afterHigher.data.po_number, 'PO03851');

  await assert.rejects(
    () => store.query(
      `INSERT INTO purchase_orders (id, po_number, supplier, supplier_id, total) VALUES ($1, $2, $3, $4, $5)`,
      [9902, 'PO03851', supplier.data.name, supplier.data.id, 6]
    ),
    /duplicate key|unique/i
  );

  const concurrent = await Promise.all([
    api('POST', '/api/purchase-orders', { supplier_id: supplier.data.id, total: 7 }),
    api('POST', '/api/purchase-orders', { supplier_id: supplier.data.id, total: 8 }),
  ]);
  assert.equal(concurrent[0].status, 200, JSON.stringify(concurrent[0].data));
  assert.equal(concurrent[1].status, 200, JSON.stringify(concurrent[1].data));
  const pair = [concurrent[0].data.po_number, concurrent[1].data.po_number].sort();
  assert.deepEqual(pair, ['PO03852', 'PO03853']);
});
