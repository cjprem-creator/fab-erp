const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_test';
process.env.JWT_SECRET = 'test-secret';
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
      ...(auth === false ? {} : { Authorization: 'Bearer ' + token }),
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

test.before(async () => {
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const login = await api('POST', '/api/login', { username: 'admin', password: 'admin123' }, false);
  assert.equal(login.status, 200);
  token = login.data.token;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  const { store } = require('../server');
  await store.getPool().end();
});

test.describe('http api', { concurrency: false }, () => {

test('changing a password replaces the hash and signs out the old token', async () => {
  const { ensureAdminUser } = require('../server');
  const kept = { users: [{ id: 7, username: 'admin', password: 'already-set', role: 'admin' }] };
  assert.equal(ensureAdminUser(kept), false);
  assert.equal(kept.users[0].password, 'already-set');
  const fresh = { users: [] };
  assert.equal(ensureAdminUser(fresh), true);
  assert.equal(fresh.users.length, 1);
  assert.notEqual(fresh.users[0].password, 'admin123');

  const { store } = require('../server');
  const before = await store.query(`SELECT password FROM users WHERE username = 'admin'`);
  const oldToken = token;
  const next = 'correct-horse-battery';
  const same = await api('POST', '/api/me/password', { current_password: 'admin123', new_password: 'admin123', confirm_password: 'admin123' });
  assert.equal(same.status, 400);
  const short = await api('POST', '/api/me/password', { current_password: 'admin123', new_password: 'shortpass', confirm_password: 'shortpass' });
  assert.equal(short.status, 400);
  const mismatch = await api('POST', '/api/me/password', { current_password: 'admin123', new_password: next, confirm_password: next + 'x' });
  assert.equal(mismatch.status, 400);
  const wrong = await api('POST', '/api/me/password', { current_password: 'not-the-password', new_password: next, confirm_password: next });
  assert.equal(wrong.status, 401);
  const changed = await api('POST', '/api/me/password', { current_password: 'admin123', new_password: next, confirm_password: next });
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.equal(changed.data.ok, true);
  const after = await store.query(`SELECT password, password_changed_at FROM users WHERE username = 'admin'`);
  assert.notEqual(after.rows[0].password, before.rows[0].password);
  assert.ok(after.rows[0].password_changed_at);
  const rates = await api('GET', '/api/rates');
  assert.equal(rates.status, 401);
  const oldLogin = await api('POST', '/api/login', { username: 'admin', password: 'admin123' }, false);
  assert.equal(oldLogin.status, 401);
  const again = await api('POST', '/api/login', { username: 'admin', password: next }, false);
  assert.equal(again.status, 200);
  token = again.data.token;
  const still = await store.query(`SELECT password FROM users WHERE username = 'admin'`);
  await api('GET', '/api/rates');
  const untouched = await store.query(`SELECT password FROM users WHERE username = 'admin'`);
  assert.equal(untouched.rows[0].password, still.rows[0].password);
  assert.notEqual(token, oldToken);
});

test('parts require a token', async () => {
  const res = await api('GET', '/api/parts', null, false);
  assert.equal(res.status, 401);
});

test('bad credentials return 401 with a message', async () => {
  const bad = await api('POST', '/api/login', { username: 'admin', password: 'wrong-password' }, false);
  assert.equal(bad.status, 401);
  assert.equal(bad.data.error, 'Invalid credentials');
  const missing = await api('POST', '/api/login', { username: 'nobody', password: 'admin123' }, false);
  assert.equal(missing.status, 401);
  assert.equal(missing.data.error, 'Invalid credentials');
  const SignIn = require('../public/signin.js');
  assert.equal(SignIn.signInErrorText(401, bad.data.error, false), 'Incorrect username or password');
  assert.equal(SignIn.signInErrorText(0, '', true), "Can't reach Faber-X. Check your connection and try again.");
  assert.equal(SignIn.signInErrorText(403, 'This account cannot sign in to the time clock.', false), 'This account cannot sign in to the time clock.');
});

test('seeded AP04655 matches the MRPeasy hand calculation', async () => {
  const list = await api('GET', '/api/parts');
  assert.equal(list.status, 200);
  const part = list.data.find(row => row.number === 'AP04655');
  assert.ok(part, 'seeded part missing');
  assert.equal(part.name, 'DM2D_1250H_1200W_350D_Q23865 AWM');
  assert.equal(part.revision, 'B0');
  assert.equal(part.weight_unit, 'kg');
  assert.equal(part.file_location, 'G:\\My Drive\\MANUFACTURING\\DRAWINGS\\CN00043\\AP04655');
  assert.equal(part.procured, false);
  assert.equal(part.not_for_sale, false);
  assert.equal(part.net_cost, 1912.93);
  assert.equal(part.bom_cost, 268.26);
  assert.equal(part.routing_cost, 1644.67);
  assert.equal(part.routing_minutes, 867);
  assert.equal(part.cost_breakdown.material, 268.26);
  assert.equal(part.cost_breakdown.labour, 1041.67);
  assert.equal(part.cost_breakdown.subcontract, 110);
  assert.equal(part.cost_breakdown.setup, 493);
  assert.equal(part.bom.number, 'BOM-AP04655');
  assert.equal(part.routing.number, 'RT-AP04655');
  assert.equal(part.bom.lines.length, 1);
  assert.equal(part.bom.lines[0].quantity, 2.5);
  assert.equal(part.bom.versions[0].user, 'Sales');
  assert.equal(part.files[0].name.includes('Heidelberg'), true);

  const groups = await api('GET', '/api/workstation-groups');
  const folding = groups.data.find(row => row.code === 'WCT00005');
  assert.equal(folding.hourly_rate, 120);
  assert.equal(folding.type, 'in-house');
  const laser = groups.data.find(row => row.code === 'V00052');
  assert.equal(laser.type, 'subcontract');
  assert.equal(laser.laser, true);

  const stock = await api('GET', '/api/stock');
  const sheet = stock.data.find(row => row.sku === 'SHT-ZAN-1.6-1500-3000');
  assert.equal(sheet.cost, 107.304);
  assert.equal(sheet.product_group_code, 'PG00026');

  const preview = await api('POST', '/api/costing/preview', {
    part_id: part.id,
    qty: 2,
    pricing_mode: 'markup',
    markup_pct: 0,
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.setup, 246.5);
  assert.equal(preview.data.unitCost, 1666.43);

  const byNumber = await api('GET', '/api/parts?q=ap04655&limit=5');
  assert.equal(byNumber.status, 200);
  assert.equal(byNumber.data.length, 1);
  assert.equal(byNumber.data[0].number, 'AP04655');
  const byBom = await api('GET', '/api/parts?q=BOM-AP04655');
  assert.equal(byBom.data.length, 1);
  assert.equal(byBom.data[0].number, 'AP04655');
  const byRouting = await api('GET', '/api/parts?q=rt-ap04655');
  assert.equal(byRouting.data[0].number, 'AP04655');
  const bomHit = await api('GET', '/api/boms?q=bom-ap04655');
  assert.equal(bomHit.data[0].number, 'BOM-AP04655');
  const routingHit = await api('GET', '/api/routings?q=RT-AP04655');
  assert.equal(routingHit.data[0].number, 'RT-AP04655');
  const byName = await api('GET', '/api/parts?q=awm');
  assert.ok(byName.data.some(row => row.number === 'AP04655'));
  const none = await api('GET', '/api/parts?q=zzznomatch');
  assert.deepEqual(none.data, []);
  const allParts = await api('GET', '/api/parts');
  assert.ok(allParts.data.length >= 1);

  const sheetHit = await api('GET', '/api/stock?q=zan&limit=5');
  assert.equal(sheetHit.data[0].sku, 'SHT-ZAN-1.6-1500-3000');
  const groupHit = await api('GET', '/api/product-groups?q=sht-za');
  assert.equal(groupHit.data[0].code, 'PG00026');
  const stationHit = await api('GET', '/api/workstation-groups?q=fold');
  assert.equal(stationHit.data[0].code, 'WCT00005');
  const limited = await api('GET', '/api/workstation-groups?limit=2');
  assert.equal(limited.data.length, 2);
});

test('a quote can create a part, then a second quote reuses it', async () => {
  const stock = await api('GET', '/api/stock');
  const groups = await api('GET', '/api/workstation-groups');
  const sheet = stock.data.find(row => row.sku === 'SHT-ZAN-1.6-1500-3000');
  const folding = groups.data.find(row => row.code === 'WCT00005');
  const fasteners = groups.data.find(row => row.code === 'V00009');

  const customer = await api('POST', '/api/customers', { number: 'CN00486', name: 'Heidelberg', company: 'Bayswater', email: 'cj@example.com' });
  assert.equal(customer.status, 200);
  assert.equal(customer.data.number, 'CN00486');
  const customerHit = await api('GET', '/api/customers?q=bays');
  assert.equal(customerHit.data.length, 1);
  assert.equal(customerHit.data[0].id, customer.data.id);

  const quoteWithoutCustomer = await api('POST', '/api/quotes', {
    notes: 'No customer yet',
    lines: [{ quantity: 1, name: 'Loose plate', pricing_mode: 'markup', markup_pct: 25 }],
  });
  assert.equal(quoteWithoutCustomer.status, 400);
  assert.match(String(quoteWithoutCustomer.data.error || ''), /Customer is required/);

  const created = await api('POST', '/api/quotes', {
    customer_id: customer.data.id,
    notes: 'Gate bracket',
    lines: [{
      quantity: 2,
      pricing_mode: 'markup',
      markup_pct: 25,
      part: {
        name: 'Gate bracket',
        uom: 'pcs',
        revision: 'A',
        file_location: 'G:\\drawings\\gate',
        weight_unit: 'kg',
        selling_prices: [{ min_qty: 0, price: null }],
        bom: { lines: [{ stock_id: sheet.id, quantity: 1, fixed_quantity: 0, notes: 'zinc' }] },
        routing: {
          lines: [
            { workstation_group_id: folding.id, description: 'fold', setup_min: 60, cycle_min: 30, fixed_override: false, variable_override: false, capacity: 1 },
            { workstation_group_id: fasteners.id, description: 'nuts', setup_min: 0, cycle_min: 0, fixed_cost: 0, variable_cost: 25, fixed_override: false, variable_override: true, capacity: 1 },
          ],
        },
      },
    }],
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.quote_number, 'GRQ190000');
  const line = created.data.items[0];
  // Per unit at qty 2: material 107.30, labour 60 (30 min at $120), subcontract 25, setup 120/2 = 60.
  assert.equal(line.material, 107.3);
  assert.equal(line.labour, 60);
  assert.equal(line.subcontract, 25);
  assert.equal(line.setup, 60);
  assert.equal(line.unit_cost, 252.3);
  assert.equal(line.unit_price, 315.38);
  assert.equal(line.total, 630.76);
  assert.equal(created.data.total, 630.76);
  assert.equal(line.part.number, 'AP04656');
  assert.equal(line.part.bom.number, 'BOM-AP04656');
  assert.equal(line.part.routing.number, 'RT-AP04656');

  const reopened = await api('GET', '/api/quotes/' + created.data.id);
  assert.equal(reopened.status, 200);
  assert.equal(reopened.data.items[0].part.name, 'Gate bracket');
  assert.equal(reopened.data.items[0].part.bom.lines[0].notes, 'zinc');
  assert.equal(reopened.data.items[0].live.unit_cost, 252.3);
  assert.equal(reopened.data.total, 630.76);
  assert.equal(reopened.data.quote_number, 'GRQ190000');

  const reused = await api('POST', '/api/quotes', {
    customer_id: customer.data.id,
    notes: 'Reuse',
    lines: [{ part_id: line.part.id, quantity: 1, pricing_mode: 'markup', markup_pct: 0 }],
  });
  assert.equal(reused.status, 200, JSON.stringify(reused.data));
  assert.equal(reused.data.quote_number, 'GRQ190001');
  // Qty 1 keeps the full setup on the unit: material 107.30, labour 60, subcontract 25, setup 120.
  assert.equal(reused.data.items[0].material, 107.3);
  assert.equal(reused.data.items[0].labour, 60);
  assert.equal(reused.data.items[0].subcontract, 25);
  assert.equal(reused.data.items[0].setup, 120);
  assert.equal(reused.data.items[0].unit_cost, 312.3);
  assert.equal(reused.data.items[0].part.number, 'AP04656');

  const parts = await api('GET', '/api/parts');
  const copies = parts.data.filter(row => row.number === 'AP04656');
  assert.equal(copies.length, 1);
  assert.equal(copies[0].bom.lines.length, 1);
});

test('changing a workstation rate reprices in-house operations that are not overridden', async () => {
  const groups = await api('GET', '/api/workstation-groups');
  const folding = groups.data.find(row => row.code === 'WCT00005');
  const updated = await api('PUT', '/api/workstation-groups/' + folding.id, { hourly_rate: 60, type: 'in-house', name: folding.name, code: folding.code });
  assert.equal(updated.status, 200);
  const parts = await api('GET', '/api/parts');
  const part = parts.data.find(row => row.number === 'AP04655');
  const fold = part.routing.lines.find(row => row.workstation_group_id === folding.id);
  assert.equal(fold.fixed_override, false);
  // 220 min at $60/h = 220, 85 min = 85. Previous fixed 440 and variable 170 no longer apply.
  const preview = await api('POST', '/api/costing/preview', { part_id: part.id, qty: 1, pricing_mode: 'markup', markup_pct: 0 });
  const foldCost = preview.data.operations.find(row => row.workstation_group_id === folding.id);
  assert.equal(foldCost.fixed, 220);
  assert.equal(foldCost.variable, 85);
  await api('PUT', '/api/workstation-groups/' + folding.id, { hourly_rate: 120, type: 'in-house', name: folding.name, code: folding.code });
  const restored = await api('POST', '/api/costing/preview', { part_id: part.id, qty: 1, pricing_mode: 'markup', markup_pct: 0 });
  assert.equal(restored.data.unitCost, 1912.93);
});

test('part notes are stored and a later save without notes keeps them', async () => {
  const created = await api('POST', '/api/parts', { name: '[PR001817] DRAINAGE METEDGE', notes: '1.6MM SS. Folded trough body.' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.name, '[PR001817] DRAINAGE METEDGE');
  assert.equal(created.data.notes, '1.6MM SS. Folded trough body.');
  const kept = await api('PUT', '/api/parts/' + created.data.id, { name: '[PR001817] DRAINAGE METEDGE' });
  assert.equal(kept.status, 200, JSON.stringify(kept.data));
  assert.equal(kept.data.notes, '1.6MM SS. Folded trough body.');
  const cleared = await api('PUT', '/api/parts/' + created.data.id, { name: '[PR001817] DRAINAGE METEDGE', notes: '' });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.data));
  assert.equal(cleared.data.notes, '');
  const listed = await api('GET', '/api/parts/' + created.data.id);
  assert.equal(listed.data.notes, '');
  const again = await api('PUT', '/api/parts/' + created.data.id, { name: 'PR000509 Metedge Raincatcher Roof', notes: '1.6MM GAL, rev E.' });
  assert.equal(again.data.notes, '1.6MM GAL, rev E.');
  assert.equal(again.data.name, 'PR000509 Metedge Raincatcher Roof');
});

test('inline part edits on a quote are stored on the part', async () => {
  const parts = await api('GET', '/api/parts');
  const part = parts.data.find(row => row.number === 'AP04656');
  const customer = (await api('GET', '/api/customers')).data[0];
  const saved = await api('PUT', '/api/parts/' + part.id, {
    name: 'Gate bracket revised',
    uom: 'pcs',
    revision: 'B',
    file_location: part.file_location,
    weight_unit: 'kg',
    bom: { lines: part.bom.lines.concat([{ stock_id: part.bom.lines[0].stock_id, quantity: 0.5, notes: 'offcut' }]) },
    routing: { lines: part.routing.lines, other_fixed_cost: 10, other_variable_cost: 0 },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.name, 'Gate bracket revised');
  assert.equal(saved.data.revision, 'B');
  assert.equal(saved.data.bom.lines.length, 2);
  assert.ok(saved.data.routing.versions.length >= 2);

  const quote = await api('POST', '/api/quotes', {
    customer_id: customer.id,
    lines: [{ part_id: part.id, quantity: 1, pricing_mode: 'markup', markup_pct: 0 }],
  });
  assert.equal(quote.status, 200, JSON.stringify(quote.data));
  assert.equal(quote.data.items[0].part.revision, 'B');
  assert.equal(quote.data.items[0].part.name, 'Gate bracket revised');
});

test('an order can reuse a saved part and pick up its cost', async () => {
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  const customer = (await api('GET', '/api/customers')).data[0];
  const order = await api('POST', '/api/orders', { customer_id: customer.id, part_id: part.id, quantity: 1 });
  assert.equal(order.status, 200, JSON.stringify(order.data));
  assert.equal(order.data.part_number, 'AP04655');
  assert.equal(order.data.order_number, 'SO03930');
  assert.equal(order.data.total, 1912.93);
  assert.equal(order.data.lines.length, 1);
  assert.equal(order.data.lines[0].part_number, 'AP04655');
  assert.equal(order.data.lines[0].line_total, 1912.93);
});

test('pounds and inches convert once to kilograms and millimetres', async () => {
  const { store } = require('../server');
  await store.query(`INSERT INTO parts (id, number, name, uom, weight, weight_unit)
    VALUES (9001, 'TST9001', 'Imperial sample', 'in', 10, 'lbs')
    ON CONFLICT (id) DO UPDATE SET weight = 10, weight_unit = 'lbs', uom = 'in', name = 'Imperial sample'`);
  await store.query(`INSERT INTO boms (id, number, name, part_id)
    VALUES (9001, 'BOM90001', 'Imperial BOM', 9001)
    ON CONFLICT (id) DO NOTHING`);
  await store.query(`INSERT INTO bom_lines (bom_id, id, line_no, quantity, fixed_quantity, uom)
    VALUES (9001, 1, 0, 2, 1, 'in')
    ON CONFLICT (bom_id, id) DO UPDATE SET quantity = 2, fixed_quantity = 1, uom = 'in'`);
  await store.query(`INSERT INTO stock_items (id, name, sku, on_hand, available, unit)
    VALUES (9001, 'Inch bar', 'INCH-BAR', 4, 4, 'inch')
    ON CONFLICT (id) DO UPDATE SET on_hand = 4, available = 4, unit = 'inch'`);
  await store.applyMetricUnits();
  const part = await store.query('SELECT weight, weight_unit, uom FROM parts WHERE id = 9001');
  assert.equal(part.rows[0].weight_unit, 'kg');
  assert.equal(part.rows[0].uom, 'mm');
  assert.ok(Math.abs(Number(part.rows[0].weight) - 4.5359237) < 1e-9);
  const line = await store.query('SELECT quantity, fixed_quantity, uom FROM bom_lines WHERE bom_id = 9001 AND id = 1');
  assert.equal(line.rows[0].uom, 'mm');
  assert.equal(Number(line.rows[0].quantity), 50.8);
  assert.equal(Number(line.rows[0].fixed_quantity), 25.4);
  const stock = await store.query('SELECT on_hand, unit FROM stock_items WHERE id = 9001');
  assert.equal(stock.rows[0].unit, 'mm');
  assert.equal(Number(stock.rows[0].on_hand), 101.6);
  await store.applyMetricUnits();
  const again = await store.query('SELECT weight, weight_unit, uom FROM parts WHERE id = 9001');
  assert.equal(Number(again.rows[0].weight), Number(part.rows[0].weight));
  assert.equal(again.rows[0].weight_unit, 'kg');
  assert.equal(again.rows[0].uom, 'mm');
  const fallback = await store.query(`SELECT column_default FROM information_schema.columns
    WHERE table_name = 'parts' AND column_name = 'weight_unit'`);
  assert.match(fallback.rows[0].column_default, /kg/);
});

test('quote numbers are GRQ190000 and stay unique under concurrent saves', async () => {
  const { store } = require('../server');
  await store.query(`INSERT INTO quotes (id, quote_number, status, total, notes)
    VALUES (9001, 'Q-00042', 'draft', 0, 'legacy')
    ON CONFLICT (id) DO UPDATE SET quote_number = 'Q-00042'`);
  const customer = (await api('GET', '/api/customers')).data[0];
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  const body = {
    customer_id: customer.id,
    lines: [{ part_id: part.id, quantity: 1, pricing_mode: 'markup', markup_pct: 0 }],
  };
  const [first, second] = await Promise.all([
    api('POST', '/api/quotes', body),
    api('POST', '/api/quotes', body),
  ]);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.notEqual(first.data.quote_number, second.data.quote_number);
  assert.match(first.data.quote_number, /^GRQ\d+$/);
  assert.match(second.data.quote_number, /^GRQ\d+$/);
  assert.equal(first.data.quote_number.includes('-'), false);
  const legacy = await store.query(`SELECT quote_number FROM quotes WHERE id = 9001`);
  assert.equal(legacy.rows[0].quote_number, 'Q-00042');
  const settings = await api('PUT', '/api/settings/quote-numbers', { prefix: 'XX', start: 300000 });
  assert.equal(settings.status, 200, JSON.stringify(settings.data));
  assert.equal(settings.data.prefix, 'XX');
  assert.equal(settings.data.next, 300000);
  const jumped = await api('POST', '/api/quotes', body);
  assert.equal(jumped.data.quote_number, 'XX300000');
  const kept = await api('GET', '/api/quotes');
  assert.ok(kept.data.some(row => row.quote_number === 'GRQ190000'));
  assert.ok(kept.data.some(row => row.quote_number === 'Q-00042'));
});

test('old BOM and routing numbers are rewritten from the part number', async () => {
  const { store } = require('../server');
  await store.query(`UPDATE boms SET number = 'BOM03982' WHERE number = 'BOM-AP04655'`);
  await store.query(`UPDATE routings SET number = 'R03988' WHERE number = 'RT-AP04655'`);
  await store.query(`INSERT INTO parts (id, number, name) VALUES (9101, 'AP91001', 'Extra documents')
    ON CONFLICT (id) DO UPDATE SET number = 'AP91001', name = 'Extra documents'`);
  await store.query(`INSERT INTO boms (id, number, name, part_id) VALUES
    (9101, 'LEGACY-BOM-A', 'first', 9101),
    (9102, 'LEGACY-BOM-B', 'second', 9101)
    ON CONFLICT (id) DO UPDATE SET number = EXCLUDED.number, part_id = 9101`);
  await store.query(`INSERT INTO routings (id, number, name, part_id) VALUES
    (9101, 'LEGACY-RT-A', 'first', 9101),
    (9102, 'LEGACY-RT-B', 'second', 9101)
    ON CONFLICT (id) DO UPDATE SET number = EXCLUDED.number, part_id = 9101`);
  await store.query(`UPDATE parts SET bom_id = 9101, routing_id = 9101 WHERE id = 9101`);
  await store.applyDocumentNumbers();
  const seeded = await store.query(`SELECT b.number AS bom, r.number AS routing
    FROM parts p
    JOIN boms b ON b.id = p.bom_id
    JOIN routings r ON r.id = p.routing_id
    WHERE p.number = 'AP04655'`);
  assert.equal(seeded.rows[0].bom, 'BOM-AP04655');
  assert.equal(seeded.rows[0].routing, 'RT-AP04655');
  const extra = await store.query(`SELECT id, number FROM boms WHERE part_id = 9101 ORDER BY id`);
  assert.deepEqual(extra.rows.map(row => row.number), ['BOM-AP91001', 'BOM-AP91001-2']);
  const extraRouting = await store.query(`SELECT id, number FROM routings WHERE part_id = 9101 ORDER BY id`);
  assert.deepEqual(extraRouting.rows.map(row => row.number), ['RT-AP91001', 'RT-AP91001-2']);
  await store.applyDocumentNumbers();
  const again = await store.query(`SELECT number FROM boms WHERE part_id = 9101 ORDER BY id`);
  assert.deepEqual(again.rows.map(row => row.number), ['BOM-AP91001', 'BOM-AP91001-2']);
});

test('a typed part number is kept, duplicates are rejected, and linked documents follow a rename', async () => {
  const suggested = await api('GET', '/api/parts/next-number');
  assert.equal(suggested.status, 200, JSON.stringify(suggested.data));
  assert.match(suggested.data.number, /^AP\d{5}$/);
  const again = await api('GET', '/api/parts/next-number');
  assert.equal(again.data.number, suggested.data.number);

  const custom = await api('POST', '/api/parts', { name: 'Imported plate', number: 'MRP-100' });
  assert.equal(custom.status, 200, JSON.stringify(custom.data));
  assert.equal(custom.data.number, 'MRP-100');
  assert.equal(custom.data.bom.number, 'BOM-MRP-100');
  assert.equal(custom.data.routing.number, 'RT-MRP-100');

  const clash = await api('POST', '/api/parts', { name: 'Copy', number: ' mrp-100 ' });
  assert.equal(clash.status, 400);
  assert.match(clash.data.error, /already used/);

  const auto = await api('POST', '/api/parts', { name: 'Auto plate', number: suggested.data.number });
  assert.equal(auto.status, 200, JSON.stringify(auto.data));
  assert.equal(auto.data.number, suggested.data.number);

  const customer = (await api('GET', '/api/customers')).data[0];
  const { store } = require('../server');
  await store.query(`INSERT INTO orders (id, order_number, customer_id, status, total, part_id, part_number, part_name, quantity)
    VALUES (9410, 'SO-PART-RENAME', $1, 'confirmed', 10, $2, 'MRP-100', 'Imported plate', 1)
    ON CONFLICT (id) DO UPDATE SET part_id = $2, part_number = 'MRP-100'`, [customer.id, custom.data.id]);
  await store.query(`INSERT INTO order_items (id, order_id, line_no, part_id, part_number, part_name, quantity, unit_price, line_total)
    VALUES (9411, 9410, 0, $1, 'MRP-100', 'Imported plate', 1, 10, 10)
    ON CONFLICT (id) DO UPDATE SET part_id = $1, part_number = 'MRP-100'`, [custom.data.id]);
  const renamed = await api('PUT', '/api/parts/' + custom.data.id, { name: 'Imported plate', number: 'MRP-200' });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
  assert.equal(renamed.data.bom.number, 'BOM-MRP-200');
  const seen = await api('GET', '/api/orders/9410');
  assert.equal(seen.data.lines[0].part_id, custom.data.id);
  assert.equal(seen.data.lines[0].part_number, 'MRP-200');
});

test('changing a part number keeps its BOM and routing in step', async () => {
  const created = await api('POST', '/api/parts', { name: 'Numbered plate', uom: 'pcs' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.bom.number, 'BOM-' + created.data.number);
  assert.equal(created.data.routing.number, 'RT-' + created.data.number);
  const renamed = await api('PUT', '/api/parts/' + created.data.id, { name: 'Numbered plate', number: 'AP-PLATE-1' });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.data));
  assert.equal(renamed.data.number, 'AP-PLATE-1');
  assert.equal(renamed.data.bom.number, 'BOM-AP-PLATE-1');
  assert.equal(renamed.data.routing.number, 'RT-AP-PLATE-1');
  const found = await api('GET', '/api/parts?q=bom-ap-plate-1');
  assert.equal(found.data[0].id, created.data.id);
  const clash = await api('PUT', '/api/parts/' + created.data.id, { name: 'Numbered plate', number: 'AP04655' });
  assert.equal(clash.status, 400);
});

test('customers can be edited, numbered, and linked to a Drive folder', async () => {
  const before = await api('GET', '/api/customers');
  const nums = before.data.map(row => Number(String(row.number || '').replace(/\D/g, ''))).filter(n => n > 0);
  const next = Math.max(485, ...nums) + 1;
  const created = await api('POST', '/api/customers', {
    number: 'CN' + String(next).padStart(5, '0'),
    name: 'Folder Co',
    company: 'Folder Co',
    notes: 'dock',
    drive_url: 'https://drive.google.com/drive/folders/abc',
    drive_path: 'G:\\My Drive\\Customers\\Folder',
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.number, 'CN' + String(next).padStart(5, '0'));
  const updated = await api('PUT', '/api/customers/' + created.data.id, {
    name: 'Folder Co Pty',
    company: 'Folder Co',
    notes: 'updated',
    email: 'folder@example.com',
    drive_url: 'https://drive.google.com/drive/folders/abc',
    drive_path: 'G:\\My Drive\\Customers\\Folder',
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data.name, 'Folder Co Pty');
  assert.equal(updated.data.notes, 'updated');
  assert.equal(updated.data.number, created.data.number);
  assert.equal(updated.data.drive_url, 'https://drive.google.com/drive/folders/abc');
  const bad = await api('PUT', '/api/customers/' + created.data.id, { name: 'Folder Co Pty', drive_url: 'not-a-url' });
  assert.equal(bad.status, 400);
  const found = await api('GET', '/api/customers?q=' + created.data.number);
  assert.equal(found.data[0].id, created.data.id);

  const { store } = require('../server');
  await store.query(`INSERT INTO customers (id, name, created_at, number) VALUES
    (8801, 'Older yard', '2020-01-01', NULL),
    (8802, 'Newer yard', '2021-01-01', NULL)
    ON CONFLICT (id) DO UPDATE SET number = NULL, created_at = EXCLUDED.created_at, name = EXCLUDED.name`);
  await store.applyCustomersSuppliers();
  const filled = await store.query(`SELECT name, number FROM customers WHERE id IN (8801, 8802) ORDER BY created_at, id`);
  assert.match(filled.rows[0].number, /^CN\d{5}$/);
  assert.ok(Number(filled.rows[0].number.slice(2)) < Number(filled.rows[1].number.slice(2)));
  const kept = await store.query(`SELECT number FROM customers WHERE id = $1`, [created.data.id]);
  assert.equal(kept.rows[0].number, created.data.number);
  await store.applyCustomersSuppliers();
  const again = await store.query(`SELECT number FROM customers WHERE id = 8801`);
  assert.equal(again.rows[0].number, filled.rows[0].number);
});

test('suppliers are numbered and a purchase order links to one', async () => {
  const created = await api('POST', '/api/suppliers', { name: 'United Fasteners', company: 'United', phone: '0399990000' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.number, 'V00001');
  const edited = await api('PUT', '/api/suppliers/' + created.data.id, { name: 'United Fasteners', company: 'United', phone: '0399991111', notes: 'nuts' });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.number, 'V00001');
  assert.equal(edited.data.notes, 'nuts');
  const found = await api('GET', '/api/suppliers?q=v00001');
  assert.equal(found.data[0].id, created.data.id);
  const po = await api('POST', '/api/purchase-orders', { supplier_id: created.data.id, total: 12.5 });
  assert.equal(po.status, 200, JSON.stringify(po.data));
  assert.equal(po.data.supplier, 'United Fasteners');
  assert.equal(po.data.supplier_number, 'V00001');
  const missing = await api('POST', '/api/purchase-orders', { total: 1 });
  assert.equal(missing.status, 400);

  const { store } = require('../server');
  await store.query(`INSERT INTO purchase_orders (id, po_number, supplier, total) VALUES
    (8801, 'PO-LEGACY-1', 'United Fasteners', 1),
    (8802, 'PO-LEGACY-2', 'Acme Plate', 2)
    ON CONFLICT (id) DO UPDATE SET supplier = EXCLUDED.supplier, supplier_id = NULL`);
  await store.applyCustomersSuppliers();
  const linked = await store.query(`SELECT po.po_number, s.number, s.name
    FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
    WHERE po.id IN (8801, 8802) ORDER BY po.id`);
  assert.equal(linked.rows[0].number, 'V00001');
  assert.equal(linked.rows[0].name, 'United Fasteners');
  assert.equal(linked.rows[1].number, 'V00002');
  assert.equal(linked.rows[1].name, 'Acme Plate');
  await store.applyCustomersSuppliers();
  const count = await store.query(`SELECT count(*)::int AS n FROM suppliers WHERE lower(name) = 'acme plate'`);
  assert.equal(count.rows[0].n, 1);

  const part = await api('POST', '/api/parts', {
    name: 'Drive bracket',
    drive_url: 'https://drive.google.com/drive/folders/part1',
    file_location: 'G:\\My Drive\\MANUFACTURING\\DRAWINGS\\Drive bracket',
  });
  assert.equal(part.status, 200, JSON.stringify(part.data));
  assert.equal(part.data.drive_url, 'https://drive.google.com/drive/folders/part1');
  assert.equal(part.data.file_location, 'G:\\My Drive\\MANUFACTURING\\DRAWINGS\\Drive bracket');
  const badPart = await api('POST', '/api/parts', { name: 'Bad link', drive_url: 'G:\\not-a-url' });
  assert.equal(badPart.status, 400);
});

test('a part shows the customer from its quote, unless the quotes disagree', async () => {
  const gate = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04656');
  const heidelberg = (await api('GET', '/api/customers')).data.find(row => row.name === 'Heidelberg');
  assert.ok(gate && heidelberg);
  assert.equal(gate.customer_id, heidelberg.id);
  assert.equal(gate.customer_number, heidelberg.number);
  assert.equal(gate.customer_name, heidelberg.name);
  const other = await api('POST', '/api/customers', { number: 'CN00901', name: 'Other Yard' });
  const moved = await api('PUT', '/api/parts/' + gate.id, { name: gate.name, customer_id: other.data.id });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.customer_id, other.data.id);
  const kept = await api('PUT', '/api/parts/' + gate.id, { name: gate.name });
  assert.equal(kept.data.customer_id, other.data.id);

  const { store } = require('../server');
  await store.query(`INSERT INTO parts (id, number, name) VALUES
    (9301, 'AP9301', 'Shared part'),
    (9302, 'AP9302', 'Single part')
    ON CONFLICT (id) DO UPDATE SET customer_id = NULL, name = EXCLUDED.name`);
  await store.query(`INSERT INTO quotes (id, quote_number, customer_id, status, total) VALUES
    (9301, 'Q-CUST-1', $1, 'draft', 0),
    (9302, 'Q-CUST-2', $2, 'draft', 0)
    ON CONFLICT (id) DO UPDATE SET customer_id = EXCLUDED.customer_id`, [heidelberg.id, other.data.id]);
  await store.query(`INSERT INTO quote_items (id, quote_id, line_no, part_id, quantity) VALUES
    (9301, 9301, 0, 9301, 1),
    (9302, 9302, 0, 9301, 1),
    (9303, 9301, 1, 9302, 1)
    ON CONFLICT (id) DO UPDATE SET part_id = EXCLUDED.part_id, quote_id = EXCLUDED.quote_id`);
  await store.applyPartCustomers();
  const rows = await store.query(`SELECT id, customer_id FROM parts WHERE id IN (9301, 9302) ORDER BY id`);
  assert.equal(rows.rows[0].customer_id, null);
  assert.equal(Number(rows.rows[1].customer_id), heidelberg.id);
  await store.applyPartCustomers();
  const again = await store.query(`SELECT customer_id FROM parts WHERE id = 9302`);
  assert.equal(Number(again.rows[0].customer_id), heidelberg.id);
});

test('an existing one-line order is kept and a quote can become an order', async () => {
  const { store } = require('../server');
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  const customer = (await api('GET', '/api/customers')).data[0];
  await store.query(`INSERT INTO orders (id, order_number, customer_id, status, total, due_date, part_id, part_number, part_name, quantity)
    VALUES (9401, 'CO-LEGACY', $1, 'confirmed', 100, '2026-12-20', $2, 'AP04655', $3, 2)
    ON CONFLICT (id) DO UPDATE SET total = 100, quantity = 2, part_id = $2`, [customer.id, part.id, part.name]);
  await store.query('DELETE FROM order_items WHERE order_id = 9401');
  await store.applyOrderItems();
  const copied = await store.query('SELECT quantity, unit_price, line_total, part_number FROM order_items WHERE order_id = 9401');
  assert.equal(copied.rows.length, 1);
  assert.equal(Number(copied.rows[0].quantity), 2);
  assert.equal(Number(copied.rows[0].unit_price), 50);
  assert.equal(Number(copied.rows[0].line_total), 100);
  assert.equal(copied.rows[0].part_number, 'AP04655');
  await store.applyOrderItems();
  const again = await store.query('SELECT count(*)::int AS n FROM order_items WHERE order_id = 9401');
  assert.equal(again.rows[0].n, 1);

  await store.query(`INSERT INTO orders (id, order_number, status, total, created_at) VALUES
    (9402, 'CO-111111', 'confirmed', 1, '2026-01-01'),
    (9403, 'CO-222222', 'confirmed', 1, '2026-02-01')
    ON CONFLICT (id) DO UPDATE SET order_number = EXCLUDED.order_number, created_at = EXCLUDED.created_at`);
  await store.applyOrderNumbers();
  const renamed = await store.query(`SELECT id, order_number FROM orders WHERE id IN (9402, 9403) ORDER BY created_at, id`);
  assert.equal(renamed.rows[0].order_number, 'SO03931');
  assert.equal(renamed.rows[1].order_number, 'SO03932');
  const kept = await store.query(`SELECT order_number FROM orders WHERE order_number = 'SO03930'`);
  assert.equal(kept.rows.length, 1);
  await store.applyOrderNumbers();
  const stable = await store.query(`SELECT order_number FROM orders WHERE id = 9402`);
  assert.equal(stable.rows[0].order_number, 'SO03931');

  const quote = await api('POST', '/api/quotes', {
    customer_id: customer.id,
    notes: 'Ship together',
    lines: [{ part_id: part.id, quantity: 2, pricing_mode: 'markup', markup_pct: 0 }],
  });
  assert.equal(quote.status, 200, JSON.stringify(quote.data));
  const sell = quote.data.items[0].unit_price;
  const converted = await api('POST', '/api/quotes/' + quote.data.id + '/convert', {
    due_date: '2026-12-31',
    customer_po: 'PO-44',
    notes: 'Call before delivery',
    lines: [{ quote_item_id: quote.data.items[0].id, part_id: part.id, quantity: 3, unit_price: sell, include: true }],
  });
  assert.equal(converted.status, 200, JSON.stringify(converted.data));
  assert.match(converted.data.order_number, /^SO\d{5}$/);
  assert.ok(Number(converted.data.order_number.slice(2)) >= 3930);
  assert.equal(converted.data.quote_id, quote.data.id);
  assert.equal(converted.data.customer_po, 'PO-44');
  assert.equal(converted.data.lines.length, 1);
  assert.equal(converted.data.lines[0].quantity, 3);
  assert.equal(converted.data.lines[0].unit_price, sell);
  assert.equal(converted.data.lines[0].line_total, Math.round(sell * 3 * 100) / 100);
  assert.equal(converted.data.lines[0].quote_item_id, quote.data.items[0].id);
  assert.equal(converted.data.total, converted.data.lines[0].line_total);
  const accepted = await api('GET', '/api/quotes/' + quote.data.id);
  assert.equal(accepted.data.status, 'accepted');
  assert.equal(accepted.data.order_id, converted.data.id);
  assert.equal(accepted.data.order_number, converted.data.order_number);
  const blocked = await api('POST', '/api/quotes/' + quote.data.id + '/convert', {
    lines: [{ part_id: part.id, quantity: 1, unit_price: sell }],
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.order_number, converted.data.order_number);
  const second = await api('POST', '/api/quotes/' + quote.data.id + '/convert', {
    another: true,
    lines: [{ part_id: part.id, quantity: 1, unit_price: sell }],
  });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.notEqual(second.data.id, converted.data.id);

  const multi = await api('POST', '/api/orders', {
    customer_id: customer.id,
    lines: [
      { part_id: part.id, quantity: 1, unit_price: 10 },
      { part_id: part.id, quantity: 2, unit_price: 5 },
    ],
  });
  assert.equal(multi.status, 200, JSON.stringify(multi.data));
  assert.equal(multi.data.lines.length, 2);
  assert.equal(multi.data.total, 20);
});

test('a procured material keeps supplier prices and a purchase order uses the cheapest', async () => {
  const alpha = await api('POST', '/api/suppliers', { name: 'Alpha Plate' });
  const beta = await api('POST', '/api/suppliers', { name: 'Beta Plate' });
  assert.equal(alpha.status, 200);
  assert.equal(beta.status, 200);
  const created = await api('POST', '/api/stock', { name: 'Test zinc sheet', sku: 'SHT-TEST-1', unit: 'sht', cost: 50, on_hand: 3 });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.procured, false);
  assert.equal(created.data.effective_cost, 50);
  const saved = await api('PUT', '/api/stock/' + created.data.id, {
    procured: true,
    suppliers: [
      { supplier_id: alpha.data.id, price: 40, lead_time_days: 12, supplier_part_no: 'A-1', moq: 2 },
      { supplier_id: beta.data.id, price: 40, lead_time_days: 4, supplier_part_no: 'B-9', moq: 1 },
    ],
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.procured, true);
  assert.equal(saved.data.suppliers.length, 2);
  assert.equal(saved.data.effective_cost, 40);
  assert.equal(saved.data.cost_source, 'supplier');
  assert.equal(saved.data.cheapest_supplier_id, beta.data.id);
  const again = await api('GET', '/api/stock/' + created.data.id);
  assert.equal(again.data.suppliers.find(row => row.supplier_id === beta.data.id).lead_time_days, 4);
  assert.equal(again.data.suppliers.find(row => row.supplier_id === alpha.data.id).supplier_part_no, 'A-1');
  const duplicate = await api('PUT', '/api/stock/' + created.data.id, {
    suppliers: [
      { supplier_id: alpha.data.id, price: 10 },
      { supplier_id: alpha.data.id, price: 11 },
    ],
  });
  assert.equal(duplicate.status, 400);
  const kept = await api('GET', '/api/stock/' + created.data.id);
  assert.equal(kept.data.suppliers.length, 2);

  const lowered = await api('PUT', '/api/stock/' + created.data.id, {
    procured: true,
    suppliers: [
      { supplier_id: alpha.data.id, price: 30, lead_time_days: 6, supplier_part_no: 'A-1', moq: 2 },
      { supplier_id: beta.data.id, price: 22, lead_time_days: 9, supplier_part_no: 'B-9', moq: 1 },
    ],
  });
  assert.equal(lowered.status, 200);
  const part = await api('POST', '/api/parts', {
    name: 'Priced plate part',
    bom: { lines: [{ stock_id: created.data.id, quantity: 2, fixed_quantity: 0 }] },
  });
  assert.equal(part.status, 200, JSON.stringify(part.data));
  assert.equal(part.data.cost_breakdown.material, 44);

  const auto = await api('POST', '/api/purchase-orders', {
    lines: [{ stock_id: created.data.id, quantity: 3 }],
  });
  assert.equal(auto.status, 200, JSON.stringify(auto.data));
  assert.equal(auto.data.supplier_id, beta.data.id);
  assert.equal(auto.data.lines[0].unit_price, 22);
  assert.equal(auto.data.lines[0].line_total, 66);
  assert.equal(auto.data.total, 66);
  assert.equal(auto.data.lines[0].supplier_part_no, 'B-9');
  assert.equal(auto.data.cheaper.length, 0);

  const dearer = await api('POST', '/api/purchase-orders', {
    supplier_id: alpha.data.id,
    lines: [{ stock_id: created.data.id, quantity: 2 }],
  });
  assert.equal(dearer.status, 200, JSON.stringify(dearer.data));
  assert.equal(dearer.data.lines[0].unit_price, 30);
  assert.equal(dearer.data.total, 60);
  assert.equal(dearer.data.cheaper[0].supplier_id, beta.data.id);
  assert.equal(dearer.data.cheaper[0].price, 22);

  const other = await api('POST', '/api/stock', { name: 'Other plate', sku: 'SHT-TEST-2', unit: 'sht', cost: 15 });
  await api('PUT', '/api/stock/' + other.data.id, {
    procured: true,
    suppliers: [{ supplier_id: alpha.data.id, price: 9, lead_time_days: 2 }],
  });
  const split = await api('POST', '/api/purchase-orders', {
    lines: [
      { stock_id: created.data.id, quantity: 1 },
      { stock_id: other.data.id, quantity: 1 },
    ],
  });
  assert.equal(split.status, 200, JSON.stringify(split.data));
  assert.equal(split.data.supplier_id, beta.data.id);
  assert.equal(split.data.groups.length, 2);
  assert.equal(split.data.lines[1].unit_price, 9);

  const hidden = await api('PUT', '/api/stock/' + created.data.id, { procured: false });
  assert.equal(hidden.status, 200);
  assert.equal(hidden.data.procured, false);
  assert.equal(hidden.data.suppliers.length, 2);

  const { store } = require('../server');
  const before = await store.query('SELECT count(*)::int AS n FROM stock_items');
  await store.migrate();
  await store.migrate();
  const after = await store.query('SELECT count(*)::int AS n FROM stock_items');
  assert.equal(after.rows[0].n, before.rows[0].n);
  const prices = await store.query('SELECT count(*)::int AS n FROM material_suppliers WHERE stock_id = $1', [created.data.id]);
  assert.equal(prices.rows[0].n, 2);

  const orders = await api('GET', '/api/manufacturing-orders');
  assert.equal(orders.status, 200);
  const made = await api('POST', '/api/manufacturing-orders', { part_id: part.data.id, quantity: 2 });
  assert.equal(made.status, 200);
  const listed = await api('GET', '/api/manufacturing-orders');
  const mo = listed.data.find(row => row.id === made.data.id);
  assert.equal(mo.materials[0].stock_id, created.data.id);
  assert.equal(mo.materials[0].sku, 'SHT-TEST-1');
});

test('saved list views are stored per user and can be the default', async () => {
  const created = await api('POST', '/api/saved-views', {
    module: 'orders',
    name: 'Open ones',
    is_default: true,
    settings: { filters: { status: 'confirmed' }, sortKey: 'created', sortDir: 'desc', hidden: ['lines'] },
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.is_default, true);
  assert.equal(created.data.settings.filters.status, 'confirmed');
  const second = await api('POST', '/api/saved-views', {
    module: 'orders',
    name: 'Drafts',
    is_default: true,
    settings: { filters: { status: 'draft' }, sortKey: 'number', sortDir: 'asc', hidden: [] },
  });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  const listed = await api('GET', '/api/saved-views?module=orders');
  assert.equal(listed.status, 200);
  assert.equal(listed.data.length, 2);
  assert.equal(listed.data.find(row => row.name === 'Open ones').is_default, false);
  assert.equal(listed.data.find(row => row.name === 'Drafts').is_default, true);
  const renamed = await api('PUT', '/api/saved-views/' + second.data.id, { name: 'Draft orders' });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.name, 'Draft orders');
  const clash = await api('POST', '/api/saved-views', { module: 'orders', name: 'Draft orders', settings: {} });
  assert.equal(clash.status, 400);
  const removed = await api('DELETE', '/api/saved-views/' + created.data.id);
  assert.equal(removed.status, 200);
  const left = await api('GET', '/api/saved-views?module=orders');
  assert.equal(left.data.length, 1);
  const { store } = require('../server');
  await store.migrate();
  await store.migrate();
  const still = await api('GET', '/api/saved-views?module=orders');
  assert.equal(still.data[0].name, 'Draft orders');
  assert.equal(still.data[0].settings.sortDir, 'asc');
});

test('works orders, delivery dockets and invoices use WO, DEL and INV numbers', async () => {
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  const customer = (await api('GET', '/api/customers')).data[0];
  const order = await api('POST', '/api/orders', {
    customer_id: customer.id,
    due_date: '2026-12-31',
    customer_po: 'PO-90',
    lines: [{ part_id: part.id, quantity: 2, unit_price: 100 }],
  });
  assert.equal(order.status, 200, JSON.stringify(order.data));
  assert.equal(order.data.status, 'confirmed');
  const over = await api('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 3, due_date: '2026-12-31' }],
  });
  assert.equal(over.status, 400);
  assert.match(over.data.error, /remaining quantity/);
  const released = await api('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 2, due_date: '2026-12-31' }],
  });
  assert.equal(released.status, 200, JSON.stringify(released.data));
  assert.equal(released.data[0].number, 'WO00001');
  assert.equal(released.data[0].part_number, 'AP04655');
  assert.ok(released.data[0].part_name);
  assert.notEqual(released.data[0].part_number, released.data[0].part_name);
  assert.equal(Number(released.data[0].materials[0].quantity), 5);
  assert.equal(Number(released.data[0].operations[0].setup_min), Number(part.routing.lines[0].setup_min));
  assert.equal(Number(released.data[0].operations[0].cycle_min), Number(part.routing.lines[0].cycle_min));
  const again = await api('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 1 }],
  });
  assert.equal(again.status, 400);
  assert.match(again.data.error, /remaining quantity/);
  const forced = await api('POST', '/api/orders/' + order.data.id + '/works-orders', {
    confirm: true,
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 1 }],
  });
  assert.equal(forced.status, 400);
  assert.match(forced.data.error, /remaining quantity/);
  const ticked = await api('POST', '/api/works-orders/' + released.data[0].id + '/operations/' + released.data[0].operations[0].id, { done: true });
  assert.equal(ticked.status, 200, JSON.stringify(ticked.data));
  assert.equal(ticked.data.status, 'in_progress');
  const producing = await api('GET', '/api/orders/' + order.data.id);
  assert.equal(producing.data.status, 'in_production');
  const finished = await api('POST', '/api/works-orders/' + released.data[0].id + '/finish', { quantity: 2, finished_at: '2026-12-01' });
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  assert.equal(finished.data.status, 'finished');
  assert.equal(finished.data.finished_at, '2026-12-01');
  const ready = await api('GET', '/api/orders/' + order.data.id);
  assert.equal(ready.data.status, 'ready');
  assert.equal(ready.data.lines[0].works_orders[0].number, 'WO00001');
  const tooMany = await api('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 3 }],
  });
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.data.error, /Finished quantity not yet delivered/);
  const partial = await api('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 1 }],
    docket_date: '2026-12-02',
  });
  assert.equal(partial.status, 200, JSON.stringify(partial.data));
  assert.equal(partial.data.number, 'DEL03500');
  assert.equal(partial.data.customer_po, 'PO-90');
  assert.equal(partial.data.customer_number, customer.number);
  assert.notEqual(partial.data.customer_number, partial.data.customer_name);
  const partly = await api('GET', '/api/orders/' + order.data.id);
  assert.equal(partly.data.status, 'part_delivered');
  const rest = await api('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 1 }],
  });
  assert.equal(rest.status, 200, JSON.stringify(rest.data));
  assert.equal(rest.data.number, 'DEL03501');
  const delivered = await api('GET', '/api/orders/' + order.data.id);
  assert.equal(delivered.data.status, 'delivered');
  const company = await api('PUT', '/api/company', { name: 'Aston Precision', abn: '12 345 678 901' });
  assert.equal(company.status, 200);
  assert.equal(company.data.abn, '12 345 678 901');
  const invoice = await api('POST', '/api/delivery-dockets/' + partial.data.id + '/invoice', { invoice_date: '2026-12-01' });
  assert.equal(invoice.status, 200, JSON.stringify(invoice.data));
  assert.equal(invoice.data.invoice_number, 'INV03600');
  assert.equal(invoice.data.lines[0].quantity, 1);
  assert.equal(invoice.data.subtotal, 100);
  assert.equal(invoice.data.gst, 10);
  assert.equal(invoice.data.total, 110);
  assert.equal(invoice.data.due_date, '2026-12-31');
  assert.equal(invoice.data.company.abn, '12 345 678 901');
  const duplicate = await api('POST', '/api/delivery-dockets/' + partial.data.id + '/invoice', {});
  assert.equal(duplicate.status, 400);
  const second = await api('POST', '/api/orders/' + order.data.id + '/invoices', { invoice_date: '2026-12-03' });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(second.data.invoice_number, 'INV03601');
  assert.equal(second.data.lines[0].quantity, 1);
  const done = await api('GET', '/api/orders/' + order.data.id);
  assert.equal(done.data.status, 'invoiced');
  assert.equal(done.data.works_orders[0].number, 'WO00001');
  assert.equal(done.data.delivery_dockets[0].number, 'DEL03500');
  assert.equal(done.data.invoices[0].invoice_number, 'INV03600');
  assert.equal(done.data.invoice_status, 'Fully invoiced');
  assert.equal(done.data.production_status, 'Delivered');
  assert.equal(Number(done.data.yet_to_invoice), 0);
  assert.equal(done.data.invoices[0].invoice_date, '2026-12-01');
  assert.equal(Number(done.data.invoices[0].total), 110);
  assert.equal(done.data.invoices.length, 2);
  const listed = await api('GET', '/api/orders');
  const listedOrder = listed.data.find(row => row.id === order.data.id);
  assert.equal(listedOrder.invoice_status, 'Fully invoiced');
  assert.equal(listedOrder.production_status, 'Delivered');
  assert.equal(Number(listedOrder.yet_to_invoice), 0);
  const lineRows = await api('GET', '/api/orders/lines');
  const lineRow = lineRows.data.find(row => row.id === order.data.id);
  assert.equal(lineRow.invoice_status, 'Fully invoiced');
  assert.equal(lineRow.production_status, 'Delivered');
  assert.equal(Number(lineRow.yet_to_invoice), 0);
  const none = await api('POST', '/api/orders/' + order.data.id + '/invoices', {});
  assert.equal(none.status, 400);
  const list = await api('GET', '/api/works-orders');
  const row = list.data.find(item => item.number === 'WO00001');
  assert.equal(row.order_number, order.data.order_number);
  assert.equal(row.customer_number, customer.number);
  assert.equal(row.part_number, 'AP04655');
  const next = await api('POST', '/api/invoices', { customer_id: customer.id, total: 1 });
  assert.equal(next.status, 200, JSON.stringify(next.data));
  assert.equal(next.data.invoice_number, 'INV03602');
});

