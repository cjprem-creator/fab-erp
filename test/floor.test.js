const test = require('node:test');
const assert = require('node:assert/strict');
const floor = require('../lib/floor');

test('the quote of the day is stable in Melbourne and changes at midnight', () => {
  assert.ok(floor.QUOTES.length >= 365);
  const authors = new Set(floor.QUOTES.map(row => row.author));
  assert.ok(authors.size > 20);
  floor.QUOTES.forEach(row => {
    assert.ok(row.text && row.author);
  });
  const beforeMidnight = floor.melbourneDate(new Date('2026-12-17T12:59:00Z'));
  const afterMidnight = floor.melbourneDate(new Date('2026-12-17T13:00:00Z'));
  assert.equal(beforeMidnight, '2026-12-17');
  assert.equal(afterMidnight, '2026-12-18');
  const first = floor.quoteForDate('2026-12-17');
  const again = floor.quoteForDate('2026-12-17');
  const next = floor.quoteForDate('2026-12-18');
  assert.deepEqual(first, again);
  assert.equal(first.date, '2026-12-17');
  assert.notEqual(first.text, next.text);
  assert.equal(next.date, '2026-12-18');
});

test('works snapshot counts overdue, today, this week, in progress and not started', () => {
  const today = '2026-12-17';
  const rows = [
    { id: 1, number: 'WO00002', status: 'not_started', due_date: '2026-12-16', quantity: 2, finished_qty: 0, part_id: 21, order_id: 31, part_number: 'AP1', part_name: 'Late', customer_id: 11, customer_number: 'CN1', customer_name: 'Acme', order_number: 'SO1' },
    { id: 2, number: 'WO00001', status: 'in_progress', due_date: '2026-12-17', quantity: 4, finished_qty: 1, part_number: 'AP2', part_name: 'Today', customer_number: 'CN2', customer_name: 'Bay', order_number: 'SO2' },
    { id: 3, number: 'WO00003', status: 'not_started', due_date: '2026-12-19', quantity: 1, finished_qty: 0, part_number: 'AP3', part_name: 'Week', customer_number: 'CN3', customer_name: 'Yard', order_number: 'SO3' },
    { id: 4, number: 'WO00004', status: 'finished', due_date: '2026-12-10', quantity: 9, finished_qty: 9, part_number: 'AP4', part_name: 'Done', customer_number: 'CN4', customer_name: 'Old', order_number: 'SO4' },
    { id: 5, number: 'WO00005', status: 'cancelled', due_date: '2026-12-17', quantity: 3, finished_qty: 0, part_number: 'AP5', part_name: 'Stopped', customer_number: 'CN5', customer_name: 'Stop', order_number: 'SO5' },
  ];
  const snap = floor.snapshot(rows, today);
  assert.equal(snap.counts.overdue, 1);
  assert.equal(snap.counts.due_today, 1);
  assert.equal(snap.counts.due_week, 1);
  assert.equal(snap.counts.in_progress, 1);
  assert.equal(snap.counts.not_started, 2);
  assert.deepEqual(snap.works.map(row => row.number), ['WO00002', 'WO00001', 'WO00003']);
  assert.equal(snap.works[0].overdue, true);
  assert.equal(snap.works[1].finished_qty, 1);
  assert.equal(snap.works[0].customer_id, 11);
  assert.equal(snap.works[0].customer_number, 'CN1');
  assert.equal(snap.works[0].part_id, 21);
  assert.equal(snap.works[0].order_id, 31);
  assert.equal(snap.works[0].customer_name, 'Acme');
  assert.equal(floor.inBucket(rows[0], 'overdue', today), true);
  assert.equal(floor.inBucket(rows[3], 'overdue', today), false);
});

process.env.DATABASE_URL = process.env.FLOOR_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_floor';
process.env.JWT_SECRET = 'floor-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

const { app, ready } = require('../server');
let base;
let server;
let adminToken;

async function call(method, urlPath, body, token) {
  const res = await fetch(base + urlPath, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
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
  else if (value && typeof value === 'object') Object.keys(value).forEach(key => { set.add(key); keysOf(value[key], set); });
  return set;
}

test.before(async () => {
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const login = await call('POST', '/api/login', { username: 'admin', password: 'admin123' });
  adminToken = login.data.token;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  const { store } = require('../server');
  await store.getPool().end();
});

test('the dashboard quote and works snapshot have no money for Workshop', async () => {
  const created = await call('POST', '/api/users', {
    username: 'floor.board', full_name: 'Floor Board', role: 'workshop', password: 'floor-board-1',
  }, adminToken);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const login = await call('POST', '/api/login', { username: 'floor.board', password: 'floor-board-1' });
  const board = await call('GET', '/api/dashboard', null, login.data.token);
  assert.equal(board.status, 200, JSON.stringify(board.data));
  assert.ok(board.data.quote.text);
  assert.ok(board.data.quote.author);
  assert.equal(board.data.quote.date, floor.melbourneDate(new Date()));
  const again = await call('GET', '/api/dashboard', null, login.data.token);
  assert.equal(again.data.quote.text, board.data.quote.text);
  for (const key of ['unit_price', 'unit_cost', 'price', 'cost', 'total', 'line_total', 'gst', 'subtotal', 'margin_pct', 'hourly_rate']) {
    assert.equal(keysOf(board.data).has(key), false, key);
  }
});
