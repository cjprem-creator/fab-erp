// Xero draft invoices for Aston Precision (Australia, AUD, GST 10%).
// Secrets stay encrypted. Callers pass a fetch implementation so tests never hit Xero.
const crypto = require('crypto');

const DEFAULT_PUBLIC_BASE_URL = 'https://app.astonprecision.com';

function publicBaseUrl(base) {
  const env = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (env) return env;
  const given = String(base || '').trim().replace(/\/+$/, '');
  if (given) return given;
  return DEFAULT_PUBLIC_BASE_URL;
}

function redirectUri(base) {
  return publicBaseUrl(base) + '/api/xero/callback';
}

function baseFromRequest(req) {
  if (!req || typeof req.get !== 'function') return '';
  const proto = String(req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  if (!host) return '';
  return proto + '://' + host;
}
const SCOPES = 'offline_access accounting.invoices accounting.payments.read accounting.contacts accounting.settings.read';
const CUSTOM_SCOPES = 'accounting.invoices accounting.payments.read accounting.contacts accounting.settings.read';
const SCOPE_MESSAGE = 'Reconnect to Xero to update permissions';
const TOKEN_URL = 'https://identity.xero.com/connect/token';
const AUTHORIZE_URL = 'https://login.xero.com/identity/connect/authorize';
const CONNECTIONS_URL = 'https://api.xero.com/connections';
const API_ROOT = 'https://api.xero.com/api.xro/2.0';
const APPROVED_MESSAGE = 'Approved in Xero - edits not sent';
const DAY_MS = 24 * 60 * 60 * 1000;

let cachedKey;
let cachedSource;

function tokenKey() {
  const explicit = process.env.XERO_TOKEN_KEY || '';
  const source = explicit || process.env.JWT_SECRET || 'fab-erp-secure-key-change-in-production';
  if (cachedKey && cachedSource === source) return cachedKey;
  cachedSource = source;
  if (/^[0-9a-fA-F]{64}$/.test(explicit)) {
    cachedKey = Buffer.from(explicit, 'hex');
    return cachedKey;
  }
  if (explicit) {
    const decoded = Buffer.from(explicit, 'base64');
    if (decoded.length === 32) {
      cachedKey = decoded;
      return cachedKey;
    }
  }
  cachedKey = crypto.scryptSync(source, 'aprp-xero-v1', 32);
  return cachedKey;
}

function encrypt(plain) {
  const text = String(plain || '');
  if (!text) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', tokenKey(), iv);
  const enc = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
}

function decrypt(payload) {
  const text = String(payload || '');
  if (!text) return '';
  const buf = Buffer.from(text, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', tokenKey(), buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
}

function blankSettings() {
  return {
    mode: '',
    client_id: '',
    client_secret_enc: '',
    auto_send: false,
    sales_account: '200',
    tax_type: 'OUTPUT',
    purchases_account: '',
    purchases_tax_type: 'INPUT',
    tenant_id: '',
    tenant_name: '',
    access_token_enc: '',
    refresh_token_enc: '',
    access_expires_at: '',
    refresh_expires_at: '',
    connected_at: '',
    accounts: [],
    tax_rates: [],
    last_payment_sync_at: '',
    needs_reconnect: false,
    last_error: '',
    oauth_state: '',
    row_version: 1,
  };
}

function asList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value) {
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed : []; } catch (err) { return []; }
  }
  return [];
}

function settingsFromRow(row) {
  const blank = blankSettings();
  if (!row) return blank;
  return {
    mode: row.mode || '',
    client_id: row.client_id || '',
    client_secret_enc: row.client_secret_enc || '',
    auto_send: !!row.auto_send,
    sales_account: row.sales_account || '200',
    tax_type: row.tax_type || 'OUTPUT',
    purchases_account: row.purchases_account || '',
    purchases_tax_type: row.purchases_tax_type || 'INPUT',
    tenant_id: row.tenant_id || '',
    tenant_name: row.tenant_name || '',
    access_token_enc: row.access_token_enc || '',
    refresh_token_enc: row.refresh_token_enc || '',
    access_expires_at: row.access_expires_at || '',
    refresh_expires_at: row.refresh_expires_at || '',
    connected_at: row.connected_at || '',
    accounts: asList(row.accounts),
    tax_rates: asList(row.tax_rates),
    last_payment_sync_at: row.last_payment_sync_at || '',
    needs_reconnect: !!row.needs_reconnect,
    last_error: row.last_error || '',
    oauth_state: row.oauth_state || '',
    row_version: Number(row.row_version) || 1,
  };
}

