// Google Drive proof-of-delivery uploads. Refresh tokens stay encrypted.
const crypto = require('crypto');
const xero = require('./xero');

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_URL = 'https://www.googleapis.com/drive/v3';
const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_NAME = 'Proof of Delivery';

function publicBaseUrl() {
  return xero.publicBaseUrl();
}

function redirectUri() {
  return publicBaseUrl() + '/api/google-drive/callback';
}

function clientId() {
  return String(process.env.GOOGLE_DRIVE_CLIENT_ID || '').trim();
}

function clientSecret() {
  return String(process.env.GOOGLE_DRIVE_CLIENT_SECRET || '').trim();
}

function configured() {
  return !!(clientId() && clientSecret());
}

function createIo(overrides) {
  return Object.assign({
    fetch: (...args) => fetch(...args),
  }, overrides || {});
}

function publicView(settings) {
  const row = settings || {};
  return {
    configured: configured(),
    connected: !!row.refresh_token_enc,
    folder_url: row.folder_url || '',
    folder_name: FOLDER_NAME,
    redirect_uri: redirectUri(),
    scope: SCOPE,
    last_error: row.last_error || '',
    connected_at: row.connected_at || '',
  };
}

function beginConnect(settings) {
  if (!configured()) {
    const err = new Error('Set GOOGLE_DRIVE_CLIENT_ID and GOOGLE_DRIVE_CLIENT_SECRET before connecting Google Drive.');
    err.status = 400;
    throw err;
  }
  const state = crypto.randomBytes(16).toString('hex');
  settings.oauth_state = state;
  const params = new URLSearchParams({
    client_id: clientId(),
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  return { url: AUTH_URL + '?' + params.toString(), state };
}

async function tokenRequest(io, body) {
  const res = await io.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error_description || data.error || 'Google Drive token request failed');
    err.status = 400;
    throw err;
  }
  return data;
}

async function exchangeCode(io, settings, code) {
  const token = await tokenRequest(io, {
    code,
    client_id: clientId(),
    client_secret: clientSecret(),
    redirect_uri: redirectUri(),
    grant_type: 'authorization_code',
  });
  if (token.refresh_token) settings.refresh_token_enc = xero.encrypt(token.refresh_token);
  if (!settings.refresh_token_enc) {
    const err = new Error('Google Drive did not return a refresh token. Reconnect and grant offline access.');
    err.status = 400;
    throw err;
  }
  settings.connected_at = new Date().toISOString();
  settings.last_error = '';
  settings.oauth_state = '';
  return token.access_token;
}

async function accessToken(io, settings) {
  if (!settings.refresh_token_enc) {
    const err = new Error('Google Drive is not connected');
    err.status = 400;
    throw err;
  }
  const token = await tokenRequest(io, {
    refresh_token: xero.decrypt(settings.refresh_token_enc),
    client_id: clientId(),
    client_secret: clientSecret(),
    grant_type: 'refresh_token',
  });
  return token.access_token;
}

async function driveJson(io, access, url, options) {
  const res = await io.fetch(url, Object.assign({
    headers: { Authorization: 'Bearer ' + access },
  }, options || {}));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error((data.error && data.error.message) || 'Google Drive request failed');
    err.status = 502;
    throw err;
  }
  return data;
}

async function ensureFolder(io, settings, access) {
  if (settings.folder_id) return settings.folder_id;
  const created = await driveJson(io, access, DRIVE_URL + '/files', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
  });
  settings.folder_id = created.id;
  settings.folder_url = 'https://drive.google.com/drive/folders/' + created.id;
  return created.id;
}

