const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DATABASE_URL = process.env.SUPPLIER_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_suppliers';
process.env.JWT_SECRET = 'supplier-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

const { app, ready } = require('../server');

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
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test.before(async () => {
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const login = await api('POST', '/api/login', { username: 'admin', password: 'admin123' }, false);
  assert.equal(login.status, 200, JSON.stringify(login.data));
  token = login.data.token;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  const { store } = require('../server');
  await store.getPool().end();
});

test('supplier lead time is stored separately from payment terms', async () => {
  const blank = await api('POST', '/api/suppliers', { name: 'Blank lead', payment_terms_days: 14 });
  assert.equal(blank.status, 200, JSON.stringify(blank.data));
  assert.equal(blank.data.default_lead_time_days, null);
  assert.equal(blank.data.payment_terms_days, 14);

  const zero = await api('POST', '/api/suppliers', { name: 'Same day', default_lead_time_days: 0, payment_terms_days: 7 });
  assert.equal(zero.status, 200, JSON.stringify(zero.data));
  assert.equal(zero.data.default_lead_time_days, 0);
  assert.equal(zero.data.payment_terms_days, 7);

  const before = (await api('GET', '/api/suppliers')).data.find(row => row.id === blank.data.id);
  const saved = await api('PUT', '/api/suppliers/' + blank.data.id, {
    name: 'Blank lead',
    payment_terms_days: 14,
    default_lead_time_days: 21,
    row_version: before.row_version,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.default_lead_time_days, 21);
  assert.equal(saved.data.payment_terms_days, 14);
  assert.equal(saved.data.row_version, before.row_version + 1);

  const cleared = await api('PUT', '/api/suppliers/' + blank.data.id, {
    name: 'Blank lead',
    default_lead_time_days: '',
    row_version: saved.data.row_version,
  });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.data));
  assert.equal(cleared.data.default_lead_time_days, null);
  assert.equal(cleared.data.payment_terms_days, 14);

  const negative = await api('POST', '/api/suppliers', { name: 'Negative lead', default_lead_time_days: -1 });
  assert.equal(negative.status, 400);
  assert.match(negative.data.error, /lead time/i);

  const zeroRow = (await api('GET', '/api/suppliers')).data.find(row => row.id === zero.data.id);
  const text = await api('PUT', '/api/suppliers/' + zero.data.id, {
    name: 'Same day',
    default_lead_time_days: 'soon',
    row_version: zeroRow.row_version,
  });
  assert.equal(text.status, 400);
  assert.match(text.data.error, /lead time/i);

  const listed = await api('GET', '/api/suppliers');
  const row = listed.data.find(item => item.id === zero.data.id);
  assert.equal(row.default_lead_time_days, 0);
  assert.equal(row.payment_terms_days, 7);

  const stale = await api('PUT', '/api/suppliers/' + blank.data.id, {
    name: 'Blank lead',
    row_version: before.row_version,
  });
  assert.equal(stale.status, 409);

  const { store } = require('../server');
  const column = await store.query(`SELECT default_lead_time_days, payment_terms_days FROM suppliers WHERE id = $1`, [zero.data.id]);
  assert.equal(column.rows[0].default_lead_time_days, 0);
  assert.equal(column.rows[0].payment_terms_days, 7);
  await store.query(require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'sql', '023_supplier_lead_time.sql'), 'utf8'));
  const again = await store.query(`SELECT default_lead_time_days FROM suppliers WHERE id = $1`, [zero.data.id]);
  assert.equal(again.rows[0].default_lead_time_days, 0);

  const backupRes = await fetch(base + '/api/admin/backup', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(backupRes.status, 200);
  const snapshot = JSON.parse(require('zlib').gunzipSync(Buffer.from(await backupRes.arrayBuffer())).toString('utf8'));
  assert.ok(snapshot.tables.suppliers.columns.includes('default_lead_time_days'));
  const leadIndex = snapshot.tables.suppliers.columns.indexOf('default_lead_time_days');
  const idIndex = snapshot.tables.suppliers.columns.indexOf('id');
  const backed = snapshot.tables.suppliers.rows.find(row => row[idIndex] === zero.data.id);
  assert.equal(backed[leadIndex], 0);
});

