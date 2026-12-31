const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');

const baseUrl = process.env.WORKS_REOPEN_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_works_reopen';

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

let customerSeq = 82000;

async function seedFinishedWorks(qty) {
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  assert.ok(part, 'expected seeded part AP04655');
  customerSeq += 1;
  const createdCustomer = await api('POST', '/api/customers', { number: 'CN' + customerSeq, name: 'Reopen Yard ' + customerSeq });
  assert.equal(createdCustomer.status, 200, JSON.stringify(createdCustomer.data));
  const order = await api('POST', '/api/orders', {
    customer_id: createdCustomer.data.id,
    due_date: '2026-12-31',
    lines: [{ part_id: part.id, quantity: qty, unit_price: 100 }],
  });
  assert.equal(order.status, 200, JSON.stringify(order.data));
  const released = await api('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: qty }],
  });
  assert.equal(released.status, 200, JSON.stringify(released.data));
  const finished = await api('POST', '/api/works-orders/' + released.data[0].id + '/finish', {
    quantity: qty,
    finished_at: '2026-12-01',
  });
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  return { part, customer: createdCustomer.data, order: order.data, works: finished.data };
}

test.before(async () => {
  await ensureDatabase('fab_works_reopen');
  process.env.DATABASE_URL = baseUrl;
  process.env.JWT_SECRET = 'works-reopen-test-secret';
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
    username: 'office.reopen', full_name: 'Office Reopen', role: 'office', password: 'office-reopen-1',
  });
  assert.equal(office.status, 200, JSON.stringify(office.data));
  const workshop = await api('POST', '/api/users', {
    username: 'workshop.reopen', full_name: 'Workshop Reopen', role: 'workshop', password: 'workshop-reopen-1',
  });
  assert.equal(workshop.status, 200, JSON.stringify(workshop.data));
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await store.getPool().end();
});

test.describe('works order reopen and finished qty', { concurrency: false }, () => {

test('admin can put a finished works order back into production and office cannot', async () => {
  const seeded = await seedFinishedWorks(4);
  const officeLogin = await api('POST', '/api/login', { username: 'office.reopen', password: 'office-reopen-1' }, false);
  const workshopLogin = await api('POST', '/api/login', { username: 'workshop.reopen', password: 'workshop-reopen-1' }, false);
  const officeDenied = await api('POST', '/api/works-orders/' + seeded.works.id + '/reopen', {
    row_version: seeded.works.row_version,
  }, officeLogin.data.token);
  assert.equal(officeDenied.status, 403);
  const workshopDenied = await api('POST', '/api/works-orders/' + seeded.works.id + '/reopen', {
    row_version: seeded.works.row_version,
  }, workshopLogin.data.token);
  assert.equal(workshopDenied.status, 403);
  const before = await api('GET', '/api/works-orders/' + seeded.works.id);
  const reopened = await api('POST', '/api/works-orders/' + seeded.works.id + '/reopen', {
    row_version: before.data.row_version,
  });
  assert.equal(reopened.status, 200, JSON.stringify(reopened.data));
  assert.equal(reopened.data.status, 'in_progress');
  assert.equal(reopened.data.finished_at, '');
  assert.equal(Number(reopened.data.finished_qty), 4);
  assert.ok(Number(reopened.data.row_version) > Number(before.data.row_version));
  assert.ok(reopened.data.updated_by);
  const order = await api('GET', '/api/orders/' + seeded.order.id);
  assert.equal(order.data.status, 'in_production');
});

test('admin finished qty cannot go below delivered or above the works order quantity', async () => {
  const seeded = await seedFinishedWorks(6);
  const docket = await api('POST', '/api/orders/' + seeded.order.id + '/delivery-dockets', {
    lines: [{ order_item_id: seeded.order.lines[0].id, quantity: 4 }],
    docket_date: '2026-12-02',
  });
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
  const current = await api('GET', '/api/works-orders/' + seeded.works.id);
  const tooLow = await api('POST', '/api/works-orders/' + seeded.works.id + '/finished-qty', {
    finished_qty: 3,
    row_version: current.data.row_version,
  });
  assert.equal(tooLow.status, 400);
  assert.match(tooLow.data.error, /already delivered/);
  const tooHigh = await api('POST', '/api/works-orders/' + seeded.works.id + '/finished-qty', {
    finished_qty: 7,
    row_version: current.data.row_version,
  });
  assert.equal(tooHigh.status, 400);
  assert.match(tooHigh.data.error, /works order quantity/);
  const officeLogin = await api('POST', '/api/login', { username: 'office.reopen', password: 'office-reopen-1' }, false);
  const officeDenied = await api('POST', '/api/works-orders/' + seeded.works.id + '/finished-qty', {
    finished_qty: 5,
    row_version: current.data.row_version,
  }, officeLogin.data.token);
  assert.equal(officeDenied.status, 403);
  const lowered = await api('POST', '/api/works-orders/' + seeded.works.id + '/finished-qty', {
    finished_qty: 4,
    row_version: current.data.row_version,
  });
  assert.equal(lowered.status, 200, JSON.stringify(lowered.data));
  assert.equal(Number(lowered.data.finished_qty), 4);
  assert.equal(lowered.data.status, 'in_progress');
  assert.equal(lowered.data.finished_at, '');
  assert.ok(Number(lowered.data.row_version) > Number(current.data.row_version));
  assert.ok(lowered.data.updated_by);
});

test('works order editors can save finished qty from a docket and the server still blocks over-ready dockets', async () => {
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  customerSeq += 1;
  const customer = await api('POST', '/api/customers', { number: 'CN' + customerSeq, name: 'Cover Yard ' + customerSeq });
  const order = await api('POST', '/api/orders', {
    customer_id: customer.data.id,
    due_date: '2026-12-31',
    lines: [{ part_id: part.id, quantity: 5, unit_price: 40 }],
  });
  const released = await api('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 5 }],
  });
  const workshopLogin = await api('POST', '/api/login', { username: 'workshop.reopen', password: 'workshop-reopen-1' }, false);
  const blocked = await api('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 5 }],
  }, workshopLogin.data.token);
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.error, /Finished quantity not yet delivered/);
  const saved = await api('POST', '/api/works-orders/finished-qty', {
    works_orders: [{ id: released.data[0].id, finished_qty: 5 }],
  }, workshopLogin.data.token);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.works_orders[0].status, 'finished');
  assert.equal(Number(saved.data.works_orders[0].finished_qty), 5);
  const docket = await api('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 5 }],
  }, workshopLogin.data.token);
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
});

});
