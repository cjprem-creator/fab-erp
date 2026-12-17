const test = require('node:test');
const assert = require('node:assert/strict');
const receiving = require('../lib/receiving');

test('receipt quantities roll up to received, outstanding and status', () => {
  const order = {
    status: 'draft',
    lines: [
      { id: 1, quantity: 10 },
      { id: 2, quantity: 4 },
    ],
  };
  receiving.rollupPurchaseOrder(order, [{
    lines: [{ purchase_order_line_id: 1, quantity: 4 }],
  }]);
  assert.equal(order.status, 'partially_received');
  assert.equal(order.lines[0].received, 4);
  assert.equal(order.lines[0].outstanding, 6);
  assert.equal(order.lines[1].outstanding, 4);
  receiving.rollupPurchaseOrder(order, [{
    lines: [
      { purchase_order_line_id: 1, quantity: 10 },
      { purchase_order_line_id: 2, quantity: 4 },
    ],
  }]);
  assert.equal(order.status, 'received');
  assert.equal(order.lines[0].outstanding, 0);
  const totals = receiving.billTotals([{ quantity: 2, unit_price: 10 }, { quantity: 1, unit_price: 5 }]);
  assert.equal(totals.subtotal, 25);
  assert.equal(totals.gst, 2.5);
  assert.equal(totals.total, 27.5);
  assert.equal(receiving.dueDate('2026-12-01', 30), '2026-12-31');
  assert.equal(receiving.dueDate('2026-12-01', null), '2026-12-01');
});

process.env.DATABASE_URL = process.env.RECEIVING_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_recv';
process.env.JWT_SECRET = 'recv-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

const { app, ready } = require('../server');

let base;
let server;
let adminToken;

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

test.before(async () => {
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const login = await call('POST', '/api/login', { username: 'admin', password: 'admin123' });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  adminToken = login.data.token;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  const { store } = require('../server');
  await store.getPool().end();
});

test('goods receipts and supplier bills are numbered and workshop cannot see bills', async () => {
  const supplier = await call('POST', '/api/suppliers', { name: 'Steel Co', payment_terms_days: 14 }, adminToken);
  assert.equal(supplier.status, 200, JSON.stringify(supplier.data));
  const stock = (await call('GET', '/api/stock', null, adminToken)).data[0];
  const po = await call('POST', '/api/purchase-orders', {
    supplier_id: supplier.data.id,
    lines: [{ stock_id: stock.id, quantity: 5, unit_price: 12 }],
  }, adminToken);
  assert.equal(po.status, 200, JSON.stringify(po.data));
  const lineId = po.data.lines[0].id;
  const first = await call('POST', '/api/purchase-orders/' + po.data.id + '/receipts', {
    received_at: '2026-12-17',
    notes: 'First crate',
    lines: [{ purchase_order_line_id: lineId, quantity: 2 }],
    files: [{ name: 'Photo', drive_url: 'https://drive.google.com/file/d/abc' }],
  }, adminToken);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.number, 'GRN00001');
  const partial = await call('GET', '/api/purchase-orders/' + po.data.id, null, adminToken);
  assert.equal(partial.data.status, 'partially_received');
  assert.equal(partial.data.lines[0].received, 2);
  assert.equal(partial.data.lines[0].outstanding, 3);
  const rest = await call('POST', '/api/purchase-orders/' + po.data.id + '/receipts', {
    lines: [{ purchase_order_line_id: lineId, quantity: 3 }],
  }, adminToken);
  assert.equal(rest.status, 200, JSON.stringify(rest.data));
  assert.equal(rest.data.number, 'GRN00002');
  const done = await call('GET', '/api/purchase-orders/' + po.data.id, null, adminToken);
  assert.equal(done.data.status, 'received');
  assert.equal(done.data.lines[0].outstanding, 0);
  const bumped = await call('PUT', '/api/document-numbers', { grn_start: 40, bil_start: 8 }, adminToken);
  assert.equal(bumped.status, 200, JSON.stringify(bumped.data));
  assert.equal(bumped.data.grn.next, 40);
  assert.equal(bumped.data.bil.next, 8);
  const later = await call('POST', '/api/purchase-orders/' + po.data.id + '/receipts', {
    lines: [{ purchase_order_line_id: lineId, quantity: 1 }],
  }, adminToken);
  assert.equal(later.data.number, 'GRN00040');
  const bill = await call('POST', '/api/purchase-orders/' + po.data.id + '/bills', {
    supplier_invoice_number: 'SUP-100',
    invoice_date: '2026-12-17',
    lines: [{ purchase_order_line_id: lineId, quantity: 5, unit_price: 12 }],
  }, adminToken);
  assert.equal(bill.status, 200, JSON.stringify(bill.data));
  assert.equal(bill.data.number, 'BIL00008');
  assert.equal(bill.data.due_date, '2026-12-31');
  assert.equal(bill.data.subtotal, 60);
  assert.equal(bill.data.gst, 6);
  assert.equal(bill.data.total, 66);
  const listed = await call('GET', '/api/supplier-bills', null, adminToken);
  assert.equal(listed.status, 200);
  assert.ok(listed.data.some(row => row.number === 'BIL00008'));
  const user = await call('POST', '/api/users', {
    username: 'receiver', full_name: 'Receiver', role: 'workshop', password: 'receiver-pass',
  }, adminToken);
  assert.equal(user.status, 200, JSON.stringify(user.data));
  const login = await call('POST', '/api/login', { username: 'receiver', password: 'receiver-pass' });
  const token = login.data.token;
  const hidden = await call('GET', '/api/supplier-bills', null, token);
  assert.equal(hidden.status, 403);
  const seen = await call('GET', '/api/purchase-orders/' + po.data.id, null, token);
  assert.equal(seen.status, 200);
  for (const key of ['unit_price', 'line_total', 'total', 'subtotal', 'gst', 'amount_paid']) {
    assert.equal(keysOf(seen.data).has(key), false, key);
  }
  assert.equal(seen.data.bills, undefined);
  assert.equal(seen.data.lines[0].received, 6);
  const made = await call('POST', '/api/purchase-orders/' + po.data.id + '/receipts', {
    lines: [{ purchase_order_line_id: lineId, quantity: 1 }],
  }, token);
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const denied = await call('DELETE', '/api/goods-receipts/' + made.data.id, null, token);
  assert.equal(denied.status, 403);
});
