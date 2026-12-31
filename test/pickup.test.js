const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');
const pickup = require('../lib/pickup');
const Print = require('../public/print.js');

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

function makePng(ink) {
  const width = 48;
  const height = 48;
  const raw = [];
  for (let y = 0; y < height; y++) {
    raw.push(0);
    for (let x = 0; x < width; x++) {
      const dark = ink && x > 16 && x < 30 && y > 20 && y < 26;
      raw.push(dark ? 20 : 255, dark ? 40 : 255, dark ? 40 : 255, 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.from(raw))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('blank signatures are rejected and inked signatures are accepted', () => {
  const blank = 'data:image/png;base64,' + makePng(false).toString('base64');
  const signed = 'data:image/png;base64,' + makePng(true).toString('base64');
  assert.throws(() => pickup.readSignature(blank), /Draw a signature/);
  assert.equal(typeof pickup.readSignature(signed), 'string');
  assert.equal(pickup.pngHasInk(makePng(false)), false);
  assert.equal(pickup.pngHasInk(makePng(true)), true);
  const cropped = Buffer.from(pickup.readSignature(signed), 'base64');
  const before = pickup.decodePng(makePng(true));
  const after = pickup.decodePng(cropped);
  assert.ok(after.width < before.width);
  assert.ok(after.height < before.height);
});

test('awaiting pickup excludes delivered and cancelled dockets', () => {
  assert.equal(pickup.awaitingPickup({ status: 'draft' }), true);
  assert.equal(pickup.awaitingPickup({ status: 'dispatched' }), true);
  assert.equal(pickup.awaitingPickup({ status: 'delivered' }), false);
  assert.equal(pickup.awaitingPickup({ status: 'cancelled' }), false);
});

test('list payloads keep signature blobs out', () => {
  const stripped = pickup.stripSignature({ id: 1, signature_png: 'abc', signed_at: '2026-12-30T00:00:00.000Z' });
  assert.equal(stripped.signature_png, undefined);
  assert.equal(stripped.signed, true);
});

test('signed docket print includes the signature, name and date', () => {
  const image = 'data:image/png;base64,' + makePng(true).toString('base64');
  const signed = Print.documentHtml({
    title: 'Delivery docket DEL03500',
    columns: [{ key: 'part', label: 'Part #' }],
    rows: [{ part: 'AP04655' }],
    signatures: true,
    signed: { name: 'Alex Collector', date: '30/12/2026, 14:05', image },
  });
  assert.match(signed, /Alex Collector/);
  assert.match(signed, /30\/12\/2026, 14:05/);
  assert.match(signed, /sign-image/);
  const unsigned = Print.documentHtml({
    title: 'Delivery docket DEL03500',
    columns: [{ key: 'part', label: 'Part #' }],
    rows: [{ part: 'AP04655' }],
    signatures: true,
  });
  assert.match(unsigned, /sign-line/);
  assert.doesNotMatch(unsigned, /sign-image/);
});

test('photo names stay numbered by docket and print can link Drive photos', () => {
  assert.equal(pickup.photoFileName('DEL03500', 3), 'DEL03500-3.jpg');
  assert.equal(pickup.photoIndexFromName('DEL03500-3.jpg', 'DEL03500'), 3);
  assert.equal(pickup.photoIndexFromName('DEL03500-11.jpg', 'DEL03500'), 0);
  assert.equal(pickup.pickupState({ photos_saved_at: '2026-12-31T00:00:00.000Z' }), 'Photos saved, awaiting signature');
  assert.equal(pickup.pickupState({ signed_at: '2026-12-31T00:00:00.000Z', photos_saved_at: '2026-12-31T00:00:00.000Z' }), 'Signed');
  const html = Print.documentHtml({
    title: 'Delivery docket DEL03500',
    columns: [{ key: 'part', label: 'Part #' }],
    rows: [{ part: 'AP04655' }],
    signatures: true,
    photosUrl: 'https://drive.google.com/drive/search?q=DEL03500',
  });
  assert.match(html, /href="https:\/\/drive.google.com\/drive\/search\?q=DEL03500"/);
  assert.match(html, />Photos</);
  const bare = Print.documentHtml({
    title: 'Delivery docket DEL03500',
    columns: [{ key: 'part', label: 'Part #' }],
    rows: [{ part: 'AP04655' }],
    signatures: true,
  });
  assert.doesNotMatch(bare, />Photos</);
});

test('pickup page is a standalone touch layout', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '../public/pickup.html'), 'utf8');
  const js = require('fs').readFileSync(require('path').join(__dirname, '../public/pickup.js'), 'utf8');
  assert.match(html, /apple-mobile-web-app-capable/);
  assert.match(html, /pickup-canvas/);
  assert.match(html, /pickup-thumbs/);
  assert.match(js, /\/photos/);
  assert.match(html, /pickup-save-photos/);
  assert.match(js, /Save photos|savePhotos/);
  assert.match(js, /strokes/);
  assert.match(js, /Photos saved, awaiting signature/);
  const app = require('fs').readFileSync(require('path').join(__dirname, '../public/app.js'), 'utf8');
  assert.equal(app.includes('Proof of delivery photo'), false);
  assert.match(js, /faberx-pickup-token/);
  assert.match(html, /pickup-signin/);
  assert.match(js, /\/api\/pickup\/signin/);
  assert.equal(js.includes('pickup/unlock'), false);
  assert.equal(js.includes('admin123'), false);
});
