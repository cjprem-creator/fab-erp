const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');

const baseUrl = process.env.SIGNED_DOCKET_DELETE_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_signed_docket_delete';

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
let setDriveIo;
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

let customerSeq = 83000;

async function seedDelivered(qty, finishQty) {
  const part = (await api('GET', '/api/parts')).data.find(row => row.number === 'AP04655');
  assert.ok(part, 'expected seeded part AP04655');
  customerSeq += 1;
  const createdCustomer = await api('POST', '/api/customers', { number: 'CN' + customerSeq, name: 'Signed Delete ' + customerSeq });
  assert.equal(createdCustomer.status, 200, JSON.stringify(createdCustomer.data));
  const order = await api('POST', '/api/orders', {
    customer_id: createdCustomer.data.id,
    due_date: '2026-12-31',
    lines: [{ part_id: part.id, quantity: qty, unit_price: 25 }],
  });
  assert.equal(order.status, 200, JSON.stringify(order.data));
  const released = await api('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: qty }],
  });
  assert.equal(released.status, 200, JSON.stringify(released.data));
  const finished = await api('POST', '/api/works-orders/' + released.data[0].id + '/finish', {
    quantity: finishQty == null ? qty : finishQty,
    finished_at: '2026-12-01',
  });
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  const docket = await api('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    docket_date: '2026-12-02',
    lines: [{ order_item_id: order.data.lines[0].id, quantity: finishQty == null ? qty : finishQty }],
  });
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
  return {
    part,
    customer: createdCustomer.data,
    order: order.data,
    works: finished.data,
    docket: docket.data,
  };
}

async function signDocket(id) {
  await store.query(
    'UPDATE delivery_dockets SET signed_at = NOW(), status = $1, collector_name = $2, signature_png = $3 WHERE id = $4',
    ['delivered', 'Alex Collector', Buffer.from('signed'), id]
  );
}

test.before(async () => {
  await ensureDatabase('fab_signed_docket_delete');
  process.env.DATABASE_URL = baseUrl;
  process.env.JWT_SECRET = 'signed-docket-delete-secret';
  process.env.NODE_ENV = 'test';
  process.env.RESET_DB = '1';
  ({ app, ready, store, setDriveIo } = require('../server'));
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const login = await api('POST', '/api/login', { username: 'admin', password: 'admin123' }, false);
  assert.equal(login.status, 200);
  adminToken = login.data.token;
  const office = await api('POST', '/api/users', {
    username: 'office.signed', full_name: 'Office Signed', role: 'office', password: 'office-signed-1',
  });
  assert.equal(office.status, 200, JSON.stringify(office.data));
  const workshop = await api('POST', '/api/users', {
    username: 'floor.signed', full_name: 'Floor Signed', role: 'workshop', password: 'floor-signed-1',
  });
  assert.equal(workshop.status, 200, JSON.stringify(workshop.data));
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await store.getPool().end();
});