function rowFromSettings(settings) {
  const row = Object.assign(blankSettings(), settings || {});
  return {
    id: 1,
    mode: row.mode || '',
    client_id: row.client_id || '',
    client_secret_enc: row.client_secret_enc || '',
    auto_send: !!row.auto_send,
    sales_account: row.sales_account || '200',
    tax_type: row.tax_type || 'OUTPUT',
    purchases_account: row.purchases_account || '',
    purchases_tax_type: row.purchases_tax_type || 'INPUT',
    tenant_id: row.tenant_id || '',
    tenant_name: row.tenant_name || '',
    access_token_enc: row.access_token_enc || '',
    refresh_token_enc: row.refresh_token_enc || '',
    access_expires_at: row.access_expires_at || '',
    refresh_expires_at: row.refresh_expires_at || '',
    connected_at: row.connected_at || '',
    accounts: JSON.stringify(row.accounts || []),
    tax_rates: JSON.stringify(row.tax_rates || []),
    last_payment_sync_at: row.last_payment_sync_at || '',
    needs_reconnect: !!row.needs_reconnect,
    last_error: row.last_error || '',
    oauth_state: row.oauth_state || '',
    row_version: Number(row.row_version) || 1,
  };
}

function isConnected(settings) {
  const row = settings || {};
  return !!(row.tenant_id && row.client_id && row.client_secret_enc && !row.needs_reconnect);
}

function publicView(settings, base) {
  const row = Object.assign(blankSettings(), settings || {});
  return {
    mode: row.mode || '',
    client_id: row.client_id || '',
    secret_set: !!row.client_secret_enc,
    auto_send: !!row.auto_send,
    sales_account: row.sales_account || '200',
    tax_type: row.tax_type || 'OUTPUT',
    purchases_account: row.purchases_account || defaultPurchasesAccount(asList(row.accounts)),
    purchases_tax_type: row.purchases_tax_type || 'INPUT',
    tenant_id: row.tenant_id || '',
    tenant_name: row.tenant_name || '',
    connected: isConnected(row),
    needs_reconnect: !!row.needs_reconnect,
    accounts: asList(row.accounts).map(account => ({ code: account.code || '', name: account.name || '', type: account.type || '' })),
    tax_rates: asList(row.tax_rates).map(rate => ({ tax_type: rate.tax_type || '', name: rate.name || '' })),
    redirect_uri: redirectUri(base),
    scopes: SCOPES,
    last_error: row.last_error || '',
    last_payment_sync_at: row.last_payment_sync_at || '',
  };
}

function applySettings(settings, body) {
  const row = Object.assign(blankSettings(), settings || {});
  const input = body || {};
  if (input.client_id != null) row.client_id = String(input.client_id).trim();
  if (input.client_secret) row.client_secret_enc = encrypt(String(input.client_secret));
  if (input.mode === 'custom' || input.mode === 'standard') row.mode = input.mode;
  if (input.sales_account != null) row.sales_account = String(input.sales_account).trim() || '200';
  if (input.tax_type != null) row.tax_type = String(input.tax_type).trim() || 'OUTPUT';
  if (input.purchases_account != null) row.purchases_account = String(input.purchases_account).trim();
  if (input.purchases_tax_type != null) row.purchases_tax_type = String(input.purchases_tax_type).trim() || 'INPUT';
  if (input.auto_send != null) row.auto_send = !!input.auto_send;
  return row;
}

function copyConnection(target, source) {
  ['access_token_enc', 'refresh_token_enc', 'access_expires_at', 'refresh_expires_at', 'needs_reconnect', 'tenant_id', 'tenant_name', 'connected_at', 'last_error', 'last_payment_sync_at', 'oauth_state'].forEach(key => {
    if (source && source[key] !== undefined) target[key] = source[key];
  });
  if (source && source.accounts) target.accounts = source.accounts;
  if (source && source.tax_rates) target.tax_rates = source.tax_rates;
  if (source && source.auto_send) target.auto_send = true;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  if (a.length !== b.length || !a.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function xeroMessage(json, status) {
  const element = json && Array.isArray(json.Elements) ? json.Elements[0] : null;
  const validation = element && Array.isArray(element.ValidationErrors) ? element.ValidationErrors[0] : null;
  const raw = (validation && validation.Message) || (json && (json.Message || json.error_description || json.Detail)) || ('Xero returned ' + status);
  return String(raw).slice(0, 240);
}

class XeroError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status || 500;
    this.code = code || '';
  }
}

