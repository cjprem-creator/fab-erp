const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DATABASE_URL = process.env.CUSTOMER_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_customers';
process.env.JWT_SECRET = 'customer-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

const { app, ready } = require('../server');

let base;
let server;
let token;

async function api(method, urlPath, body) {
  const res = await fetch(base + urlPath, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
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
  const login = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' }),
  });
  token = (await login.json()).token;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  const { store } = require('../server');
  await store.getPool().end();
});

test('the next customer number is one above the highest plain CN number', async () => {
  const empty = await api('GET', '/api/customers/next-number');
  assert.equal(empty.status, 200, JSON.stringify(empty.data));
  assert.equal(empty.data.number, 'CN00001');
  const plain = await api('POST', '/api/customers', { number: 'CN00489', name: 'Top plain' });
  assert.equal(plain.status, 200, JSON.stringify(plain.data));
  const odd = await api('POST', '/api/customers', { number: 'CN00489', name: 'Clash' });
  assert.equal(odd.status, 400);
  const { store } = require('../server');
  await store.query(`INSERT INTO customers (id, name, number, created_at) VALUES (9901, 'Odd number', 'CN00489CS', now())`);
  const next = await api('GET', '/api/customers/next-number');
  assert.equal(next.data.number, 'CN00490');
  const kept = await api('GET', '/api/customers?q=CN00489');
  assert.ok(kept.data.some(row => row.number === 'CN00489' && row.name === 'Top plain'));
});

test('customer numbers are entered, required, and unique regardless of case', async () => {
  const missing = await api('POST', '/api/customers', { name: 'No Number' });
  assert.equal(missing.status, 400);
  assert.match(missing.data.error, /number/i);

  const created = await api('POST', '/api/customers', {
    number: ' cn00123 ',
    name: 'Manual Yard',
    abn: '71 614 203 191',
    status: 'Interested',
    tax_rate: 10,
    billing_city: 'South Yarra',
    drive_url: 'https://drive.google.com/drive/folders/keep',
    drive_path: 'G:\\My Drive\\Keep',
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.number, 'CN00123');
  assert.equal(created.data.abn, '71 614 203 191');
  assert.equal(created.data.billing_city, 'South Yarra');
  assert.equal(Number(created.data.tax_rate), 10);
  assert.equal(created.data.drive_path, 'G:\\My Drive\\Keep');

  const clash = await api('POST', '/api/customers', { number: 'CN00123', name: 'Other Yard' });
  assert.equal(clash.status, 400);
  assert.match(clash.data.error, /already used/);

  const bad = await api('POST', '/api/customers', { number: 'CN123', name: 'Short' });
  assert.equal(bad.status, 400);

  const edited = await api('PUT', '/api/customers/' + created.data.id, {
    number: 'CN00124',
    name: 'Manual Yard',
    abn: '71 614 203 191',
    status: 'Permanent buyer',
    drive_url: created.data.drive_url,
    drive_path: created.data.drive_path,
    row_version: created.data.row_version,
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.number, 'CN00124');
  assert.equal(edited.data.status, 'Permanent buyer');
  assert.equal(edited.data.drive_url, 'https://drive.google.com/drive/folders/keep');

  const again = await api('POST', '/api/customers', { number: 'CN00124', name: 'Clash' });
  assert.equal(again.status, 400);
});
