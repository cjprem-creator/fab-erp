const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');

process.env.DATABASE_URL = process.env.PICKUP_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_pickup';
process.env.JWT_SECRET = 'pickup-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

const { app, ready, store, setDriveIo } = require('../server');
const xero = require('../lib/xero');

let base;
let server;
let adminToken;

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

function inkPng() {
  const width = 16;
  const height = 16;
  const raw = [];
  for (let y = 0; y < height; y++) {
    raw.push(0);
    for (let x = 0; x < width; x++) {
      const dark = x > 3 && x < 12 && y > 6 && y < 10;
      raw.push(dark ? 20 : 255, dark ? 40 : 255, dark ? 40 : 255, 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.from(raw))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return 'data:image/png;base64,' + png.toString('base64');
}

async function api(method, urlPath, body, token) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

async function makeDocket() {
  const part = (await api('GET', '/api/parts', null, adminToken)).data.find(row => row.number === 'AP04655');
  let customer = (await api('GET', '/api/customers', null, adminToken)).data[0];
  if (!customer) {
    const created = await api('POST', '/api/customers', { name: 'Pickup Customer', number: 'CN00901' }, adminToken);
    assert.equal(created.status, 200, JSON.stringify(created.data));
    customer = created.data;
  }
  const order = await api('POST', '/api/orders', {
    customer_id: customer.id,
    due_date: '2026-12-31',
    lines: [{ part_id: part.id, quantity: 1, unit_price: 100 }],
  }, adminToken);
  assert.equal(order.status, 200, JSON.stringify(order.data));
  const released = await api('POST', '/api/orders/' + order.data.id + '/works-orders', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 1, due_date: '2026-12-31' }],
  }, adminToken);
  assert.equal(released.status, 200, JSON.stringify(released.data));
  const finished = await api('POST', '/api/works-orders/' + released.data[0].id + '/finish', { quantity: 1, finished_at: '2026-12-01' }, adminToken);
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  const docket = await api('POST', '/api/orders/' + order.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: order.data.lines[0].id, quantity: 1 }],
  }, adminToken);
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
  return docket.data;
}

test.before(async () => {
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const login = await api('POST', '/api/login', { username: 'admin', password: 'admin123' });
  assert.equal(login.status, 200);
  adminToken = login.data.token;
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
});

async function pickupSignIn(username, password) {
  return api('POST', '/api/pickup/signin', { username: username || 'admin', password: password || 'admin123' });
}

test('pickup sign-in is limited to Pickup users and admins, and the token cannot open the rest of the app', async () => {
  const denied = await pickupSignIn('admin', 'wrong');
  assert.equal(denied.status, 401);
  const signed = await pickupSignIn();
  assert.equal(signed.status, 200, JSON.stringify(signed.data));
  assert.ok(signed.data.token);
  const orders = await api('GET', '/api/orders', null, signed.data.token);
  assert.equal(orders.status, 401);
  const listed = await api('GET', '/api/pickup/dockets', null, signed.data.token);
  assert.equal(listed.status, 200);
  const unlock = await api('POST', '/api/pickup/unlock', { username: 'admin', password: 'admin123', label: 'Front desk' });
  assert.equal(unlock.status, 404);
  const devices = await api('GET', '/api/pickup/devices', null, adminToken);
  assert.equal(devices.status, 404);
});

test('signing a docket stores the signature, marks it delivered, and locks it', async () => {
  const docket = await makeDocket();
  const staffed = await api('PUT', '/api/delivery-dockets/' + docket.id, { delivered_by: 'Sam Staff' }, adminToken);
  assert.equal(staffed.status, 200, JSON.stringify(staffed.data));
  const session = await pickupSignIn();
  const token = session.data.token;
  const waiting = await api('GET', '/api/pickup/dockets', null, token);
  assert.equal(waiting.data.some(row => row.id === docket.id), true);
  assert.equal(Object.hasOwn(waiting.data[0], 'signature_png'), false);
  const empty = await api('POST', '/api/pickup/dockets/' + docket.id + '/sign', {
    collector_name: 'Alex Collector',
    signature: 'data:image/png;base64,aaaa',
  }, token);
  assert.equal(empty.status, 400);
  const signed = await api('POST', '/api/pickup/dockets/' + docket.id + '/sign', {
    collector_name: 'Alex Collector',
    signature: inkPng(),
  }, token);
  assert.equal(signed.status, 200, JSON.stringify(signed.data));
  const again = await api('POST', '/api/pickup/dockets/' + docket.id + '/sign', {
    collector_name: 'Alex Collector',
    signature: inkPng(),
  }, token);
  assert.equal(again.status, 409);
  const detail = await api('GET', '/api/delivery-dockets/' + docket.id, null, adminToken);
  assert.equal(detail.data.status, 'delivered');
  assert.equal(detail.data.signed, true);
  assert.equal(detail.data.collector_name, 'Alex Collector');
  assert.equal(detail.data.delivered_by, 'Sam Staff');
  assert.equal(detail.data.updated_by_name, 'Admin');
  assert.match(detail.data.signature_data_url, /^data:image\/png;base64,/);
  assert.equal(Object.hasOwn(detail.data, 'signature_png'), false);
  const list = await api('GET', '/api/delivery-dockets', null, adminToken);
  const listed = list.data.find(row => row.id === docket.id);
  assert.equal(listed.signed, true);
  assert.equal(Object.hasOwn(listed, 'signature_png'), false);
  assert.equal(Object.hasOwn(listed, 'signature_data_url'), false);
  const edit = await api('PUT', '/api/delivery-dockets/' + docket.id, { notes: 'changed' }, adminToken);
  assert.equal(edit.status, 409);
  const removed = await api('DELETE', '/api/delivery-dockets/' + docket.id, null, adminToken);
  assert.equal(removed.status, 409);
  const order = await api('GET', '/api/orders/' + docket.order_id, null, adminToken);
  assert.equal(order.data.status, 'delivered');
});