function driveQueryValue(value) {
  return String(value || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function findNamedFile(io, settings, filename) {
  const access = await accessToken(io, settings);
  const folderId = await ensureFolder(io, settings, access);
  const q = "name = '" + driveQueryValue(filename) + "' and '" + driveQueryValue(folderId) + "' in parents and trashed = false";
  const data = await driveJson(io, access, DRIVE_URL + '/files?q=' + encodeURIComponent(q) + '&fields=files(id,name)&spaces=drive&pageSize=10');
  return (data.files || [])[0] || null;
}

function photoIndexFromName(name, docketNumber) {
  const prefix = String(docketNumber || '') + '-';
  const text = String(name || '');
  if (!text.startsWith(prefix) || !/\.jpe?g$/i.test(text)) return 0;
  const index = Number(text.slice(prefix.length).replace(/\.jpe?g$/i, ''));
  return Number.isInteger(index) && index >= 1 && index <= 10 ? index : 0;
}

function photosSearchUrl(docketNumber) {
  const number = String(docketNumber || '').trim();
  if (!number) return '';
  return 'https://drive.google.com/drive/search?q=' + encodeURIComponent(number);
}

async function listDocketPhotos(io, settings, docketNumber) {
  const number = String(docketNumber || '').trim();
  if (!number || !settings || !settings.refresh_token_enc || !settings.folder_id) return [];
  const access = await accessToken(io, settings);
  const folderId = settings.folder_id;
  const q = "name contains '" + driveQueryValue(number + '-') + "' and '" + driveQueryValue(folderId) + "' in parents and trashed = false";
  const data = await driveJson(io, access, DRIVE_URL + '/files?q=' + encodeURIComponent(q) + '&fields=files(id,name)&spaces=drive&pageSize=20');
  return (data.files || []).map(file => {
    const index = photoIndexFromName(file.name, number);
    return index ? { id: file.id, name: file.name, index } : null;
  }).filter(Boolean).sort((a, b) => a.index - b.index);
}

async function downloadFile(io, settings, fileId) {
  const access = await accessToken(io, settings);
  const res = await io.fetch(DRIVE_URL + '/files/' + encodeURIComponent(fileId) + '?alt=media', {
    headers: { Authorization: 'Bearer ' + access },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error((data.error && data.error.message) || 'Google Drive request failed');
    err.status = 502;
    throw err;
  }
  const mime = (res.headers && typeof res.headers.get === 'function' && res.headers.get('content-type')) || 'image/jpeg';
  let buffer;
  if (typeof res.arrayBuffer === 'function') buffer = Buffer.from(await res.arrayBuffer());
  else if (typeof res.buffer === 'function') buffer = Buffer.from(await res.buffer());
  else buffer = Buffer.from([]);
  return { mime, buffer };
}

async function trashFile(io, settings, fileId) {
  const access = await accessToken(io, settings);
  return driveJson(io, access, DRIVE_URL + '/files/' + encodeURIComponent(fileId), {
    method: 'PATCH',
    headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
}

async function trashDocketPhotos(io, settings, docketNumber) {
  const number = String(docketNumber || '').trim();
  const failed = [];
  const trashed = [];
  if (!number) return { trashed, failed };
  let files = [];
  try {
    files = await listDocketPhotos(io, settings, number);
  } catch (err) {
    failed.push({ name: number + '-*.jpg', error: (err && err.message) || 'Google Drive request failed' });
    return { trashed, failed };
  }
  for (const file of files) {
    try {
      await trashFile(io, settings, file.id);
      trashed.push(file.name);
    } catch (err) {
      failed.push({ name: file.name, error: (err && err.message) || 'Google Drive request failed' });
    }
  }
  return { trashed, failed };
}

async function uploadPhoto(io, settings, filename, jpeg) {
  const existing = await findNamedFile(io, settings, filename);
  if (existing) {
    return {
      id: existing.id,
      url: existing.webViewLink || ('https://drive.google.com/file/d/' + existing.id + '/view'),
      existed: true,
    };
  }
  const access = await accessToken(io, settings);
  const folderId = await ensureFolder(io, settings, access);
  const boundary = 'faberx' + crypto.randomBytes(8).toString('hex');
  const meta = JSON.stringify({ name: filename, parents: [folderId] });
  const body = Buffer.concat([
    Buffer.from('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + meta + '\r\n'),
    Buffer.from('--' + boundary + '\r\nContent-Type: image/jpeg\r\n\r\n'),
    jpeg,
    Buffer.from('\r\n--' + boundary + '--'),
  ]);
  const created = await driveJson(io, access, UPLOAD_URL + '?uploadType=multipart&fields=id,webViewLink,webContentLink', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'multipart/related; boundary=' + boundary },
    body,
  });
  return {
    id: created.id,
    url: created.webViewLink || ('https://drive.google.com/file/d/' + created.id + '/view'),
    existed: false,
  };
}

module.exports = {
  SCOPE,
  FOLDER_NAME,
  publicBaseUrl,
  redirectUri,
  configured,
  createIo,
  publicView,
  beginConnect,
  exchangeCode,
  accessToken,
  ensureFolder,
  findNamedFile,
  uploadPhoto,
  photoIndexFromName,
  photosSearchUrl,
  listDocketPhotos,
  downloadFile,
  trashFile,
  trashDocketPhotos,
};