test('a sales order stores customer PO links and shows them on the docket and invoice', async () => {
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  const customer = (await api('GET', '/api/customers')).data[0];
  const rejected = await api('POST', '/api/orders', {
    customer_id: customer.id,
    lines: [{ part_id: part.id, quantity: 1, unit_price: 10 }],
    po_files: [{ name: 'Wrong host', drive_url: 'https://example.com/po.pdf' }],
  });
  assert.equal(rejected.status, 400);
  const insecure = await api('POST', '/api/orders', {
    customer_id: customer.id,
    lines: [{ part_id: part.id, quantity: 1, unit_price: 10 }],
    po_files: [{ drive_url: 'http://drive.google.com/file/d/abc' }],
  });
  assert.equal(insecure.status, 400);
  const created = await api('POST', '/api/orders', {
    customer_id: customer.id,
    customer_po: 'PO-77',
    lines: [{ part_id: part.id, quantity: 1, unit_price: 20 }],
    po_files: [{
      name: 'Signed PO',
      drive_url: 'https://drive.google.com/file/d/abc123',
      drive_path: 'G:\\My Drive\\Customers\\PO-77.pdf',
    }],
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.po_attached, true);
  assert.equal(created.data.po_files.length, 1);
  assert.equal(created.data.po_files[0].name, 'Signed PO');
  assert.equal(created.data.po_files[0].drive_url, 'https://drive.google.com/file/d/abc123');
  assert.equal(created.data.po_files[0].drive_path, 'G:\\My Drive\\Customers\\PO-77.pdf');
  const listed = await api('GET', '/api/orders');
  const row = listed.data.find(item => item.id === created.data.id);
  assert.equal(row.po_attached, true);
  assert.equal(row.po_files[0].drive_url, 'https://drive.google.com/file/d/abc123');
  const extra = await api('POST', '/api/orders/' + created.data.id + '/po-files', {
    name: 'Email copy',
    drive_url: 'https://docs.google.com/document/d/xyz',
  });
  assert.equal(extra.status, 200, JSON.stringify(extra.data));
  assert.equal(extra.data.po_files.length, 2);
  const fileId = extra.data.po_files.find(file => file.drive_url.includes('docs.google.com')).id;
  const renamed = await api('PUT', '/api/orders/' + created.data.id + '/po-files/' + fileId, {
    name: 'PO email',
    drive_url: 'https://docs.google.com/document/d/xyz',
    drive_path: 'G:\\My Drive\\Customers\\PO-email',
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.po_files.find(file => file.id === fileId).name, 'PO email');
  const removed = await api('DELETE', '/api/orders/' + created.data.id + '/po-files/' + fileId);
  assert.equal(removed.status, 200);
  assert.equal(removed.data.po_files.length, 1);
  const quote = await api('POST', '/api/quotes', {
    customer_id: customer.id,
    lines: [{ part_id: part.id, quantity: 1, pricing_mode: 'manual', unit_price: 15 }],
  });
  assert.equal(quote.status, 200, JSON.stringify(quote.data));
  const converted = await api('POST', '/api/quotes/' + quote.data.id + '/convert', {
    lines: [{ quote_item_id: quote.data.items[0].id, part_id: part.id, quantity: 1, unit_price: 15, include: true }],
    po_files: [{ name: 'Quote PO', drive_url: 'https://drive.google.com/file/d/from-quote' }],
  });
  assert.equal(converted.status, 200, JSON.stringify(converted.data));
  assert.equal(converted.data.po_files[0].name, 'Quote PO');
  const released = await api('POST', '/api/orders/' + created.data.id + '/works-orders', {
    lines: [{ order_item_id: created.data.lines[0].id, quantity: 1 }],
  });
  assert.equal(released.status, 200, JSON.stringify(released.data));
  const finished = await api('POST', '/api/works-orders/' + released.data[0].id + '/finish', { quantity: 1, finished_at: '2026-12-17' });
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  const docket = await api('POST', '/api/orders/' + created.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: created.data.lines[0].id, quantity: 1 }],
  });
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
  assert.equal(docket.data.po_files[0].drive_url, 'https://drive.google.com/file/d/abc123');
  const invoice = await api('POST', '/api/delivery-dockets/' + docket.data.id + '/invoice', { invoice_date: '2026-12-17' });
  assert.equal(invoice.status, 200, JSON.stringify(invoice.data));
  assert.equal(invoice.data.po_files[0].name, 'Signed PO');
  assert.equal(invoice.data.po_files[0].drive_path, 'G:\\My Drive\\Customers\\PO-77.pdf');
});