test('the Google Drive callback rejects a missing or wrong state', async () => {
  const missing = await fetch(base + '/api/google-drive/callback?code=abc');
  assert.equal(missing.status, 400);
  const wrong = await fetch(base + '/api/google-drive/callback?code=abc&state=not-the-state');
  assert.equal(wrong.status, 400);
});

test('pickup photos upload once per name and stay off the docket record', async () => {
  const docket = await makeDocket();
  const session = await pickupSignIn();
  const token = session.data.token;
  const files = [];
  let uploads = 0;
  setDriveIo({
    fetch: async (url, options) => {
      const href = String(url);
      if (href.includes('oauth2.googleapis.com/token')) {
        return { ok: true, json: async () => ({ access_token: 'drive-token' }) };
      }
      if (options && options.method === 'POST' && href.includes('/upload/')) {
        uploads += 1;
        const body = Buffer.isBuffer(options.body) ? options.body.toString('latin1') : String(options.body || '');
        const name = (body.match(/"name":"([^"]+)"/) || [])[1];
        const created = { id: 'file-' + uploads, name };
        files.push(created);
        return { ok: true, json: async () => created };
      }
      if (href.includes('/drive/v3/files?')) {
        const query = decodeURIComponent(href);
        const exact = (query.match(/name = '([^']+)'/) || [])[1];
        const prefix = (query.match(/name contains '([^']+)'/) || [])[1];
        const matched = exact
          ? files.filter(file => file.name === exact)
          : files.filter(file => prefix && String(file.name || '').includes(prefix));
        return { ok: true, json: async () => ({ files: matched }) };
      }
      if (href.includes('alt=media')) {
        const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
        return {
          ok: true,
          headers: { get: () => 'image/jpeg' },
          arrayBuffer: async () => jpeg,
          json: async () => ({}),
        };
      }
      return { ok: false, json: async () => ({ error: { message: 'unexpected ' + href } }) };
    },
  });
  await store.withData(async data => {
    data.google_drive = Object.assign({}, data.google_drive, {
      refresh_token_enc: xero.encrypt('refresh-token'),
      folder_id: 'folder-proof',
      folder_url: 'https://drive.google.com/drive/folders/folder-proof',
    });
  });
  const jpeg = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  const first = await api('POST', '/api/pickup/dockets/' + docket.id + '/photos', { index: 1, photo: jpeg }, token);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.name, docket.number + '-1.jpg');
  const retry = await api('POST', '/api/pickup/dockets/' + docket.id + '/photos', { index: 1, photo: jpeg }, token);
  assert.equal(retry.status, 200, JSON.stringify(retry.data));
  assert.equal(retry.data.existed, true);
  assert.equal(uploads, 1);
  const second = await api('POST', '/api/pickup/dockets/' + docket.id + '/photos', { index: 2, photo: jpeg }, token);
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.equal(second.data.name, docket.number + '-2.jpg');
  assert.equal(uploads, 2);
  const denied = await api('POST', '/api/pickup/dockets/' + docket.id + '/photos', { index: 1, photo: jpeg });
  assert.equal(denied.status, 401);
  const signed = await api('POST', '/api/pickup/dockets/' + docket.id + '/sign', {
    collector_name: 'Alex Collector',
    signature: inkPng(),
  }, token);
  assert.equal(signed.status, 200, JSON.stringify(signed.data));
  const detail = await api('GET', '/api/delivery-dockets/' + docket.id, null, adminToken);
  assert.equal(Object.hasOwn(detail.data, 'photo_drive_url'), false);
  assert.equal(Object.hasOwn(detail.data, 'photo_drive_id'), false);
  const late = await api('POST', '/api/pickup/dockets/' + docket.id + '/photos', { index: 3, photo: jpeg }, token);
  assert.equal(late.status, 404);
  setDriveIo();
});

