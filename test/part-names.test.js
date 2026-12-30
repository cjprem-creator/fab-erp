const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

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

test('short part names replace only the old combined descriptions', async () => {
  const url = await ensureDatabase('fab_part_names');
  process.env.DATABASE_URL = url;
  const persist = require('../lib/persist');
  const client = new Client({ connectionString: url });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS public CASCADE');
  await client.query('CREATE SCHEMA public');
  await persist.migrate(client);

  await client.query(`INSERT INTO customers (id, name) VALUES (1, 'Harbour')`);
  await client.query(`INSERT INTO parts (id, number, name, notes) VALUES
    (1, 'AP100', 'Short bracket', 'Long note'),
    (2, 'AP200', '', '')`);
  await client.query(`INSERT INTO orders (id, order_number, customer_id, status, total, part_id, part_number, part_name, quantity)
    VALUES (1, 'SO1', 1, 'confirmed', 20, 1, 'AP100', 'Short bracket with old notes', 2)`);
  await client.query(`INSERT INTO order_items (id, order_id, line_no, part_id, part_number, part_name, quantity, unit_price, line_total) VALUES
    (1, 1, 1, 1, 'AP100', 'Short bracket with old notes', 2, 10, 20),
    (2, 1, 2, 1, 'AP100', 'Short bracket', 1, 10, 10),
    (3, 1, 3, 1, 'AP100', 'Custom plate', 1, 10, 10),
    (4, 1, 4, 2, 'AP200', 'Nameless part extra', 1, 10, 10),
    (5, 1, 5, NULL, 'FREE', 'Short bracket with old notes', 1, 10, 10)`);
  await client.query(`INSERT INTO works_orders (id, number, order_id, order_item_id, customer_id, part_id, part_number, part_name, quantity, status)
    VALUES
    (1, 'WO1', 1, 1, 1, 1, 'AP100', 'Short bracket with old notes', 2, 'not_started'),
    (2, 'WO2', 1, 3, 1, 1, 'AP100', 'Custom plate', 1, 'finished')`);
  await client.query(`INSERT INTO delivery_dockets (id, number, order_id, customer_id, status) VALUES (1, 'DEL1', 1, 1, 'delivered')`);
  await client.query(`INSERT INTO delivery_docket_lines (id, docket_id, line_no, order_item_id, part_id, part_number, part_name, quantity, unit) VALUES
    (1, 1, 1, 1, 1, 'AP100', 'Short bracket with old notes', 2, 'pcs'),
    (2, 1, 2, 3, 1, 'AP100', 'Custom plate', 1, 'pcs')`);
  await client.query(`INSERT INTO invoices (id, invoice_number, customer_id, order_id, status, total, subtotal, gst)
    VALUES (1, 'INV1', 1, 1, 'paid', 22, 20, 2)`);
  await client.query(`INSERT INTO invoice_lines (id, invoice_id, line_no, order_item_id, part_id, part_number, part_name, quantity, unit, unit_price, line_total)
    VALUES (1, 1, 1, 1, 1, 'AP100', 'Short bracket with old notes', 2, 'pcs', 10, 20)`);

  const sql = fs.readFileSync(path.join(__dirname, '../lib/sql/030_short_part_names.sql'), 'utf8');
  await client.query(sql);
  await client.query(sql);

  const items = await client.query('SELECT id, part_name, quantity, unit_price, line_total FROM order_items ORDER BY id');
  assert.deepEqual(items.rows.map(row => row.part_name), [
    'Short bracket',
    'Short bracket',
    'Custom plate',
    'Nameless part extra',
    'Short bracket with old notes',
  ]);
  assert.equal(Number(items.rows[0].quantity), 2);
  assert.equal(Number(items.rows[0].unit_price), 10);
  assert.equal(Number(items.rows[0].line_total), 20);

  const order = await client.query('SELECT part_name, status, total, quantity FROM orders WHERE id = 1');
  assert.equal(order.rows[0].part_name, 'Short bracket');
  assert.equal(order.rows[0].status, 'confirmed');
  assert.equal(Number(order.rows[0].total), 20);
  assert.equal(Number(order.rows[0].quantity), 2);

  const works = await client.query('SELECT id, part_name, status, quantity FROM works_orders ORDER BY id');
  assert.equal(works.rows[0].part_name, 'Short bracket');
  assert.equal(works.rows[0].status, 'not_started');
  assert.equal(Number(works.rows[0].quantity), 2);
  assert.equal(works.rows[1].part_name, 'Custom plate');
  assert.equal(works.rows[1].status, 'finished');

  const dockets = await client.query('SELECT id, part_name, quantity FROM delivery_docket_lines ORDER BY id');
  assert.equal(dockets.rows[0].part_name, 'Short bracket');
  assert.equal(Number(dockets.rows[0].quantity), 2);
  assert.equal(dockets.rows[1].part_name, 'Custom plate');

  const invoice = await client.query('SELECT part_name, quantity, unit_price, line_total FROM invoice_lines WHERE id = 1');
  assert.equal(invoice.rows[0].part_name, 'Short bracket with old notes');
  assert.equal(Number(invoice.rows[0].quantity), 2);
  assert.equal(Number(invoice.rows[0].unit_price), 10);
  assert.equal(Number(invoice.rows[0].line_total), 20);

  const applied = await client.query(`SELECT version FROM schema_migrations WHERE version = '030_short_part_names'`);
  assert.equal(applied.rows.length, 1);
  await client.end();
});
