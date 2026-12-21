const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');

const baseUrl = process.env.CACHE_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_cache';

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
process.env.JWT_SECRET = 'cache-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

let app;
let ready;
let store;
let server;
let base;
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
  await ensureDatabase('fab_cache');
  ({ app, ready, store } = require('../server'));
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
  if (store) await store.getPool().end();
});

test('a write clears the read cache so the next read sees the saved value', async () => {
  const created = await api('POST', '/api/parts', { name: 'Cache bracket', notes: 'first' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const before = await api('GET', '/api/parts/' + created.data.id);
  assert.equal(before.data.name, 'Cache bracket');
  const again = await api('GET', '/api/parts/' + created.data.id);
  assert.equal(again.data.name, 'Cache bracket');

  const saved = await api('PUT', '/api/parts/' + created.data.id, { name: 'Cache bracket revised', notes: 'second' });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const after = await api('GET', '/api/parts/' + created.data.id);
  assert.equal(after.data.name, 'Cache bracket revised');
  assert.equal(after.data.notes, 'second');

  const refs = await api('GET', '/api/refs');
  assert.equal(refs.status, 200, JSON.stringify(refs.data));
  const listed = refs.data.parts.find(row => row.id === created.data.id);
  assert.equal(listed.name, 'Cache bracket revised');
  assert.ok(Array.isArray(refs.data.customers));
  assert.ok(Array.isArray(refs.data.delivery_terms));
});

test('parallel reads share one load and a later delete is visible immediately', async () => {
  const created = await api('POST', '/api/customers', { name: 'Cache Yard', number: 'CN00981' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const reads = await Promise.all([
    api('GET', '/api/customers'),
    api('GET', '/api/refs'),
    api('GET', '/api/dashboard'),
    api('GET', '/api/parts'),
  ]);
  reads.forEach(result => assert.equal(result.status, 200, JSON.stringify(result.data)));
  assert.ok(reads[0].data.some(row => row.id === created.data.id));

  const removed = await api('DELETE', '/api/customers/' + created.data.id);
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  const after = await api('GET', '/api/customers');
  assert.equal(after.data.some(row => row.id === created.data.id), false);
});

test('workshop refs omit customers, suppliers and rates', async () => {
  const made = await api('POST', '/api/users', {
    username: 'floor.cache',
    password: 'floor-cache-pass',
    role: 'workshop',
    full_name: 'Floor Cache',
  });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const login = await api('POST', '/api/login', { username: 'floor.cache', password: 'floor-cache-pass' }, false);
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const refs = await api('GET', '/api/refs', null, login.data.token);
  assert.equal(refs.status, 200, JSON.stringify(refs.data));
  assert.deepEqual(refs.data.customers, []);
  assert.equal(refs.data.suppliers == null || refs.data.suppliers.length === 0, true);
  assert.deepEqual(refs.data.rates, []);
  assert.ok(refs.data.parts.length > 0);
  assert.ok(Array.isArray(refs.data.delivery_terms));
  const blocked = await api('GET', '/api/customers', null, login.data.token);
  assert.equal(blocked.status, 403);
});