test('an invoice can be raised before delivery and a later docket does not invoice that quantity again', async () => {
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  const customer = (await api('GET', '/api/customers')).data[0];
  const order = await api('POST', '/api/orders', {
    customer_id: customer.id,
    lines: [{ part_id: part.id, quantity: 2, unit_price: 50 }],
  });
  assert.equal(order.status, 200, JSON.stringify(order.data));
  const lineId = order.data.lines[0].id;
  const over = await api('POST', '/api/orders/' + order.data.id + '/invoices', {
    invoice_date: '2026-12-17',
    lines: [{ order_item_id: lineId, quantity: 3 }],
  });
  assert.equal(over.status, 400);
  assert.match(over.data.error, /cannot be more than the ordered quantity/);
  const invoice = await api('POST', '/api/orders/' + order.data.id + '/invoices', {
    invoice_date: '2026-12-17',
    lines: [{ order_item_id: lineId, quantity: 2 }],
  });
  assert.equal(invoice.status, 200, JSON.stringify(invoice.data));
  assert.equal(invoice.data.lines[0].quantity, 2);
  assert.equal(invoice.data.gst, 10);
  assert.equal(invoice.data.docket_numbers.length, 0);
  const invoiced = await api('GET', '/api/orders/' + order.data.id);
  assert.equal(invoiced.data.status, 'invoiced');
  const again = await api('POST', '/api/orders/' + order.data.id + '/invoices', {
    lines: [{ order_item_id: lineId, quantity: 1 }],
  });
  assert.equal(again.status, 400);
  const released = await api('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: lineId, quantity: 2 }],
  });
  assert.equal(released.status, 200, JSON.stringify(released.data));
  const finished = await api('POST', '/api/works-orders/' + released.data[0].id + '/finish', { quantity: 2, finished_at: '2026-12-17' });
  assert.equal(finished.status, 200);
  const docket = await api('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: lineId, quantity: 2 }],
  });
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
  const still = await api('GET', '/api/orders/' + order.data.id);
  assert.equal(still.data.status, 'invoiced');
  const fromDocket = await api('POST', '/api/delivery-dockets/' + docket.data.id + '/invoice', {});
  assert.equal(fromDocket.status, 400);
  assert.match(fromDocket.data.error, /Nothing left to invoice/);
});