test('supplier numbers can be set, and the next automatic number moves past them', async () => {
  const next = await api('GET', '/api/suppliers/next-number');
  assert.equal(next.status, 200, JSON.stringify(next.data));
  assert.match(next.data.number, /^V\d{5}$/);

  const manual = await api('POST', '/api/suppliers', { name: 'Imported plate', number: ' v00082 ' });
  assert.equal(manual.status, 200, JSON.stringify(manual.data));
  assert.equal(manual.data.number, 'V00082');

  const clash = await api('POST', '/api/suppliers', { name: 'Clash', number: 'V00082' });
  assert.equal(clash.status, 400);
  assert.match(clash.data.error, /already used/i);

  const bad = await api('POST', '/api/suppliers', { name: 'Bad number', number: 'SUP-1' });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /V followed by digits/i);

  const auto = await api('POST', '/api/suppliers', { name: 'Next automatic' });
  assert.equal(auto.status, 200, JSON.stringify(auto.data));
  assert.equal(auto.data.number, 'V00083');

  const peeked = await api('GET', '/api/suppliers/next-number');
  assert.equal(peeked.data.number, 'V00084');

  const autoRow = (await api('GET', '/api/suppliers')).data.find(row => row.id === auto.data.id);
  const renamed = await api('PUT', '/api/suppliers/' + auto.data.id, {
    name: 'Next automatic',
    number: 'V00090',
    row_version: autoRow.row_version,
  });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
  assert.equal(renamed.data.number, 'V00090');

  const manualRow = (await api('GET', '/api/suppliers')).data.find(row => row.id === manual.data.id);
  const duplicate = await api('PUT', '/api/suppliers/' + manual.data.id, {
    name: 'Imported plate',
    number: 'v00090',
    row_version: manualRow.row_version,
  });
  assert.equal(duplicate.status, 400);
  assert.match(duplicate.data.error, /already used/i);

  const kept = await api('PUT', '/api/suppliers/' + manual.data.id, {
    name: 'Imported plate',
    row_version: manualRow.row_version,
  });
  assert.equal(kept.status, 200, JSON.stringify(kept.data));
  assert.equal(kept.data.number, 'V00082');
});

test('renaming a supplier number keeps material, purchase order and bill links', async () => {
  const supplier = await api('POST', '/api/suppliers', { name: 'Link steel', number: 'V00110', default_lead_time_days: 5 });
  assert.equal(supplier.status, 200, JSON.stringify(supplier.data));
  const stock = await api('POST', '/api/stock', {
    name: 'Link sheet', sku: 'LINK-SHT', unit: 'pcs', on_hand: 1, procured: true,
    suppliers: [{ supplier_id: supplier.data.id, price: 4 }],
  });
  assert.equal(stock.status, 200, JSON.stringify(stock.data));
  const po = await api('POST', '/api/purchase-orders', {
    supplier_id: supplier.data.id,
    lines: [{ stock_id: stock.data.id, quantity: 2, unit_price: 4 }],
  });
  assert.equal(po.status, 200, JSON.stringify(po.data));
  const receipt = await api('POST', '/api/purchase-orders/' + po.data.id + '/receipts', {
    lines: [{ purchase_order_line_id: po.data.lines[0].id, quantity: 2 }],
  });
  assert.equal(receipt.status, 200, JSON.stringify(receipt.data));
  const bill = await api('POST', '/api/purchase-orders/' + po.data.id + '/bills', {
    supplier_invoice_number: 'LINK-1',
    lines: [{ purchase_order_line_id: po.data.lines[0].id, quantity: 2, unit_price: 4 }],
  });
  assert.equal(bill.status, 200, JSON.stringify(bill.data));

  const supplierRow = (await api('GET', '/api/suppliers')).data.find(row => row.id === supplier.data.id);
  const renamed = await api('PUT', '/api/suppliers/' + supplier.data.id, {
    name: 'Link steel',
    number: 'V00111',
    default_lead_time_days: 5,
    row_version: supplierRow.row_version,
  });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
  assert.equal(renamed.data.number, 'V00111');

  const material = await api('GET', '/api/stock/' + stock.data.id);
  assert.equal(material.data.suppliers[0].supplier_id, supplier.data.id);
  const order = await api('GET', '/api/purchase-orders/' + po.data.id);
  assert.equal(order.data.supplier_id, supplier.data.id);
  assert.equal(order.data.supplier_number, 'V00111');
  const savedBill = await api('GET', '/api/supplier-bills/' + bill.data.id);
  assert.equal(savedBill.data.supplier_id, supplier.data.id);
  assert.equal(savedBill.data.supplier_number, 'V00111');

  const blocked = await api('DELETE', '/api/suppliers/' + supplier.data.id);
  assert.equal(blocked.status, 409);
});

test('workshop cannot change suppliers, and office can', async () => {
  const office = await api('POST', '/api/users', {
    username: 'office.suppliers', full_name: 'Office Suppliers', role: 'office', password: 'office-suppliers-1',
  });
  assert.equal(office.status, 200, JSON.stringify(office.data));
  const workshop = await api('POST', '/api/users', {
    username: 'floor.suppliers', full_name: 'Floor Suppliers', role: 'workshop', password: 'floor-suppliers-1',
  });
  assert.equal(workshop.status, 200, JSON.stringify(workshop.data));
  const officeLogin = await api('POST', '/api/login', { username: 'office.suppliers', password: 'office-suppliers-1' }, false);
  const floorLogin = await api('POST', '/api/login', { username: 'floor.suppliers', password: 'floor-suppliers-1' }, false);
  const created = await api('POST', '/api/suppliers', { name: 'Office plate', default_lead_time_days: 3 }, officeLogin.data.token);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.default_lead_time_days, 3);
  const denied = await api('POST', '/api/suppliers', { name: 'Floor plate' }, floorLogin.data.token);
  assert.equal(denied.status, 403);
  const deniedEdit = await api('PUT', '/api/suppliers/' + created.data.id, { name: 'Floor plate', number: 'V00999' }, floorLogin.data.token);
  assert.equal(deniedEdit.status, 403);
});
