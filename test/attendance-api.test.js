const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');

process.env.DATABASE_URL = process.env.ATTENDANCE_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_attendance';
process.env.JWT_SECRET = 'attendance-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

let app;
let ready;
const attendance = require('../lib/attendance');

let base;
let server;
let token;
let clockToken;

async function api(method, urlPath, body, auth, extraHeaders) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(auth ? { Authorization: 'Bearer ' + auth } : auth === false ? {} : { Authorization: 'Bearer ' + token }),
      ...(extraHeaders || {}),
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

test.before(async () => {
  const admin = new Client({ connectionString: 'postgres://fab:fab@127.0.0.1:5432/postgres' });
  await admin.connect();
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = 'fab_attendance'");
  if (!exists.rows.length) await admin.query('CREATE DATABASE fab_attendance');
  await admin.end();
  ({ app, ready } = require('../server'));
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const login = await api('POST', '/api/login', { username: 'admin', password: 'admin123' }, false);
  assert.equal(login.status, 200);
  token = login.data.token;
  const clock = await api('POST', '/api/clock/signin', { username: 'admin', password: 'admin123' }, false);
  assert.equal(clock.status, 200, JSON.stringify(clock.data));
  clockToken = clock.data.token;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  const { store } = require('../server');
  await store.getPool().end();
});

test('PIN attempts are rate limited and a lazy board read applies auto clock-out', async () => {
  attendance.resetPinFailures();
  const created = await api('POST', '/api/employees', { name: 'Sam', pin: '4321', active: true });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.pin_hash, undefined);
  const hidden = await api('GET', '/api/clock/employees', null, false);
  assert.equal(hidden.status, 401);
  const listed = await api('GET', '/api/clock/employees', null, clockToken);
  assert.equal(listed.status, 200);
  assert.equal(listed.data.some(row => row.pin_hash), false);

  for (let i = 0; i < 5; i += 1) {
    const bad = await api('POST', '/api/clock/login', { employee_id: created.data.id, pin: '0000' }, clockToken);
    assert.equal(bad.status, 401);
  }
  const blocked = await api('POST', '/api/clock/login', { employee_id: created.data.id, pin: '4321' }, clockToken);
  assert.equal(blocked.status, 429);

  attendance.resetPinFailures();
  process.env.ATTENDANCE_NOW = attendance.melbourneInstant('2026-12-30', '08:00').toISOString();
  const login = await api('POST', '/api/clock/login', { employee_id: created.data.id, pin: '4321' }, clockToken);
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const clocked = await api('POST', '/api/clock/action', { action: 'in' }, clockToken, { 'X-Clock-Session': login.data.token });
  assert.equal(clocked.status, 200, JSON.stringify(clocked.data));

  process.env.ATTENDANCE_NOW = attendance.melbourneInstant('2026-12-30', '17:00').toISOString();
  const board = await api('GET', '/api/attendance/board');
  assert.equal(board.status, 200, JSON.stringify(board.data));
  const person = board.data.people.find(row => row.id === created.data.id);
  assert.equal(person.state, 'out');
  const entries = await api('GET', '/api/attendance/entries');
  const work = entries.data.entries.find(row => row.employee_id === created.data.id && row.kind === 'work');
  assert.equal(work.auto_clock_out, true);
  assert.equal(work.ended_at, attendance.melbourneInstant('2026-12-30', '15:21').toISOString());
  delete process.env.ATTENDANCE_NOW;
});

test('working hours default to the 38 hour week and leave APIs are admin only', async () => {
  const hours = await api('GET', '/api/attendance/hours');
  assert.equal(hours.status, 200, JSON.stringify(hours.data));
  assert.equal(hours.data.weekly_normal_hours, 38);
  assert.equal(hours.data.days[0].start_time, '06:30');
  assert.equal(hours.data.days[0].end_time, '15:06');
  assert.equal(hours.data.days[0].unpaid_break_min, 30);
  assert.equal(hours.data.days[4].end_time, '12:06');
  assert.equal(hours.data.job_cutoff, '18:00');

  const created = await api('POST', '/api/users', {
    username: 'office.leave', full_name: 'Office Leave', email: 'office.leave@example.com', role: 'office', password: 'office-pass-1',
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const login = await api('POST', '/api/login', { username: 'office.leave', password: 'office-pass-1' }, false);
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const office = login.data.token;
  for (const path of ['/api/attendance/leave/suggestions', '/api/attendance/leave', '/api/attendance/holidays', '/api/attendance/hours']) {
    const denied = await api('GET', path, null, office);
    assert.equal(denied.status, 403, path);
  }
  const deniedPost = await api('POST', '/api/attendance/holidays', { date: '2026-12-25', name: 'Christmas' }, office);
  assert.equal(deniedPost.status, 403);
});