test('company print details are seeded and an invoice copies the order reference', async () => {
  const company = await api('GET', '/api/company');
  assert.equal(company.status, 200);
  assert.match(company.data.address, /Melverton Drive, Hallam 3803/);
  assert.match(company.data.payment_details, /BSB 802919 Account 5868479/);
  assert.match(company.data.trading_terms, /trading-terms/);
  const kept = await api('PUT', '/api/company', { phone: '03 7050 9010' });
  assert.equal(kept.status, 200);
  assert.match(kept.data.payment_note, /invoice number/);
  assert.match(kept.data.address, /Melverton/);
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  const customer = (await api('GET', '/api/customers')).data[0];
  const order = await api('POST', '/api/orders', {
    customer_id: customer.id,
    customer_po: 'PO "001"',
    due_date: '2026-12-18',
    lines: [{ part_id: part.id, quantity: 1, unit_price: 10 }],
  });
  assert.equal(order.status, 200, JSON.stringify(order.data));
  const invoice = await api('POST', '/api/orders/' + order.data.id + '/invoices', {
    invoice_date: '2026-12-17',
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 1 }],
  });
  assert.equal(invoice.status, 200, JSON.stringify(invoice.data));
  assert.equal(invoice.data.reference, 'PO "001"');
  assert.equal(invoice.data.delivery_terms, 'CUSTOMER PICKUP');
  assert.equal(invoice.data.lines[0].delivery_date, '');
  assert.equal(invoice.data.phone, customer.phone || '');
  assert.equal(invoice.data.discount_pct, 0);
  const discounted = await api('PUT', '/api/invoices/' + invoice.data.id, { discount_pct: 10 });
  assert.equal(discounted.status, 200, JSON.stringify(discounted.data));
  assert.equal(discounted.data.discount_amount, 1);
  assert.equal(discounted.data.gst, 0.9);
  assert.equal(discounted.data.total, 9.9);
});