test.describe('signed delivery docket deletion', { concurrency: false }, () => {

test('admin can delete a signed docket and non-admin cannot', async () => {
  const seeded = await seedDelivered(4);
  await signDocket(seeded.docket.id);
  const officeLogin = await api('POST', '/api/login', { username: 'office.signed', password: 'office-signed-1' }, false);
  const workshopLogin = await api('POST', '/api/login', { username: 'floor.signed', password: 'floor-signed-1' }, false);
  const officeDenied = await api('DELETE', '/api/delivery-dockets/' + seeded.docket.id, null, officeLogin.data.token);
  assert.equal(officeDenied.status, 409, JSON.stringify(officeDenied.data));
  assert.match(officeDenied.data.error, /Signed delivery dockets cannot be deleted/);
  const workshopDenied = await api('DELETE', '/api/delivery-dockets/' + seeded.docket.id, null, workshopLogin.data.token);
  assert.equal(workshopDenied.status, 403);
  const still = await api('GET', '/api/delivery-dockets/' + seeded.docket.id);
  assert.equal(still.status, 200);
  assert.equal(still.data.signed, true);

  const removed = await api('DELETE', '/api/delivery-dockets/' + seeded.docket.id);
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  assert.equal(removed.data.deleted, true);
  assert.equal(removed.data.order_id, seeded.order.id);
  const gone = await api('GET', '/api/delivery-dockets/' + seeded.docket.id);
  assert.equal(gone.status, 404);
});

test('signed and unsigned docket deletes are refused while the docket is on an invoice', async () => {
  const unsigned = await seedDelivered(2);
  const unsignedInvoice = await api('POST', '/api/delivery-dockets/' + unsigned.docket.id + '/invoice', { invoice_date: '2026-12-03' });
  assert.equal(unsignedInvoice.status, 200, JSON.stringify(unsignedInvoice.data));
  const blockedUnsigned = await api('DELETE', '/api/delivery-dockets/' + unsigned.docket.id);
  assert.equal(blockedUnsigned.status, 409, JSON.stringify(blockedUnsigned.data));
  assert.match(blockedUnsigned.data.error, new RegExp(unsignedInvoice.data.invoice_number));
  assert.match(blockedUnsigned.data.error, /Delete or credit the invoice first/);

  const signed = await seedDelivered(2);
  await signDocket(signed.docket.id);
  const signedInvoice = await api('POST', '/api/delivery-dockets/' + signed.docket.id + '/invoice', { invoice_date: '2026-12-03' });
  assert.equal(signedInvoice.status, 200, JSON.stringify(signedInvoice.data));
  const blockedSigned = await api('DELETE', '/api/delivery-dockets/' + signed.docket.id);
  assert.equal(blockedSigned.status, 409, JSON.stringify(blockedSigned.data));
  assert.match(blockedSigned.data.error, new RegExp(signedInvoice.data.invoice_number));
  assert.match(blockedSigned.data.error, /Delete or credit the invoice first/);
  const still = await api('GET', '/api/delivery-dockets/' + signed.docket.id);
  assert.equal(still.status, 200);
});

test('deleting a signed docket resets works order finished qty and recomputes order status', async () => {
  const seeded = await seedDelivered(5);
  await signDocket(seeded.docket.id);

  const beforeWorks = await api('GET', '/api/works-orders/' + seeded.works.id);
  assert.equal(beforeWorks.data.status, 'finished');
  assert.equal(Number(beforeWorks.data.finished_qty), 5);
  const beforeOrder = await api('GET', '/api/orders/' + seeded.order.id);
  assert.equal(beforeOrder.data.status, 'delivered');

  const removed = await api('DELETE', '/api/delivery-dockets/' + seeded.docket.id);
  assert.equal(removed.status, 200, JSON.stringify(removed.data));

  const works = await api('GET', '/api/works-orders/' + seeded.works.id);
  assert.equal(Number(works.data.finished_qty), 0);
  assert.equal(works.data.status, 'in_progress');
  assert.equal(works.data.finished_at, '');
  assert.ok(Number(works.data.row_version) > Number(beforeWorks.data.row_version));
  assert.ok(works.data.updated_by);

  const order = await api('GET', '/api/orders/' + seeded.order.id);
  assert.equal(order.data.status, 'in_production');
  assert.equal(order.data.production_status, 'In production');
  assert.equal(Number(order.data.lines[0].delivered), 0);
  assert.equal(Number(order.data.lines[0].finished), 0);

  const next = await api('POST', '/api/orders/' + seeded.order.id + '/delivery-dockets', {
    lines: [{ order_item_id: seeded.order.lines[0].id, quantity: 1 }],
  });
  assert.equal(next.status, 400);
  const finished = await api('POST', '/api/works-orders/' + seeded.works.id + '/finish', { quantity: 5, finished_at: '2026-12-04' });
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  const again = await api('POST', '/api/orders/' + seeded.order.id + '/delivery-dockets', {
    lines: [{ order_item_id: seeded.order.lines[0].id, quantity: 5 }],
  });
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.notEqual(again.data.number, seeded.docket.number);
});

test('deleting a signed docket clears delivery dates that came from it without changing invoice amounts', async () => {
  const seeded = await seedDelivered(5);
  const invoice = await api('POST', '/api/orders/' + seeded.order.id + '/invoices', {
    invoice_date: '2026-12-01',
    lines: [{ order_item_id: seeded.order.lines[0].id, quantity: 5 }],
  });
  assert.equal(invoice.status, 200, JSON.stringify(invoice.data));
  assert.equal(invoice.data.lines[0].delivery_date, '2026-12-02');
  const amount = invoice.data.lines[0].line_total;
  const qty = invoice.data.lines[0].quantity;
  await signDocket(seeded.docket.id);

  const removed = await api('DELETE', '/api/delivery-dockets/' + seeded.docket.id);
  assert.equal(removed.status, 200, JSON.stringify(removed.data));

  const billed = await api('GET', '/api/invoices/' + invoice.data.id);
  assert.equal(billed.data.lines[0].delivery_date, '');
  assert.equal(Number(billed.data.lines[0].quantity), Number(qty));
  assert.equal(Number(billed.data.lines[0].line_total), Number(amount));
  const order = await api('GET', '/api/orders/' + seeded.order.id);
  assert.equal(order.data.status, 'invoiced');
  assert.equal(order.data.production_status, 'In production');
});

test('Drive photo trash failures warn without undoing a signed docket delete', async () => {
  const seeded = await seedDelivered(1);
  await signDocket(seeded.docket.id);
  await store.query('UPDATE delivery_dockets SET photos_saved_at = NOW() WHERE id = $1', [seeded.docket.id]);
  const files = [
    { id: 'photo-1', name: seeded.docket.number + '-1.jpg' },
    { id: 'photo-2', name: seeded.docket.number + '-2.jpg' },
  ];
  const trashed = [];
  setDriveIo({
    fetch: async (url, options) => {
      const href = String(url);
      if (href.includes('oauth2.googleapis.com/token')) {
        return { ok: true, json: async () => ({ access_token: 'drive-token' }) };
      }
      if (href.includes('/drive/v3/files?')) {
        return { ok: true, json: async () => ({ files }) };
      }
      if (options && options.method === 'PATCH' && href.includes('/drive/v3/files/')) {
        const id = decodeURIComponent(href.split('/drive/v3/files/')[1] || '');
        if (id === 'photo-2') {
          return { ok: false, json: async () => ({ error: { message: 'trash failed' } }) };
        }
        trashed.push(id);
        return { ok: true, json: async () => ({ id, trashed: true }) };
      }
      return { ok: false, json: async () => ({ error: { message: 'unexpected ' + href } }) };
    },
  });
  const xero = require('../lib/xero');
  await store.withData(async data => {
    data.google_drive = Object.assign({}, data.google_drive, {
      refresh_token_enc: xero.encrypt('refresh-token'),
      folder_id: 'folder-proof',
      folder_url: 'https://drive.google.com/drive/folders/folder-proof',
    });
  });
  const removed = await api('DELETE', '/api/delivery-dockets/' + seeded.docket.id);
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  assert.equal(removed.data.deleted, true);
  assert.deepEqual(trashed, ['photo-1']);
  assert.match(removed.data.warning, /photo-2|DEL.*-2\.jpg|could not be moved to the Drive trash/);
  assert.ok((removed.data.photos_not_trashed || []).includes(seeded.docket.number + '-2.jpg'));
  const gone = await api('GET', '/api/delivery-dockets/' + seeded.docket.id);
  assert.equal(gone.status, 404);
  setDriveIo();
});

test('office can still delete an unsigned docket', async () => {
  const seeded = await seedDelivered(1);
  const officeLogin = await api('POST', '/api/login', { username: 'office.signed', password: 'office-signed-1' }, false);
  const removed = await api('DELETE', '/api/delivery-dockets/' + seeded.docket.id, null, officeLogin.data.token);
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  const gone = await api('GET', '/api/delivery-dockets/' + seeded.docket.id);
  assert.equal(gone.status, 404);
});

});
