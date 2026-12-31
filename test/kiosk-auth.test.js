const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const access = require('../lib/access');
const attendance = require('../lib/attendance');

process.env.DATABASE_URL = process.env.KIOSK_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_kiosk';
process.env.JWT_SECRET = 'kiosk-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

const { app, ready } = require('../server');

let base;
let server;
let adminToken;

async function call(method, urlPath, body, token, extraHeaders) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(extraHeaders || {}),
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

async function login(username, password) {
  const result = await call('POST', '/api/login', { username, password });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data;
}

test.before(async () => {
  const admin = new Client({ connectionString: 'postgres://fab:fab@127.0.0.1:5432/postgres' });
  await admin.connect();
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = 'fab_kiosk'");
  if (!exists.rows.length) await admin.query('CREATE DATABASE fab_kiosk');
  await admin.end();
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  adminToken = (await login('admin', 'admin123')).token;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  const { store } = require('../server');
  await store.getPool().end();
});

test.describe('kiosk users', { concurrency: false }, () => {

test('kiosk branding is hidden until the iPad is signed in', async () => {
  const clock = await call('GET', '/api/clock/branding');
  assert.equal(clock.status, 401);
  const pickup = await call('GET', '/api/pickup/branding');
  assert.equal(pickup.status, 401);
  const publicBrand = await call('GET', '/api/company/branding');
  assert.equal(publicBrand.status, 404);
});

test('kiosk sign-in returns 401 for bad credentials', async () => {
  const clock = await call('POST', '/api/clock/signin', { username: 'clock.ipad', password: 'wrong' });
  assert.equal(clock.status, 401);
  assert.equal(clock.data.error, 'Invalid credentials');
  const pickup = await call('POST', '/api/pickup/signin', { username: 'pickup.ipad', password: 'wrong' });
  assert.equal(pickup.status, 401);
  assert.equal(pickup.data.error, 'Invalid credentials');
});

test('clock and pickup roles stay off the main app and cannot see each other', async () => {
  assert.equal(access.allowed({ role: 'clock', permissions: null }, 'GET', '/api/me'), true);
  assert.equal(access.allowed({ role: 'clock', permissions: null }, 'GET', '/api/dashboard'), false);
  assert.equal(access.allowed({ role: 'pickup', permissions: null }, 'GET', '/api/orders'), false);
  assert.equal(access.storedPermissions('clock', { see_prices: true, pages: { orders: { view: true, edit: true } } }), null);

  const clockUser = await call('POST', '/api/users', {
    username: 'clock.ipad', full_name: 'Clock iPad', role: 'clock', password: 'clock-ipad-pass',
    permissions: { see_prices: true, pages: { orders: { view: true, edit: true } } },
  }, adminToken);
  assert.equal(clockUser.status, 200, JSON.stringify(clockUser.data));
  assert.equal(clockUser.data.role, 'clock');
  assert.equal(clockUser.data.role_label, 'Clock');
  assert.equal(clockUser.data.permissions, null);

  const pickupUser = await call('POST', '/api/users', {
    username: 'pickup.ipad', full_name: 'Pickup iPad', role: 'pickup', password: 'pickup-ipad-pass',
  }, adminToken);
  assert.equal(pickupUser.status, 200, JSON.stringify(pickupUser.data));
  assert.equal(pickupUser.data.role_label, 'Pickup');

  const clockMain = await login('clock.ipad', 'clock-ipad-pass');
  assert.equal(clockMain.user.role, 'clock');
  for (const path of ['/api/dashboard', '/api/orders', '/api/customers', '/api/users', '/api/admin/backup', '/api/google-drive', '/api/employees', '/api/refs']) {
    const denied = await call('GET', path, null, clockMain.token);
    assert.equal(denied.status, 403, path + ' ' + JSON.stringify(denied.data));
  }
  const me = await call('GET', '/api/me', null, clockMain.token);
  assert.equal(me.status, 200);
  assert.equal(me.data.user.role, 'clock');

  const pickupMain = await login('pickup.ipad', 'pickup-ipad-pass');
  const pickupDenied = await call('GET', '/api/quotes', null, pickupMain.token);
  assert.equal(pickupDenied.status, 403);

  const clockOnPickup = await call('POST', '/api/pickup/signin', { username: 'clock.ipad', password: 'clock-ipad-pass' });
  assert.equal(clockOnPickup.status, 403);
  const pickupOnClock = await call('POST', '/api/clock/signin', { username: 'pickup.ipad', password: 'pickup-ipad-pass' });
  assert.equal(pickupOnClock.status, 403);
  const office = await call('POST', '/api/users', {
    username: 'office.kiosk', full_name: 'Office Kiosk', role: 'office', password: 'office-kiosk-1',
  }, adminToken);
  assert.equal(office.status, 200, JSON.stringify(office.data));
  const officeClock = await call('POST', '/api/clock/signin', { username: 'office.kiosk', password: 'office-kiosk-1' });
  assert.equal(officeClock.status, 403);
});

test('clock and pickup return no names or dockets before the matching sign-in', async () => {
  const employees = await call('GET', '/api/clock/employees');
  assert.equal(employees.status, 401);
  assert.equal(Array.isArray(employees.data), false);
  assert.equal(JSON.stringify(employees.data).toLowerCase().includes('sam'), false);

  const pin = await call('POST', '/api/clock/login', { employee_id: 1, pin: '1234' });
  assert.equal(pin.status, 401);

  const dockets = await call('GET', '/api/pickup/dockets');
  assert.equal(dockets.status, 401);
  assert.equal(Array.isArray(dockets.data), false);

  const status = await call('GET', '/api/pickup/status');
  assert.equal(status.status, 401);

  const clock = await call('POST', '/api/clock/signin', { username: 'clock.ipad', password: 'clock-ipad-pass' });
  assert.equal(clock.status, 200, JSON.stringify(clock.data));
  const named = await call('GET', '/api/clock/employees', null, clock.data.token);
  assert.equal(named.status, 200);
  assert.equal(Array.isArray(named.data), true);

  const pickupClock = await call('GET', '/api/clock/employees', null, clock.data.token);
  assert.equal(pickupClock.status, 200);
  const pickup = await call('POST', '/api/pickup/signin', { username: 'pickup.ipad', password: 'pickup-ipad-pass' });
  assert.equal(pickup.status, 200, JSON.stringify(pickup.data));
  const listed = await call('GET', '/api/pickup/dockets', null, pickup.data.token);
  assert.equal(listed.status, 200);
  const crossed = await call('GET', '/api/pickup/dockets', null, clock.data.token);
  assert.equal(crossed.status, 401);
  const clockCross = await call('GET', '/api/clock/employees', null, pickup.data.token);
  assert.equal(clockCross.status, 401);

  const adminClock = await call('POST', '/api/clock/signin', { username: 'admin', password: 'admin123' });
  assert.equal(adminClock.status, 200, JSON.stringify(adminClock.data));
  const adminPickup = await call('POST', '/api/pickup/signin', { username: 'admin', password: 'admin123' });
  assert.equal(adminPickup.status, 200, JSON.stringify(adminPickup.data));
});

test('kiosk tokens stop working after a password change or deactivation', async () => {
  const clock = await call('POST', '/api/clock/signin', { username: 'clock.ipad', password: 'clock-ipad-pass' });
  assert.equal(clock.status, 200, JSON.stringify(clock.data));
  const pickup = await call('POST', '/api/pickup/signin', { username: 'pickup.ipad', password: 'pickup-ipad-pass' });
  assert.equal(pickup.status, 200, JSON.stringify(pickup.data));

  const users = await call('GET', '/api/users', null, adminToken);
  const clockRow = users.data.find(row => row.username === 'clock.ipad');
  const pickupRow = users.data.find(row => row.username === 'pickup.ipad');

  const changed = await call('PUT', '/api/users/' + clockRow.id, { password: 'clock-ipad-next' }, adminToken);
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  const staleClock = await call('GET', '/api/clock/employees', null, clock.data.token);
  assert.equal(staleClock.status, 401);

  const freshClock = await call('POST', '/api/clock/signin', { username: 'clock.ipad', password: 'clock-ipad-next' });
  assert.equal(freshClock.status, 200, JSON.stringify(freshClock.data));
  const still = await call('GET', '/api/clock/employees', null, freshClock.data.token);
  assert.equal(still.status, 200);

  const off = await call('PUT', '/api/users/' + pickupRow.id, { active: false }, adminToken);
  assert.equal(off.status, 200, JSON.stringify(off.data));
  const stalePickup = await call('GET', '/api/pickup/dockets', null, pickup.data.token);
  assert.equal(stalePickup.status, 401);
  const loginOff = await call('POST', '/api/pickup/signin', { username: 'pickup.ipad', password: 'pickup-ipad-pass' });
  assert.equal(loginOff.status, 401);
  assert.match(loginOff.data.error, /deactivated/);
});

test('employees still clock in with a PIN after the iPad is signed in', async () => {
  process.env.ATTENDANCE_NOW = attendance.melbourneInstant('2026-12-30', '08:00').toISOString();
  const created = await call('POST', '/api/employees', { name: 'Kim', pin: '2468', active: true }, adminToken);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const clock = await call('POST', '/api/clock/signin', { username: 'clock.ipad', password: 'clock-ipad-next' });
  assert.equal(clock.status, 200, JSON.stringify(clock.data));
  const pin = await call('POST', '/api/clock/login', { employee_id: created.data.id, pin: '2468' }, clock.data.token);
  assert.equal(pin.status, 200, JSON.stringify(pin.data));
  const action = await call('POST', '/api/clock/action', { action: 'in' }, clock.data.token, { 'X-Clock-Session': pin.data.token });
  assert.equal(action.status, 200, JSON.stringify(action.data));
  delete process.env.ATTENDANCE_NOW;
});

});