test('an unpaid invoice can be edited until it is paid, and a docket sets the line delivery date', async () => {
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  const customer = (await api('GET', '/api/customers')).data[0];
  const order = await api('POST', '/api/orders', {
    customer_id: customer.id,
    customer_po: 'PO-EDIT',
    due_date: '2026-12-18',
    lines: [{ part_id: part.id, quantity: 2, unit_price: 10 }],
  });
  assert.equal(order.status, 200, JSON.stringify(order.data));
  const created = await api('POST', '/api/orders/' + order.data.id + '/invoices', {
    invoice_date: '2026-12-17',
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 2 }],
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.lines[0].delivery_date, '');
  const number = created.data.invoice_number;
  const line = created.data.lines[0];
  const edited = await api('PUT', '/api/invoices/' + created.data.id, {
    invoice_number: 'INV00001',
    invoice_date: '2026-12-19',
    due_date: '2027-01-19',
    discount_pct: 10,
    notes: 'Call before delivery',
    reference: 'REF-9',
    customer_po: 'PO-EDIT',
    billing_address: '1 Bill St',
    shipping_address: '2 Ship St',
    delivery_terms: 'FIS - Free into store',
    lines: [{ id: line.id, part_number: line.part_number, part_name: 'Edited plate', quantity: 2, unit_price: 20, unit: 'pcs' }],
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.invoice_number, number);
  assert.equal(edited.data.invoice_date, '2026-12-19');
  assert.equal(edited.data.due_date, '2027-01-19');
  assert.equal(edited.data.notes, 'Call before delivery');
  assert.equal(edited.data.reference, 'REF-9');
  assert.equal(edited.data.billing_address, '1 Bill St');
  assert.equal(edited.data.lines[0].part_name, 'Edited plate');
  assert.equal(edited.data.lines[0].delivery_date, '');
  assert.equal(edited.data.subtotal, 40);
  assert.equal(edited.data.discount_amount, 4);
  assert.equal(edited.data.gst, 3.6);
  assert.equal(edited.data.total, 39.6);
  const added = await api('PUT', '/api/invoices/' + created.data.id, {
    lines: [
      { id: line.id, part_number: line.part_number, part_name: 'Edited plate', quantity: 2, unit_price: 20 },
      { part_number: 'EXTRA', part_name: 'Extra item', quantity: 1, unit_price: 5 },
    ],
  });
  assert.equal(added.status, 200, JSON.stringify(added.data));
  assert.equal(added.data.lines.length, 2);
  assert.equal(added.data.invoice_number, number);
  const removed = await api('PUT', '/api/invoices/' + created.data.id, {
    lines: [{ id: line.id, part_number: line.part_number, part_name: 'Edited plate', quantity: 2, unit_price: 20 }],
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.lines.length, 1);
  const paid = await api('PUT', '/api/invoices/' + created.data.id, { status: 'paid', paid_at: '2026-12-20' });
  assert.equal(paid.status, 200, JSON.stringify(paid.data));
  assert.equal(paid.data.status, 'paid');
  const blocked = await api('PUT', '/api/invoices/' + created.data.id, { notes: 'Should not stick' });
  assert.equal(blocked.status, 400);
  assert.match(blocked.data.error, /paid and cannot be edited/);
  const unchanged = await api('GET', '/api/invoices/' + created.data.id);
  assert.equal(unchanged.data.notes, 'Call before delivery');
  const opened = await api('PUT', '/api/invoices/' + created.data.id, { status: 'sent', paid_at: '' });
  assert.equal(opened.status, 200, JSON.stringify(opened.data));
  assert.equal(opened.data.status, 'sent');
  assert.equal(opened.data.paid_at, '');
  const released = await api('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 2 }],
  });
  assert.equal(released.status, 200, JSON.stringify(released.data));
  const finished = await api('POST', '/api/works-orders/' + released.data[0].id + '/finish', { quantity: 2 });
  assert.equal(finished.status, 200);
  const docket = await api('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    docket_date: '2026-12-21',
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 2 }],
  });
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
  const stamped = await api('GET', '/api/invoices/' + created.data.id);
  assert.equal(stamped.data.lines[0].delivery_date, '2026-12-21');
  const moved = await api('PUT', '/api/delivery-dockets/' + docket.data.id, { docket_date: '2026-12-22' });
  assert.equal(moved.status, 200);
  const shifted = await api('GET', '/api/invoices/' + created.data.id);
  assert.equal(shifted.data.lines[0].delivery_date, '2026-12-22');
});