function createLimiter(max, windowMs, now, sleep) {
  const stamps = [];
  return {
    async take() {
      for (;;) {
        const t = now();
        while (stamps.length && t - stamps[0] >= windowMs) stamps.shift();
        if (stamps.length < max) {
          stamps.push(now());
          return;
        }
        await sleep(Math.max(0, windowMs - (t - stamps[0])));
      }
    },
  };
}

function createIo(options) {
  const opts = options || {};
  const fetchImpl = opts.fetch || globalThis.fetch;
  const sleep = opts.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const now = opts.now || (() => Date.now());
  const limiter = createLimiter(opts.limit || 60, opts.windowMs || 60000, now, sleep);
  return { fetch: fetchImpl, sleep, now, limiter };
}

async function request(io, url, options) {
  const opts = options || {};
  let last = new XeroError('Xero did not respond', 503);
  for (let attempt = 0; attempt < 4; attempt++) {
    await io.limiter.take();
    const res = await io.fetch(url, {
      method: opts.method || 'GET',
      headers: opts.headers || {},
      body: opts.body,
    });
    if (res.status === 429 || res.status >= 500) {
      const retry = res.headers && res.headers.get ? Number(res.headers.get('retry-after')) : 0;
      const wait = retry > 0 ? retry * 1000 : 500 * (2 ** attempt);
      last = new XeroError('Xero returned ' + res.status, res.status);
      await io.sleep(wait);
      continue;
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (err) { json = null; }
    if (res.status >= 400) {
      const header = res.headers && res.headers.get ? String(res.headers.get('www-authenticate') || '') : '';
      const code = insufficientScope(header, text, json) ? 'insufficient_scope' : (json && json.error ? String(json.error) : '');
      const message = code === 'insufficient_scope' ? SCOPE_MESSAGE : xeroMessage(json, res.status);
      throw new XeroError(message, res.status, code);
    }
    return json;
  }
  throw last;
}

function insufficientScope(header, text, json) {
  if (json && (json.error === 'insufficient_scope' || json.Error === 'insufficient_scope')) return true;
  return /insufficient_scope/i.test(String(header || '') + ' ' + String(text || ''));
}

function noteScopeError(settings, err) {
  if (!settings || !err || err.code !== 'insufficient_scope') return false;
  settings.needs_reconnect = true;
  settings.last_error = SCOPE_MESSAGE;
  return true;
}

function basicAuth(settings) {
  const secret = decrypt(settings.client_secret_enc);
  return 'Basic ' + Buffer.from(settings.client_id + ':' + secret).toString('base64');
}

async function tokenRequest(io, settings, fields) {
  return request(io, TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: basicAuth(settings),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams(fields).toString(),
  });
}

function applyToken(settings, token, now) {
  if (!token || !token.access_token) throw new XeroError('Xero did not return an access token', 502);
  settings.access_token_enc = encrypt(token.access_token);
  if (token.refresh_token) {
    settings.refresh_token_enc = encrypt(token.refresh_token);
    settings.refresh_expires_at = new Date(now() + 60 * DAY_MS).toISOString();
  }
  const expiresIn = Number(token.expires_in) || 1800;
  settings.access_expires_at = new Date(now() + expiresIn * 1000).toISOString();
  settings.needs_reconnect = false;
}

async function prepareAccess(io, settings) {
  if (!settings.client_id || !settings.client_secret_enc) throw new XeroError('Save the Xero client id and secret first', 400);
  if (settings.mode === 'standard' && settings.refresh_expires_at && Date.parse(settings.refresh_expires_at) <= io.now()) {
    settings.needs_reconnect = true;
    settings.last_error = 'Reconnect';
    throw new XeroError('Reconnect', 401, 'reconnect');
  }
  const fresh = settings.access_expires_at && Date.parse(settings.access_expires_at) - 60000 > io.now() && settings.access_token_enc;
  if (fresh) return decrypt(settings.access_token_enc);
  if (settings.mode !== 'custom' && !settings.refresh_token_enc) {
    settings.needs_reconnect = true;
    settings.last_error = 'Reconnect';
    throw new XeroError('Reconnect', 401, 'reconnect');
  }
  try {
    const token = settings.mode === 'custom'
      ? await tokenRequest(io, settings, { grant_type: 'client_credentials', scope: CUSTOM_SCOPES })
      : await tokenRequest(io, settings, { grant_type: 'refresh_token', refresh_token: decrypt(settings.refresh_token_enc) });
    applyToken(settings, token, io.now);
    return token.access_token;
  } catch (err) {
    if (noteScopeError(settings, err)) throw err;
    if (settings.mode === 'standard' && (err.status === 400 || err.status === 401 || err.code === 'invalid_grant')) {
      settings.needs_reconnect = true;
      settings.last_error = 'Reconnect';
    }
    throw err;
  }
}

