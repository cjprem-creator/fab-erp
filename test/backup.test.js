const test = require('node:test');
const assert = require('node:assert/strict');
const { Client, Pool } = require('pg');
const zlib = require('zlib');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const bcrypt = require('bcryptjs');

const baseUrl = process.env.TEST_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_test';

function swapDb(url, name) {
  return url.replace(/\/[^/?]+(\?|$)/, '/' + name + '$1');
}

async function ensureDatabase(name) {
  const admin = new Client({ connectionString: swapDb(baseUrl, 'postgres') });
  await admin.connect();
  const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!exists.rows.length) await admin.query('CREATE DATABASE ' + name);
  await admin.end();
  return swapDb(baseUrl, name);
}

let app;
let ready;
let store;
let server;
let base;
let token;
let dstUrl;

function norm(value) {
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return { $bytea: value.toString('base64') };
  if (Array.isArray(value)) return value.map(norm);
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).sort().forEach(key => { out[key] = norm(value[key]); });
    return out;
  }
  return value;
}

test.before(async () => {
  const srcUrl = await ensureDatabase('fab_backup_src');
  dstUrl = await ensureDatabase('fab_backup_dst');
  process.env.DATABASE_URL = srcUrl;
  process.env.JWT_SECRET = 'test-secret';
  process.env.NODE_ENV = 'test';
  process.env.RESET_DB = '1';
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
  const body = await login.json();
  assert.equal(login.status, 200);
  token = body.token;
  await store.query(
    `INSERT INTO users (id, username, password, role, row_version) VALUES ($1, 'clerk', $2, 'staff', 1)`,
    [50, bcrypt.hashSync('clerk-pass', 4)]
  );
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (store) await store.getPool().end();
});

test('backup requires an admin and returns gzipped table counts', async () => {
  const missing = await fetch(base + '/api/admin/backup');
  assert.equal(missing.status, 401);
  const clerkLogin = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'clerk', password: 'clerk-pass' }),
  });
  const clerk = await clerkLogin.json();
  assert.equal(clerkLogin.status, 200);
  const forbidden = await fetch(base + '/api/admin/backup', { headers: { Authorization: 'Bearer ' + clerk.token } });
  assert.equal(forbidden.status, 403);

  const res = await fetch(base + '/api/admin/backup', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/gzip');
  const disposition = res.headers.get('content-disposition') || '';
  assert.match(disposition, /attachment; filename="faberx-backup-\d{4}-\d{2}-\d{2}-\d{4}\.json\.gz"/);
  const snapshot = JSON.parse(zlib.gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8'));
  assert.equal(snapshot.format, 'aprp-backup');
  assert.equal(snapshot.format_version, 1);
  assert.ok(snapshot.schema_version);
  assert.ok(snapshot.tables.schema_migrations);
  const names = await store.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`);
  names.rows.forEach(row => {
    assert.ok(snapshot.tables[row.table_name], row.table_name);
    assert.equal(snapshot.counts[row.table_name], snapshot.tables[row.table_name].rows.length);
  });
  const parts = await store.query('SELECT count(*)::int AS n FROM parts');
  assert.equal(snapshot.counts.parts, parts.rows[0].n);
  assert.ok(snapshot.counts.parts > 0);
});

test('a backup round-trips into an empty database', async () => {
  const res = await fetch(base + '/api/admin/backup', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(res.status, 200);
  const gz = Buffer.from(await res.arrayBuffer());
  const snapshot = JSON.parse(zlib.gunzipSync(gz).toString('utf8'));
  const file = path.join(os.tmpdir(), 'aprp-roundtrip.json.gz');
  fs.writeFileSync(file, gz);

  const persist = require('../lib/persist');
  const dst = new Pool({ connectionString: dstUrl });
  const client = await dst.connect();
  await client.query('DROP SCHEMA IF EXISTS public CASCADE');
  await client.query('CREATE SCHEMA public');
  await client.query('GRANT ALL ON SCHEMA public TO CURRENT_USER');
  await client.query('GRANT ALL ON SCHEMA public TO public');
  await persist.migrate(client);
  client.release();
  const tables = Object.keys(snapshot.tables).filter(name => name !== 'schema_migrations');
  const truncate = 'TRUNCATE ' + tables.map(name => '"' + name.replace(/"/g, '""') + '"').join(', ') + ' RESTART IDENTITY CASCADE';

  const refused = await runRestore(file, dstUrl, ['--confirm']);
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /already have rows/);

  await dst.query(truncate);
  const restored = await runRestore(file, dstUrl, ['--confirm']);
  assert.equal(restored.code, 0, restored.stderr);

  for (const name of Object.keys(snapshot.tables)) {
    if (name === 'schema_migrations') continue;
    const columns = snapshot.tables[name].columns;
    const selected = columns.map(column => '"' + column.replace(/"/g, '""') + '"').join(', ');
    const rows = await dst.query('SELECT ' + selected + ' FROM "' + name.replace(/"/g, '""') + '"');
    assert.equal(rows.rows.length, snapshot.counts[name], name);
    const fromDb = rows.rows.map(row => columns.map(column => norm(row[column])));
    const fromFile = snapshot.tables[name].rows.map(row => row.map(norm));
    fromDb.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    fromFile.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    assert.deepEqual(fromDb, fromFile, name);
  }
  await dst.end();
});

function runRestore(file, databaseUrl, args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'restore-backup.js'), file].concat(args), {
      env: Object.assign({}, process.env, { DATABASE_URL: databaseUrl }),
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('close', code => resolve({ code, stderr }));
  });
}