test('line lists split part number from description and a saved view keeps the mode', async () => {
  const customer = (await api('GET', '/api/customers')).data[0];
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  const quote = await api('POST', '/api/quotes', {
    customer_id: customer.id,
    reference: 'PO-LINE',
    valid_until: '2026-12-31',
    lines: [
      { part_id: part.id, quantity: 2, pricing_mode: 'manual', unit_price: 10 },
      { part_id: part.id, quantity: 1, pricing_mode: 'manual', unit_price: 4 },
    ],
  });
  assert.equal(quote.status, 200, JSON.stringify(quote.data));
  const quoteLines = await api('GET', '/api/quotes/lines');
  const quoteRows = quoteLines.data.filter(row => row.id === quote.data.id);
  assert.equal(quoteLines.status, 200);
  assert.equal(quoteRows.length, 2);
  assert.deepEqual(quoteRows.map(row => row.line_no), [1, 2]);
  assert.equal(quoteRows[0].part_number, 'AP04655');
  assert.notEqual(quoteRows[0].part_number, quoteRows[0].description);
  assert.equal(quoteRows[0].customer_po, 'PO-LINE');
  assert.equal(quoteRows[0].line_total, 20);
  const order = await api('POST', '/api/orders', {
    customer_id: customer.id,
    customer_po: 'PO-LINE',
    due_date: '2026-12-20',
    lines: [
      { part_id: part.id, quantity: 3, unit_price: 10 },
      { part_id: part.id, quantity: 1, unit_price: 5 },
    ],
  });
  assert.equal(order.status, 200, JSON.stringify(order.data));
  const orderLines = await api('GET', '/api/orders/lines');
  const orderRows = orderLines.data.filter(row => row.id === order.data.id);
  assert.equal(orderRows.length, 2);
  assert.equal(orderRows[0].part_number, 'AP04655');
  assert.notEqual(orderRows[0].part_number, orderRows[0].description);
  assert.equal(orderRows[0].released, 0);
  assert.deepEqual(orderRows[0].works_orders, []);
  assert.equal(orderRows[1].line_total, 5);
  assert.equal(orderRows[0].customer_po, 'PO-LINE');
  const stock = await api('GET', '/api/stock');
  const materials = stock.data.filter(row => row.suppliers && row.suppliers.length).slice(0, 2);
  assert.ok(materials.length >= 1);
  const po = await api('POST', '/api/purchase-orders', {
    supplier_id: materials[0].suppliers[0].supplier_id,
    lines: materials.map(row => ({ stock_id: row.id, quantity: 2 })),
  });
  assert.equal(po.status, 200, JSON.stringify(po.data));
  const poLines = await api('GET', '/api/purchase-orders/lines');
  const poRows = poLines.data.filter(row => row.id === po.data.id);
  assert.equal(poRows.length, materials.length);
  assert.equal(poRows[0].part_number, materials[0].sku || '');
  assert.equal(poRows[0].description, materials[0].name || '');
  assert.equal(typeof poRows[0].part_number, 'string');
  assert.equal(typeof poRows[0].description, 'string');
  const remembered = await api('PUT', '/api/list-modes', { module: 'orders', mode: 'lines' });
  assert.equal(remembered.status, 200, JSON.stringify(remembered.data));
  assert.equal(remembered.data.orders, 'lines');
  assert.equal(remembered.data.quotes, 'collated');
  const again = await api('GET', '/api/list-modes');
  assert.equal(again.data.orders, 'lines');
  const rejected = await api('PUT', '/api/list-modes', { module: 'orders', mode: 'grid' });
  assert.equal(rejected.status, 400);
  const view = await api('POST', '/api/saved-views', {
    module: 'orders',
    name: 'Open lines',
    settings: { mode: 'lines', filters: { customer_po: 'PO-LINE' }, sortKey: 'line_no', sortDir: 'asc', hidden: [] },
  });
  assert.equal(view.status, 200, JSON.stringify(view.data));
  assert.equal(view.data.settings.mode, 'lines');
  const stored = await api('GET', '/api/saved-views?module=orders');
  const found = stored.data.find(row => row.id === view.data.id);
  assert.equal(found.settings.mode, 'lines');
  assert.equal(found.settings.filters.customer_po, 'PO-LINE');
});