function apiHeaders(access, tenant, json) {
  const headers = { Authorization: 'Bearer ' + access, Accept: 'application/json' };
  if (tenant) headers['Xero-Tenant-Id'] = tenant;
  if (json) headers['Content-Type'] = 'application/json';
  return headers;
}

async function loadCatalog(io, settings, access) {
  const accounts = await request(io, API_ROOT + '/Accounts', { headers: apiHeaders(access, settings.tenant_id) });
  const rates = await request(io, API_ROOT + '/TaxRates', { headers: apiHeaders(access, settings.tenant_id) });
  settings.accounts = ((accounts && accounts.Accounts) || []).filter(row => row.Status !== 'ARCHIVED').map(row => ({
    code: row.Code || '', name: row.Name || '', type: row.Type || '',
  }));
  settings.tax_rates = ((rates && rates.TaxRates) || []).filter(row => row.Status === 'ACTIVE').map(row => ({
    tax_type: row.TaxType || '', name: row.Name || '',
  }));
  if (!settings.sales_account) settings.sales_account = '200';
  if (!settings.tax_type) settings.tax_type = 'OUTPUT';
  if (!settings.purchases_account) settings.purchases_account = defaultPurchasesAccount(settings.accounts);
  if (!settings.purchases_tax_type) settings.purchases_tax_type = 'INPUT';
}

function defaultPurchasesAccount(accounts) {
  const named = (accounts || []).find(row => String(row.name || '').trim().toLowerCase() === 'material cost' && row.code);
  if (named) return String(named.code);
  return '300';
}

async function finishConnection(io, settings, token) {
  applyToken(settings, token, io.now);
  const access = token.access_token;
  const connections = await request(io, CONNECTIONS_URL, { headers: apiHeaders(access) });
  const org = Array.isArray(connections) ? connections[0] : null;
  if (!org || !org.tenantId) throw new XeroError('Xero did not return an organisation', 400);
  const first = !settings.connected_at;
  settings.tenant_id = org.tenantId;
  settings.tenant_name = org.tenantName || '';
  settings.needs_reconnect = false;
  settings.last_error = '';
  settings.connected_at = settings.connected_at || new Date(io.now()).toISOString();
  if (first) settings.auto_send = true;
  await loadCatalog(io, settings, access);
  return settings;
}

async function connectCustom(io, settings) {
  if (settings.mode !== 'custom') throw new XeroError('Choose Custom Connection before connecting', 400);
  if (!settings.client_id || !settings.client_secret_enc) throw new XeroError('Save the Xero client id and secret first', 400);
  const token = await tokenRequest(io, settings, { grant_type: 'client_credentials', scope: CUSTOM_SCOPES });
  return finishConnection(io, settings, token);
}

function authorizeUrl(settings, state, base) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: settings.client_id || '',
    redirect_uri: redirectUri(base),
    scope: SCOPES,
    state: state || '',
  });
  return AUTHORIZE_URL + '?' + params.toString();
}

function beginStandard(settings, base) {
  if (settings.mode !== 'standard') throw new XeroError('Choose Standard OAuth app before connecting', 400);
  if (!settings.client_id || !settings.client_secret_enc) throw new XeroError('Save the Xero client id and secret first', 400);
  settings.oauth_state = crypto.randomBytes(16).toString('hex');
  return { url: authorizeUrl(settings, settings.oauth_state, base), state: settings.oauth_state };
}

async function exchangeCode(io, settings, code, base) {
  if (!code) throw new XeroError('Xero did not return a code', 400);
  const token = await tokenRequest(io, settings, {
    grant_type: 'authorization_code',
    code: String(code),
    redirect_uri: redirectUri(base),
  });
  settings.oauth_state = '';
  return finishConnection(io, settings, token);
}

async function testConnection(io, settings) {
  const access = await prepareAccess(io, settings);
  const body = await request(io, API_ROOT + '/Organisation', { headers: apiHeaders(access, settings.tenant_id) });
  const org = body && body.Organisations && body.Organisations[0];
  if (org && org.Name) settings.tenant_name = org.Name;
  settings.last_error = '';
  settings.needs_reconnect = false;
  return settings;
}

function dateOnly(value, now) {
  const text = String(value || '').slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return new Date(now()).toISOString().slice(0, 10);
}