test('photos can be saved without a signature and stay awaiting signature', async () => {
  const docket = await makeDocket();
  const session = await pickupSignIn();
  const token = session.data.token;
  const files = [];
  let uploads = 0;
  setDriveIo({
    fetch: async (url, options) => {
      const href = String(url);
      if (href.includes('oauth2.googleapis.com/token')) {
        return { ok: true, json: async () => ({ access_token: 'drive-token' }) };
      }
      if (options && options.method === 'POST' && href.includes('/upload/')) {
        uploads += 1;
        const body = Buffer.isBuffer(options.body) ? options.body.toString('latin1') : String(options.body || '');
        const name = (body.match(/"name":"([^"]+)"/) || [])[1];
        const created = { id: 'file-' + uploads, name };
        files.push(created);
        return { ok: true, json: async () => created };
      }
      if (href.includes('/drive/v3/files?')) {
        const query = decodeURIComponent(href);
        const exact = (query.match(/name = '([^']+)'/) || [])[1];
        const prefix = (query.match(/name contains '([^']+)'/) || [])[1];
        const matched = exact
          ? files.filter(file => file.name === exact)
          : files.filter(file => prefix && String(file.name || '').includes(prefix));
        return { ok: true, json: async () => ({ files: matched }) };
      }
      if (href.includes('alt=media')) {
        const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
        return {
          ok: true,
          headers: { get: () => 'image/jpeg' },
          arrayBuffer: async () => jpeg,
          json: async () => ({}),
        };
      }
      return { ok: false, json: async () => ({ error: { message: 'unexpected ' + href } }) };
    },
  });
  await store.withData(async data => {
    data.google_drive = Object.assign({}, data.google_drive, {
      refresh_token_enc: xero.encrypt('refresh-token'),
      folder_id: 'folder-proof',
      folder_url: 'https://drive.google.com/drive/folders/folder-proof',
    });
  });
  const jpeg = 'data:image/jpeg;base64,' + Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
  const saved = await api('POST', '/api/pickup/dockets/' + docket.id + '/photos', { index: 1, photo: jpeg }, token);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const listed = await api('GET', '/api/pickup/dockets', null, token);
  const waiting = listed.data.find(row => row.id === docket.id);
  assert.ok(waiting);
  assert.equal(waiting.photos_saved, true);
  assert.equal(waiting.pickup_state, 'Photos saved, awaiting signature');
  assert.equal(waiting.signed, false);
  const pickupDetail = await api('GET', '/api/pickup/dockets/' + docket.id, null, token);
  assert.equal(pickupDetail.status, 200, JSON.stringify(pickupDetail.data));
  assert.equal(pickupDetail.data.pickup_state, 'Photos saved, awaiting signature');
  const photos = await api('GET', '/api/pickup/dockets/' + docket.id + '/photos', null, token);
  assert.equal(photos.status, 200, JSON.stringify(photos.data));
  assert.equal(photos.data.length, 1);
  assert.equal(photos.data[0].index, 1);
  const thumb = await fetch(base + '/api/pickup/dockets/' + docket.id + '/photos/1', {
    headers: { Authorization: 'Bearer ' + token },
  });
  assert.equal(thumb.status, 200);
  assert.match(thumb.headers.get('content-type') || '', /image\/jpeg/);
  const office = await api('GET', '/api/delivery-dockets/' + docket.id, null, adminToken);
  assert.equal(office.data.signed, false);
  assert.equal(office.data.status, 'draft');
  assert.equal(office.data.photos_saved, true);
  assert.equal(office.data.pickup_state, 'Photos saved, awaiting signature');
  assert.equal(office.data.has_photos, true);
  assert.match(office.data.photos_url, /drive\.google\.com\/drive\/search/);
  assert.equal(Object.hasOwn(office.data, 'photo_drive_url'), false);
  const more = await api('POST', '/api/pickup/dockets/' + docket.id + '/photos', { index: 2, photo: jpeg }, token);
  assert.equal(more.status, 200, JSON.stringify(more.data));
  assert.equal(more.data.name, docket.number + '-2.jpg');
  const photosAfter = await api('GET', '/api/pickup/dockets/' + docket.id + '/photos', null, token);
  assert.equal(photosAfter.data.length, 2);
  const stillOpen = await api('PUT', '/api/delivery-dockets/' + docket.id, {
    row_version: office.data.row_version,
    notes: 'photos saved first',
  }, adminToken);
  assert.equal(stillOpen.status, 200, JSON.stringify(stillOpen.data));
  const signed = await api('POST', '/api/pickup/dockets/' + docket.id + '/sign', {
    collector_name: 'Alex Collector',
    signature: inkPng(),
  }, token);
  assert.equal(signed.status, 200, JSON.stringify(signed.data));
  const locked = await api('PUT', '/api/delivery-dockets/' + docket.id, {
    lines: [{ id: docket.lines[0].id, order_item_id: docket.lines[0].order_item_id, quantity: 1 }],
  }, adminToken);
  assert.equal(locked.status, 409);
  setDriveIo();
});

test('an old pickup device token cannot list dockets', async () => {
  const listed = await api('GET', '/api/pickup/dockets', null, 'a'.repeat(64));
  assert.equal(listed.status, 401);
  const hidden = await api('GET', '/api/pickup/dockets');
  assert.equal(hidden.status, 401);
  assert.equal(Array.isArray(hidden.data), false);
});