test('document contacts are stored and a PDF downloads under the document number', async () => {
  const customer = await api('POST', '/api/customers', {
    number: 'CN00902',
    name: 'Mail Co',
    contact: 'Sam Buyer',
    email: 'sam@example.com',
    accounts_name: 'Ada Accounts',
    accounts_email: 'ada@example.com',
    purchasing_name: 'Pat Purchasing',
    purchasing_email: 'pat@example.com',
  });
  assert.equal(customer.status, 200, JSON.stringify(customer.data));
  assert.equal(customer.data.accounts_email, 'ada@example.com');
  assert.equal(customer.data.purchasing_email, 'pat@example.com');
  const listed = await api('GET', '/api/customers');
  const stored = listed.data.find(row => row.id === customer.data.id);
  assert.equal(stored.accounts_email, 'ada@example.com');
  const supplier = await api('POST', '/api/suppliers', {
    name: 'Steel Mail',
    email: 'office@steel.example',
    sales_name: 'Lee Sales',
    sales_email: 'lee@steel.example',
  });
  assert.equal(supplier.status, 200, JSON.stringify(supplier.data));
  assert.equal(supplier.data.sales_email, 'lee@steel.example');
  const Print = require('../public/print');
  const html = Print.pageHtml({
    title: 'Quotation GRQ190009',
    docNumber: 'GRQ190009',
    columns: [{ key: 'part', label: 'Part #' }, { key: 'description', label: 'Part description' }],
    rows: [{ part: 'AP1', description: 'Plate' }],
    footerTerms: 'For the trading terms visit www.astonprecision.com/trading-terms',
    footerThanks: 'From Aston Team.',
  });
  const res = await fetch(base + '/api/print/pdf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ filename: 'GRQ190009.pdf', html }),
  });
  if (res.status !== 200) assert.equal(res.status, 200, await res.text());
  assert.match(res.headers.get('content-disposition') || '', /filename="GRQ190009.pdf"/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.slice(0, 4).toString(), '%PDF');
});