function quoteWhere(value) {
  return String(value || '').replace(/"/g, '');
}

function buildInvoice(settings, invoice, contactId, now) {
  const discount = Number(invoice.discount_pct) || 0;
  const lines = invoice.lines && invoice.lines.length ? invoice.lines : [{
    part_number: '', part_name: 'Invoice ' + (invoice.invoice_number || ''), quantity: 1, unit_price: Number(invoice.total) || 0,
  }];
  const payload = {
    Type: 'ACCREC',
    Status: 'DRAFT',
    InvoiceNumber: invoice.invoice_number || '',
    Reference: invoice.customer_po || '',
    Date: dateOnly(invoice.invoice_date, now),
    DueDate: dateOnly(invoice.due_date, now),
    CurrencyCode: 'AUD',
    LineAmountTypes: 'Exclusive',
    Contact: { ContactID: contactId },
    LineItems: lines.map(line => {
      const part = String(line.part_number || '').trim();
      const desc = String(line.part_name || '').trim();
      const description = part && desc ? part + ' - ' + desc : (part || desc || 'Line');
      return {
        Description: description,
        Quantity: Number(line.quantity) || 0,
        UnitAmount: Number(line.unit_price) || 0,
        AccountCode: settings.sales_account || '200',
        TaxType: settings.tax_type || 'OUTPUT',
        DiscountRate: discount,
      };
    }),
  };
  if (invoice.xero_invoice_id) payload.InvoiceID = invoice.xero_invoice_id;
  return payload;
}

function buildBill(settings, bill, contactId, itemCodes, now) {
  const known = new Set((itemCodes || []).map(code => String(code || '').trim().toUpperCase()).filter(Boolean));
  const invoiceNumber = String(bill.supplier_invoice_number || '').trim();
  const payload = {
    Type: 'ACCPAY',
    Status: 'DRAFT',
    InvoiceNumber: invoiceNumber,
    Date: dateOnly(bill.invoice_date, now),
    DueDate: dateOnly(bill.due_date || bill.invoice_date, now),
    CurrencyCode: 'AUD',
    LineAmountTypes: 'Exclusive',
    Contact: { ContactID: contactId },
    LineItems: (bill.lines || []).map(line => {
      const part = String(line.sku || line.part_number || '').trim();
      const desc = String(line.name || line.description || '').trim();
      const description = [part, desc].filter(Boolean).join(' ') || 'Line';
      const item = {
        Description: description,
        Quantity: Number(line.quantity) || 0,
        UnitAmount: Number(line.unit_price) || 0,
        AccountCode: settings.purchases_account || defaultPurchasesAccount(settings.accounts),
        TaxType: settings.purchases_tax_type || 'INPUT',
      };
      if (part && known.has(part.toUpperCase())) item.ItemCode = part;
      return item;
    }),
  };
  if (bill.xero_bill_id) payload.InvoiceID = bill.xero_bill_id;
  return payload;
}

function contactPayload(customer) {
  const lines = String((customer && customer.address) || '').split(/\n/).map(line => line.trim()).filter(Boolean);
  const body = {
    Name: (customer && (customer.name || customer.number)) || 'Customer',
    AccountNumber: (customer && customer.number) || '',
    EmailAddress: (customer && (customer.accounts_email || customer.email)) || '',
  };
  if (lines.length) {
    body.Addresses = [{
      AddressType: 'POBOX',
      AddressLine1: lines[0] || '',
      AddressLine2: lines[1] || '',
      AddressLine3: lines.slice(2).join(', '),
    }];
  }
  return body;
}

async function findContacts(io, settings, access, where) {
  const url = API_ROOT + '/Contacts?where=' + encodeURIComponent(where);
  const body = await request(io, url, { headers: apiHeaders(access, settings.tenant_id) });
  return (body && body.Contacts) || [];
}

async function ensureContact(io, settings, customer, access) {
  const row = customer || {};
  if (row.xero_contact_id) return row.xero_contact_id;
  if (row.number) {
    const byNumber = await findContacts(io, settings, access, 'AccountNumber=="' + quoteWhere(row.number) + '"');
    if (byNumber[0] && byNumber[0].ContactID) return byNumber[0].ContactID;
  }
  if (row.name) {
    const byName = await findContacts(io, settings, access, 'Name=="' + quoteWhere(row.name) + '"');
    const exact = byName.find(item => item.Name === row.name);
    if (exact && exact.ContactID) return exact.ContactID;
  }
  const created = await request(io, API_ROOT + '/Contacts', {
    method: 'POST',
    headers: apiHeaders(access, settings.tenant_id, true),
    body: JSON.stringify({ Contacts: [contactPayload(row)] }),
  });
  const contact = created && created.Contacts && created.Contacts[0];
  if (!contact || !contact.ContactID) throw new XeroError('Xero did not return a contact', 502);
  return contact.ContactID;
}

async function getInvoice(io, settings, access, invoiceId) {
  const body = await request(io, API_ROOT + '/Invoices/' + encodeURIComponent(invoiceId), { headers: apiHeaders(access, settings.tenant_id) });
  return body && body.Invoices && body.Invoices[0];
}

async function findInvoiceByNumber(io, settings, access, number) {
  const where = 'InvoiceNumber=="' + quoteWhere(number) + '"';
  const body = await request(io, API_ROOT + '/Invoices?where=' + encodeURIComponent(where), { headers: apiHeaders(access, settings.tenant_id) });
  return ((body && body.Invoices) || [])[0] || null;
}

function blockedResult(remote, invoice) {
  const status = remote.Status || '';
  return {
    blocked: true,
    xero_invoice_id: remote.InvoiceID || invoice.xero_invoice_id || '',
    xero_contact_id: invoice.xero_contact_id || '',
    xero_status: status,
    last_error: status === 'PAID' ? '' : APPROVED_MESSAGE,
    paid: status === 'PAID',
    paid_at: parsePaidDate(remote.FullyPaidOnDate),
  };
}

async function postInvoice(io, settings, access, payload) {
  const body = await request(io, API_ROOT + '/Invoices', {
    method: 'POST',
    headers: apiHeaders(access, settings.tenant_id, true),
    body: JSON.stringify({ Invoices: [payload] }),
  });
  const created = body && body.Invoices && body.Invoices[0];
  if (!created || !created.InvoiceID) throw new XeroError(xeroMessage(body, 502), 502);
  return created;
}

async function knownItemCodes(io, settings, access, codes) {
  const wanted = [...new Set((codes || []).map(code => String(code || '').trim()).filter(Boolean))];
  if (!wanted.length) return [];
  try {
    const body = await request(io, API_ROOT + '/Items', { headers: apiHeaders(access, settings.tenant_id) });
    const have = new Set(((body && body.Items) || []).map(row => String(row.Code || '').trim().toUpperCase()));
    return wanted.filter(code => have.has(code.toUpperCase()));
  } catch (err) {
    if (err.status === 401 || err.status === 403) return [];
    throw err;
  }
}

async function findBillByNumber(io, settings, access, number) {
  const where = 'Type=="ACCPAY"&&InvoiceNumber=="' + quoteWhere(number) + '"';
  const body = await request(io, API_ROOT + '/Invoices?where=' + encodeURIComponent(where), { headers: apiHeaders(access, settings.tenant_id) });
  return ((body && body.Invoices) || []).find(row => !row.Type || row.Type === 'ACCPAY') || null;
}

async function pushBill(io, settings, bill, supplier, accessToken) {
  const invoiceNumber = String(bill.supplier_invoice_number || '').trim();
  if (!invoiceNumber) throw new XeroError('Enter the supplier invoice number before sending this bill to Xero.', 400);
  const access = accessToken || await prepareAccess(io, settings);
  let remote = null;
  if (bill.xero_bill_id) remote = await getInvoice(io, settings, access, bill.xero_bill_id);
  if (remote && (remote.Status === 'AUTHORISED' || remote.Status === 'PAID' || remote.Status === 'VOIDED')) {
    return blockedResult(remote, { xero_invoice_id: bill.xero_bill_id, xero_contact_id: supplier && supplier.xero_contact_id });
  }
  const contactId = await ensureContact(io, settings, supplier || {}, access);
  const codes = await knownItemCodes(io, settings, access, (bill.lines || []).map(line => line.sku || line.part_number));
  const payload = buildBill(settings, bill, contactId, codes, io.now);
  let created;
  try {
    created = await postInvoice(io, settings, access, payload);
  } catch (err) {
    if (!/unique|already exists/i.test(err.message || '')) throw err;
    const existing = await findBillByNumber(io, settings, access, invoiceNumber);
    if (existing && (existing.Status === 'AUTHORISED' || existing.Status === 'PAID' || existing.Status === 'VOIDED')) {
      return blockedResult(existing, { xero_invoice_id: existing.InvoiceID, xero_contact_id: contactId });
    }
    if (!existing) throw err;
    payload.InvoiceID = existing.InvoiceID;
    created = await postInvoice(io, settings, access, payload);
  }
  return {
    blocked: false,
    xero_bill_id: created.InvoiceID,
    xero_contact_id: contactId,
    xero_status: created.Status || 'DRAFT',
    last_synced_at: new Date(io.now()).toISOString(),
    last_error: '',
    paid: false,
  };
}

async function pushInvoice(io, settings, invoice, customer, accessToken) {
  const access = accessToken || await prepareAccess(io, settings);
  let remote = null;
  if (invoice.xero_invoice_id) remote = await getInvoice(io, settings, access, invoice.xero_invoice_id);
  if (remote && (remote.Status === 'AUTHORISED' || remote.Status === 'PAID' || remote.Status === 'VOIDED')) return blockedResult(remote, invoice);
  const contactId = await ensureContact(io, settings, customer || {}, access);
  const payload = buildInvoice(settings, invoice, contactId, io.now);
  let created;
  try {
    created = await postInvoice(io, settings, access, payload);
  } catch (err) {
    if (!/unique|already exists/i.test(err.message || '') || !invoice.invoice_number) throw err;
    const existing = await findInvoiceByNumber(io, settings, access, invoice.invoice_number);
    if (existing && (existing.Status === 'AUTHORISED' || existing.Status === 'PAID' || existing.Status === 'VOIDED')) return blockedResult(existing, invoice);
    if (!existing) throw err;
    payload.InvoiceID = existing.InvoiceID;
    created = await postInvoice(io, settings, access, payload);
  }
  return {
    blocked: false,
    xero_invoice_id: created.InvoiceID,
    xero_contact_id: contactId,
    xero_status: created.Status || 'DRAFT',
    last_synced_at: new Date(io.now()).toISOString(),
    last_error: '',
    paid: false,
  };
}

function xeroDateTimeLiteral(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'DateTime(2000,1,1)';
  return 'DateTime(' + date.getUTCFullYear() + ',' + (date.getUTCMonth() + 1) + ',' + date.getUTCDate() + ',' + date.getUTCHours() + ',' + date.getUTCMinutes() + ',' + date.getUTCSeconds() + ')';
}

function parsePaidDate(value) {
  if (!value) return '';
  const match = /\/Date\((-?\d+)/.exec(String(value));
  const date = match ? new Date(Number(match[1])) : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

async function syncPayments(io, settings, accessToken) {
  const access = accessToken || await prepareAccess(io, settings);
  const since = settings.last_payment_sync_at || settings.connected_at || '2000-01-01T00:00:00.000Z';
  const sinceLiteral = xeroDateTimeLiteral(since);
  const invoiceWhere = 'Type=="ACCREC"&&UpdatedDateUTC>=' + sinceLiteral;
  const paymentWhere = 'PaymentType=="ACCRECPAYMENT"&&Status=="AUTHORISED"&&UpdatedDateUTC>=' + sinceLiteral;
  const billWhere = 'Type=="ACCPAY"&&UpdatedDateUTC>=' + sinceLiteral;
  const billPayWhere = 'PaymentType=="ACCPAYPAYMENT"&&Status=="AUTHORISED"&&UpdatedDateUTC>=' + sinceLiteral;
  let invoices;
  let payments;
  let bills;
  let billPayments;
  try {
    invoices = await request(io, API_ROOT + '/Invoices?where=' + encodeURIComponent(invoiceWhere), { headers: apiHeaders(access, settings.tenant_id) });
    payments = await request(io, API_ROOT + '/Payments?where=' + encodeURIComponent(paymentWhere), { headers: apiHeaders(access, settings.tenant_id) });
    bills = await request(io, API_ROOT + '/Invoices?where=' + encodeURIComponent(billWhere), { headers: apiHeaders(access, settings.tenant_id) });
    billPayments = await request(io, API_ROOT + '/Payments?where=' + encodeURIComponent(billPayWhere), { headers: apiHeaders(access, settings.tenant_id) });
  } catch (err) {
    noteScopeError(settings, err);
    throw err;
  }
  const paidOn = new Map();
  ((payments && payments.Payments) || []).concat((billPayments && billPayments.Payments) || []).forEach(payment => {
    const invoiceId = payment.Invoice && payment.Invoice.InvoiceID;
    if (!invoiceId) return;
    const date = parsePaidDate(payment.Date);
    if (date && (!paidOn.has(invoiceId) || date > paidOn.get(invoiceId))) paidOn.set(invoiceId, date);
  });
  const rows = ((invoices && invoices.Invoices) || []).concat((bills && bills.Invoices) || []).map(row => {
    const copy = Object.assign({}, row);
    if (!copy.FullyPaidOnDate && paidOn.has(copy.InvoiceID)) copy.FullyPaidOnDate = paidOn.get(copy.InvoiceID);
    return copy;
  });
  settings.last_payment_sync_at = new Date(io.now()).toISOString();
  return rows;
}

function applyRemoteInvoices(invoices, remote, now) {
  const byId = new Map();
  const byNumber = new Map();
  (remote || []).filter(row => !row.Type || row.Type === 'ACCREC').forEach(row => {
    if (row.InvoiceID) byId.set(row.InvoiceID, row);
    if (row.InvoiceNumber) byNumber.set(row.InvoiceNumber, row);
  });
  const paidIds = [];
  (invoices || []).forEach(invoice => {
    const found = (invoice.xero_invoice_id && byId.get(invoice.xero_invoice_id)) || byNumber.get(invoice.invoice_number);
    if (!found || !found.Status) return;
    invoice.xero_status = found.Status;
    if (found.InvoiceID) invoice.xero_invoice_id = found.InvoiceID;
    if (found.Status === 'PAID') {
      invoice.last_error = '';
      if (invoice.status !== 'paid') {
        invoice.status = 'paid';
        invoice.paid_at = parsePaidDate(found.FullyPaidOnDate) || new Date(now()).toISOString().slice(0, 10);
        paidIds.push(invoice.id);
      }
    } else if (found.Status === 'AUTHORISED' || found.Status === 'DRAFT') {
      invoice.last_error = '';
    }
  });
  return paidIds;
}

function applyRemoteBills(bills, remote, now) {
  const byId = new Map();
  const byNumber = new Map();
  (remote || []).filter(row => row.Type === 'ACCPAY').forEach(row => {
    if (row.InvoiceID) byId.set(row.InvoiceID, row);
    if (row.InvoiceNumber) byNumber.set(row.InvoiceNumber, row);
  });
  const paidIds = [];
  (bills || []).forEach(bill => {
    const found = (bill.xero_bill_id && byId.get(bill.xero_bill_id)) || byNumber.get(bill.supplier_invoice_number);
    if (!found || !found.Status) return;
    bill.xero_status = found.Status;
    if (found.InvoiceID) bill.xero_bill_id = found.InvoiceID;
    if (found.Status === 'PAID') {
      bill.last_error = '';
      bill.amount_paid = found.AmountPaid != null ? Number(found.AmountPaid) : (Number(bill.total) || 0);
      if (bill.status !== 'paid') {
        bill.status = 'paid';
        bill.paid_at = parsePaidDate(found.FullyPaidOnDate) || new Date(now()).toISOString().slice(0, 10);
        paidIds.push(bill.id);
      }
    } else if (found.Status === 'AUTHORISED' || found.Status === 'DRAFT') {
      bill.last_error = '';
    }
  });
  return paidIds;
}

function markForSync(settings, invoice, force) {
  if (!invoice) return null;
  const status = invoice.xero_status || '';
  const approved = status === 'AUTHORISED' || status === 'PAID';
  if (!force && approved) {
    invoice.last_error = APPROVED_MESSAGE;
    return null;
  }
  const linked = !!invoice.xero_invoice_id;
  const wants = !!force || (linked && !approved) || (!linked && !!(settings && settings.auto_send));
  if (!wants) return null;
  if (!isConnected(settings)) {
    invoice.last_error = settings && settings.needs_reconnect ? 'Reconnect' : 'Xero is not connected';
    if (!status || status === 'PENDING') invoice.xero_status = 'ERROR';
    return null;
  }
  invoice.xero_status = 'PENDING';
  invoice.last_error = '';
  return invoice.id;
}

function xeroLabel(invoice) {
  const row = invoice || {};
  if (row.last_error && row.xero_status !== 'AUTHORISED' && row.xero_status !== 'PAID' && row.xero_status !== 'DRAFT') return 'Error';
  if (row.xero_status === 'PAID') return 'Paid';
  if (row.xero_status === 'AUTHORISED') return 'Approved';
  if (row.xero_status === 'DRAFT') return 'Draft in Xero';
  if (row.xero_status === 'PENDING') return 'Sending';
  if (row.last_error) return 'Error';
  return 'Not sent';
}

module.exports = {
  DEFAULT_PUBLIC_BASE_URL,
  publicBaseUrl,
  redirectUri,
  baseFromRequest,
  SCOPES,
  CUSTOM_SCOPES,
  SCOPE_MESSAGE,
  APPROVED_MESSAGE,
  XeroError,
  encrypt,
  decrypt,
  blankSettings,
  settingsFromRow,
  rowFromSettings,
  publicView,
  applySettings,
  copyConnection,
  clone,
  safeEqual,
  isConnected,
  createLimiter,
  createIo,
  prepareAccess,
  connectCustom,
  authorizeUrl,
  beginStandard,
  exchangeCode,
  testConnection,
  buildInvoice,
  buildBill,
  defaultPurchasesAccount,
  pushInvoice,
  pushBill,
  syncPayments,
  applyRemoteInvoices,
  applyRemoteBills,
  markForSync,
  xeroLabel,
  parsePaidDate,
};
