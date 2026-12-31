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

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}

function encodePng(width, height, pixels) {
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const dest = y * (1 + width * 4);
    raw[dest] = 0;
    pixels.copy(raw, dest + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    PNG_MAGIC,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function decodePng(buffer) {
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
  const src = unfilter(inflated, width, height, bpp);
  const pixels = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < src.length; i += bpp, j += 4) {
    pixels[j] = src[i];
    pixels[j + 1] = src[i + 1];
    pixels[j + 2] = src[i + 2];
    pixels[j + 3] = bpp === 4 ? src[i + 3] : 255;
  }
  return { width, height, pixels };
}

function isInk(pixels, index) {
  if (pixels[index + 3] < 20) return false;
  return pixels[index] < 245 || pixels[index + 1] < 245 || pixels[index + 2] < 245;
}

function pngHasInk(buffer) {
  const image = decodePng(buffer);
  let ink = 0;
  for (let i = 0; i < image.pixels.length; i += 4) {
    if (isInk(image.pixels, i)) ink += 1;
    if (ink >= 12) return true;
  }
  return false;
}

function cropSignature(buffer, padding) {
  const image = decodePng(buffer);
  let minX = image.width;
  let minY = image.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (!isInk(image.pixels, (y * image.width + x) * 4)) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) throw httpError(400, 'Draw a signature before confirming');
  const pad = padding == null ? 10 : padding;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(image.width - 1, maxX + pad);
  maxY = Math.min(image.height - 1, maxY + pad);
  const width = maxX - minX + 1;
  const height = maxY - minY + 1;
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = ((minY + y) * image.width + (minX + x)) * 4;
      const dest = (y * width + x) * 4;
      if (isInk(image.pixels, src)) {
        pixels[dest] = Math.round(image.pixels[src] * 0.45);
        pixels[dest + 1] = Math.round(image.pixels[src + 1] * 0.45);
        pixels[dest + 2] = Math.round(image.pixels[src + 2] * 0.45);
        pixels[dest + 3] = 255;
      } else {
        pixels[dest] = 255;
        pixels[dest + 1] = 255;
        pixels[dest + 2] = 255;
        pixels[dest + 3] = 255;
      }
    }
  }
  return encodePng(width, height, pixels);
}

function readSignature(value) {
  const decoded = decodeDataUrl(value, 'Signature');
  if (decoded.mime !== 'image/png') throw httpError(400, 'Signature must be a PNG image');
  if (!decoded.buffer.length || decoded.buffer.length > MAX_SIGNATURE_BYTES) {
    throw httpError(400, 'Signature image is too large');
  }
  if (!pngHasInk(decoded.buffer)) throw httpError(400, 'Draw a signature before confirming');
  return cropSignature(decoded.buffer).toString('base64');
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

function photosSaved(docket) {
  return !!(docket && docket.photos_saved_at);
}

function pickupState(docket) {
  if (isSigned(docket)) return 'Signed';
  if (photosSaved(docket)) return 'Photos saved, awaiting signature';
  return '';
}

function photoFileName(docketNumber, index) {
  return String(docketNumber || '') + '-' + Number(index) + '.jpg';
}

function photoIndexFromName(name, docketNumber) {
  const prefix = String(docketNumber || '') + '-';
  const text = String(name || '');
  if (!text.startsWith(prefix) || !text.toLowerCase().endsWith('.jpg')) return 0;
  const index = Number(text.slice(prefix.length, -4));
  return Number.isInteger(index) && index >= 1 && index <= 10 ? index : 0;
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
    signed: isSigned(docket),
    photos_saved: photosSaved(docket),
    pickup_state: pickupState(docket),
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
  cropSignature,
  decodePng,
  awaitingPickup,
  isSigned,
  photosSaved,
  pickupState,
  photoFileName,
  photoIndexFromName,
  melbourneStamp,
  publicDevice,
  listDocket,
  detailDocket,
  stripSignature,
  MAX_SIGNATURE_BYTES,
};