test('xero settings never return or store the client secret in plain text', async () => {
  const secret = 'super-secret-value';
  const saved = await api('PUT', '/api/xero', {
    mode: 'custom', client_id: 'cid-test', client_secret: secret, sales_account: '200', tax_type: 'OUTPUT', auto_send: false,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.secret_set, true);
  assert.equal(saved.data.client_id, 'cid-test');
  assert.equal(JSON.stringify(saved.data).includes(secret), false);
  const again = await api('GET', '/api/xero');
  assert.equal(again.status, 200);
  assert.equal(JSON.stringify(again.data).includes(secret), false);
  assert.equal(again.data.redirect_uri, base + '/api/xero/callback');
  const { store } = require('../server');
  const row = await store.query('SELECT client_secret_enc FROM xero_settings WHERE id = 1');
  assert.ok(row.rows[0].client_secret_enc);
  assert.equal(row.rows[0].client_secret_enc.includes(secret), false);
});

test('delivery terms are a managed list and a document keeps a removed value', async () => {
  const terms = await api('GET', '/api/delivery-terms');
  assert.equal(terms.status, 200);
  const labels = terms.data.map(row => row.label);
  ['EXW - Ex Works Hallam (customer collect)', 'Delivered - freight included', 'Delivered - freight extra', 'Courier - freight extra', 'FIS - Free into store'].forEach(label => {
    assert.ok(labels.includes(label), label);
  });
  const customer = (await api('GET', '/api/customers')).data[0];
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  const quote = await api('POST', '/api/quotes', {
    customer_id: customer.id,
    delivery_terms: 'FIS - Free into store',
    lines: [{ part_id: part.id, quantity: 1, pricing_mode: 'manual', unit_price: 10 }],
  });
  assert.equal(quote.status, 200, JSON.stringify(quote.data));
  assert.equal(quote.data.delivery_terms, 'FIS - Free into store');
  const kept = terms.data.filter(row => row.label !== 'FIS - Free into store');
  const updated = await api('PUT', '/api/delivery-terms', {
    terms: [{ id: kept[0].id, label: 'EXW - Ex Works Hallam' }].concat(kept.slice(1).map(row => ({ id: row.id, label: row.label }))),
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.equal(updated.data[0].label, 'EXW - Ex Works Hallam');
  assert.equal(updated.data.some(row => row.label === 'FIS - Free into store'), false);
  const again = await api('GET', '/api/quotes/' + quote.data.id);
  assert.equal(again.data.delivery_terms, 'FIS - Free into store');
  const po = await api('POST', '/api/purchase-orders', {
    supplier_id: (await api('GET', '/api/suppliers')).data[0].id,
    delivery_terms: 'Courier - freight extra',
    total: 12,
  });
  assert.equal(po.status, 200, JSON.stringify(po.data));
  assert.equal(po.data.delivery_terms, 'Courier - freight extra');
});

test('saves update only the edited records and reject a stale version', async () => {
  const fs = require('fs');
  const path = require('path');
  const source = fs.readFileSync(path.join(__dirname, '..', 'lib', 'persist.js'), 'utf8');
  assert.equal(source.includes('DELETE FROM'), false);
  const diff = fs.readFileSync(path.join(__dirname, '..', 'lib', 'save-diff.js'), 'utf8');
  assert.match(diff, /DELETE FROM ' \+ table\.name \+ ' WHERE /);

  const { store } = require('../server');
  const records = require('../lib/records');
  const names = await store.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`);
  const tables = names.rows.map(row => row.table_name);
  function sortValue(value) {
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map(sortValue);
    if (value && typeof value === 'object') {
      const out = {};
      Object.keys(value).sort().forEach(key => { out[key] = sortValue(value[key]); });
      return out;
    }
    return value;
  }
  async function snap() {
    const out = {};
    for (const table of tables) {
      const rows = await store.query('SELECT * FROM ' + table);
      out[table] = rows.rows.map(sortValue);
    }
    return out;
  }
  const before = await snap();
  const edited = {};
  await store.withData(async data => {
    const customer = data.customers[0];
    customer.notes = (customer.notes || '') + ' edited';
    records.bumpVersion(customer);
    edited.customers = customer.id;
    const part = data.parts[0];
    part.name = part.name + ' edited';
    records.bumpVersion(part);
    edited.parts = part.id;
    const bom = data.boms.find(row => row.id === part.bom_id);
    bom.name = bom.name + ' edited';
    records.bumpVersion(bom);
    if (bom.lines[0]) bom.lines[0].notes = (bom.lines[0].notes || '') + ' edited';
    edited.boms = bom.id;
    const routing = data.routings.find(row => row.id === part.routing_id);
    routing.name = routing.name + ' edited';
    records.bumpVersion(routing);
    if (routing.lines[0]) routing.lines[0].description = (routing.lines[0].description || '') + ' edited';
    edited.routings = routing.id;
    const quote = data.quotes[0];
    quote.notes = (quote.notes || '') + ' edited';
    records.bumpVersion(quote);
    edited.quotes = quote.id;
    const order = data.orders[0];
    order.notes = (order.notes || '') + ' edited';
    records.bumpVersion(order);
    edited.orders = order.id;
    const invoice = data.invoices[0];
    invoice.notes = (invoice.notes || '') + ' edited';
    records.bumpVersion(invoice);
    edited.invoices = invoice.id;
    const po = data.purchase_orders[0];
    po.notes = (po.notes || '') + ' edited';
    records.bumpVersion(po);
    edited.purchase_orders = po.id;
    const docket = data.delivery_dockets[0];
    docket.notes = (docket.notes || '') + ' edited';
    records.bumpVersion(docket);
    edited.delivery_dockets = docket.id;
  });
  const after = await snap();
  const childOf = {
    quote_items: ['quote_id', edited.quotes],
    order_items: ['order_id', edited.orders],
    order_po_files: ['order_id', edited.orders],
    invoice_lines: ['invoice_id', edited.invoices],
    invoice_dockets: ['invoice_id', edited.invoices],
    delivery_docket_lines: ['docket_id', edited.delivery_dockets],
    purchase_order_lines: ['purchase_order_id', edited.purchase_orders],
    bom_lines: ['bom_id', edited.boms],
    routing_lines: ['routing_id', edited.routings],
    part_prices: ['part_id', edited.parts],
    part_files: ['part_id', edited.parts],
  };
  function touched(table, row) {
    if (edited[table] != null && String(row.id) === String(edited[table])) return true;
    const child = childOf[table];
    if (child && String(row[child[0]]) === String(child[1])) return true;
    if (table === 'document_versions') {
      if (row.doc_type === 'bom' && String(row.doc_id) === String(edited.boms)) return true;
      if (row.doc_type === 'routing' && String(row.doc_id) === String(edited.routings)) return true;
    }
    return false;
  }
  function rowKey(table, row) {
    if (table === 'schema_migrations') return row.version;
    if (row.key != null && row.id == null) return table + ':' + row.key;
    if (table === 'invoice_dockets') return row.invoice_id + ':' + row.docket_id;
    if (table === 'part_files') return row.part_id + ':' + row.id;
    if (table === 'bom_lines') return row.bom_id + ':' + row.id;
    if (table === 'routing_lines') return row.routing_id + ':' + row.id;
    if (table === 'document_versions') return row.doc_type + ':' + row.doc_id + ':' + row.version_no;
    return String(row.id);
  }
  for (const table of tables) {
    assert.ok(after[table].length >= before[table].length, table + ' count dropped');
    const afterByKey = new Map(after[table].map(row => [rowKey(table, row), row]));
    for (const row of before[table]) {
      if (touched(table, row)) continue;
      const found = afterByKey.get(rowKey(table, row));
      assert.ok(found, table + ' lost a row');
      assert.deepEqual(found, row, table + ' ' + rowKey(table, row));
    }
  }
  const numbers = await store.query('SELECT quote_number FROM quotes ORDER BY id');
  const previousNumbers = before.quotes.map(row => row.quote_number).sort();
  assert.deepEqual(numbers.rows.map(row => row.quote_number).sort(), previousNumbers);

  const current = await store.query('SELECT row_version, notes FROM quotes WHERE id = $1', [edited.quotes]);
  await assert.rejects(() => store.withData(async data => {
    const quote = data.quotes.find(row => row.id === edited.quotes);
    records.assertFresh(quote, { row_version: current.rows[0].row_version - 1 }, 'quote');
  }), /another tab/);
  const unchanged = await store.query('SELECT notes FROM quotes WHERE id = $1', [edited.quotes]);
  assert.equal(unchanged.rows[0].notes, current.rows[0].notes);

  await assert.rejects(() => store.withData(async (data, client) => {
    const beforeState = JSON.parse(JSON.stringify(data));
    const stale = beforeState.quotes.find(row => row.id === edited.quotes);
    stale.row_version = 1;
    const quote = data.quotes.find(row => row.id === edited.quotes);
    quote.notes = quote.notes + ' stale';
    quote.row_version = 2;
    await store.saveChanges(client, beforeState, data);
  }), /another tab/);
});

});
