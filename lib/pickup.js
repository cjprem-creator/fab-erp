// Pickup signing helpers: device tokens, signature checks, and docket presentation.
const crypto = require('crypto');
const zlib = require('zlib');
const { httpError } = require('./records');

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_SIGNATURE_BYTES = 180 * 1024;
const MAX_PHOTO_BYTES = 1500 * 1024;

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || ''), 'utf8').digest('hex');
}

function newDeviceToken() {
  return crypto.randomBytes(32).toString('hex');
}

function blankDrive() {
  return {
    refresh_token_enc: '',
    folder_id: '',
    folder_url: '',
    connected_at: '',
    oauth_state: '',
    last_error: '',
  };
}

function driveFromRow(row) {
  const src = row || {};
  return {
    refresh_token_enc: src.refresh_token_enc || '',
    folder_id: src.folder_id || '',
    folder_url: src.folder_url || '',
    connected_at: src.connected_at || '',
    oauth_state: src.oauth_state || '',
    last_error: src.last_error || '',
  };
}

function signatureFromDb(value) {
  if (!value) return '';
  if (Buffer.isBuffer(value)) return value.toString('base64');
  const text = String(value);
  if (text.startsWith('\\x')) return Buffer.from(text.slice(2), 'hex').toString('base64');
  return text;
}

function signatureToDb(value) {
  const text = String(value || '');
  if (!text) return null;
  return Buffer.from(text, 'base64');
}

function decodeDataUrl(value, kind) {
  const text = String(value || '').trim();
  const match = text.match(/^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) throw httpError(400, kind + ' is missing');
  return { mime: match[1], buffer: Buffer.from(match[2].replace(/\s+/g, ''), 'base64') };
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilter(inflated, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[src++];
    const row = y * stride;
    const prev = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const raw = inflated[src++];
      const left = x >= bpp ? out[row + x - bpp] : 0;
      const up = y > 0 ? out[prev + x] : 0;
      const upLeft = y > 0 && x >= bpp ? out[prev + x - bpp] : 0;
      let value = raw;
      if (filter === 1) value = (raw + left) & 255;
      else if (filter === 2) value = (raw + up) & 255;
      else if (filter === 3) value = (raw + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) value = (raw + paeth(left, up, upLeft)) & 255;
      else if (filter !== 0) throw httpError(400, 'Signature image is not valid');
      out[row + x] = value;
    }
  }
  return out;
}

function pngHasInk(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_MAGIC)) {
    throw httpError(400, 'Signature image is not valid');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw httpError(400, 'Signature image is not valid');
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (!width || !height || bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw httpError(400, 'Signature image is not valid');
  }
  const bpp = colorType === 6 ? 4 : 3;
  const inflated = zlib.inflateSync(Buffer.concat(idat));
  const pixels = unfilter(inflated, width, height, bpp);
  let ink = 0;
  for (let i = 0; i < pixels.length; i += bpp) {
    const alpha = bpp === 4 ? pixels[i + 3] : 255;
    if (alpha < 20) continue;
    if (pixels[i] < 245 || pixels[i + 1] < 245 || pixels[i + 2] < 245) ink += 1;
    if (ink >= 12) return true;
  }
  return false;
}

function readSignature(value) {
  const decoded = decodeDataUrl(value, 'Signature');
  if (decoded.mime !== 'image/png') throw httpError(400, 'Signature must be a PNG image');
  if (!decoded.buffer.length || decoded.buffer.length > MAX_SIGNATURE_BYTES) {
    throw httpError(400, 'Signature image is too large');
  }
  if (!pngHasInk(decoded.buffer)) throw httpError(400, 'Draw a signature before confirming');
  return decoded.buffer.toString('base64');
}

function readPhoto(value) {
  if (value == null || value === '') return null;
  const decoded = decodeDataUrl(value, 'Photo');
  if (decoded.mime !== 'image/jpeg' && decoded.mime !== 'image/jpg') {
    throw httpError(400, 'Photo must be a JPEG image');
  }
  if (!decoded.buffer.length || decoded.buffer.length > MAX_PHOTO_BYTES) {
    throw httpError(400, 'Photo is too large');
  }
  if (decoded.buffer[0] !== 0xff || decoded.buffer[1] !== 0xd8) {
    throw httpError(400, 'Photo must be a JPEG image');
  }
  return decoded.buffer;
}

function awaitingPickup(docket) {
  const status = String((docket && docket.status) || '').toLowerCase();
  return status !== 'delivered' && status !== 'cancelled';
}

function isSigned(docket) {
  return !!(docket && docket.signed_at);
}

function melbourneStamp(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Melbourne',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

function publicDevice(row) {
  return {
    id: row.id,
    label: row.label || 'iPad',
    created_at: row.created_at || '',
    last_used_at: row.last_used_at || '',
    revoked_at: row.revoked_at || '',
    active: !row.revoked_at,
  };
}

function listDocket(data, docket) {
  const order = (data.orders || []).find(row => row.id === docket.order_id);
  const customer = (data.customers || []).find(row => row.id === docket.customer_id);
  return {
    id: docket.id,
    number: docket.number || '',
    customer_name: customer ? (customer.name || '') : '',
    order_number: order ? (order.order_number || '') : '',
    status: docket.status || '',
    docket_date: docket.docket_date || '',
  };
}

function detailDocket(data, docket) {
  return Object.assign(listDocket(data, docket), {
    lines: (docket.lines || []).map(line => ({
      part_number: line.part_number || '',
      part_name: line.part_name || '',
      quantity: line.quantity,
      unit: line.unit || '',
    })),
  });
}

function stripSignature(row) {
  if (!row || typeof row !== 'object') return row;
  const out = Object.assign({}, row);
  delete out.signature_png;
  out.signed = !!out.signed_at;
  return out;
}

module.exports = {
  hashToken,
  newDeviceToken,
  blankDrive,
  driveFromRow,
  signatureFromDb,
  signatureToDb,
  readSignature,
  readPhoto,
  pngHasInk,
  awaitingPickup,
  isSigned,
  melbourneStamp,
  publicDevice,
  listDocket,
  detailDocket,
  stripSignature,
  MAX_SIGNATURE_BYTES,
};
