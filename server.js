const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const path = require('path');
const zlib = require('zlib');
const DxfParser = require('dxf-parser');
const records = require('./lib/records');
const documentLines = require('./lib/document-lines');
const pdf = require('./lib/pdf');
const deliveryTerms = require('./lib/delivery-terms');
const companyLib = require('./lib/company');
const fulfilment = require('./lib/fulfilment');
const store = require('./lib/persist');
const { applySearch } = require('./lib/search');
const { normalizeCustomer, customerFieldErrors, customerNumberError, storedCustomerNumber } = require('./public/customer-validation');
const xero = require('./lib/xero');
const backup = require('./lib/backup');
const access = require('./lib/access');
const receiving = require('./lib/receiving');
const floor = require('./lib/floor');
const deletes = require('./lib/deletes');
const attendance = require('./lib/attendance');
const pickup = require('./lib/pickup');
const googleDrive = require('./lib/google-drive');
const clockSessions = new Map();

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'fab-erp-secure-key-change-in-production';

async function initDB() {
  if (process.env.NODE_ENV === 'test' && process.env.RESET_DB === '1') {
    await store.resetSchema();
  }
  await store.migrate();
  await store.withData(async data => {
    records.ensureShape(data);
    ensureAdminUser(data);
    const empty = !data.parts.length && !data.customers.length && !data.stock.length && !data.quotes.length && !data.orders.length;
    if (empty) records.ensureExample(data);
    else records.ensureRates(data);
    attendance.ensureAttendance(data);
  });
}

const ready = initDB();

app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

if (process.env.NODE_ENV !== 'test') {
  // Login is the brute-force target. The app itself fires several calls per screen,
  // so the general cap stays high enough that one person quoting all day is not locked out.
  app.use('/api/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }));
  app.use('/api/clock/signin', rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }));
  app.use('/api/pickup/signin', rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }));
  app.use('/api/me/password', rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }));
  app.use('/api/', rateLimit({ windowMs: 15 * 60 * 1000, max: 5000 }));
}

const dxfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (path.extname(file.originalname).toLowerCase() === '.dxf') cb(null, true);
    else cb(new Error('Only DXF files allowed'));
  }
});

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (companyLib.allowedLogoMime(file.mimetype)) cb(null, true);
    else cb(new Error('Logo must be a PNG, JPEG, WebP or GIF image.'));
  }
});

function pwdStamp(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString();
}

// Only the first boot, when nobody exists yet, gets the default admin login.
// An admin password that was changed is left as it is.
function ensureAdminUser(data) {
  if (data.users && data.users.length) return false;
  data.users = [{
    id: 1, username: 'admin', password: bcrypt.hashSync('admin123', 10), role: 'admin', password_changed_at: null,
    full_name: 'Admin', email: '', active: true, token_version: 1, created_at: new Date().toISOString(),
  }];
  return true;
}

const authenticate = async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
  try {
    const found = await store.query('SELECT role, active, password_changed_at, token_version, full_name, username, permissions FROM users WHERE id = $1', [req.user.id]);
    const account = found.rows[0];
    if (!account || account.active === false || pwdStamp(account.password_changed_at) !== pwdStamp(req.user.pwd)) {
      return res.status(401).json({ error: 'Invalid token' });
    }
    if (req.user.tv != null && Number(req.user.tv) !== Number(account.token_version || 1)) {
      return res.status(401).json({ error: 'Invalid token' });
    }
    req.user.role = account.role || 'admin';
    req.user.full_name = account.full_name || '';
    req.user.username = account.username;
    req.user.permissions = account.permissions && typeof account.permissions === 'object' ? account.permissions : null;
    req.user.access = access.publicAccess(req.user);
    if (req.user.kiosk) return res.status(401).json({ error: 'Invalid token' });
    if (!access.allowed(req.user, req.method, req.originalUrl || req.path)) {
      return res.status(403).json({ error: 'You do not have access to that.' });
    }
    if (!req.user.access.see_prices) {
      const sendJson = res.json.bind(res);
      res.json = (body) => sendJson(access.stripSensitive(body));
    }
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
};

const xeroIo = xero.createIo({});
let driveIo = googleDrive.createIo({});
let xeroChain = Promise.resolve();

function xeroExclusive(fn) {
  const run = xeroChain.then(fn, fn);
  xeroChain = run.then(() => {}, () => {});
  return run;
}

function queueXeroInvoice(id) {
  if (!id || process.env.NODE_ENV === 'test') return;
  setImmediate(() => {
    xeroExclusive(() => runXeroInvoice(id)).catch(err => {
      console.error('Xero invoice sync failed', id, err && err.message);
    });
  });
}

async function runXeroInvoice(id) {
  let job = null;
  await store.withData(async data => {
    const invoice = (data.invoices || []).find(row => row.id === id);
    if (!invoice) return;
    const customer = (data.customers || []).find(row => row.id === invoice.customer_id) || {};
    job = { settings: xero.clone(data.xero), invoice: xero.clone(invoice), customer: xero.clone(customer) };
  });
  if (!job) return;
  try {
    const access = await xero.prepareAccess(xeroIo, job.settings);
    await store.withData(async data => { xero.copyConnection(data.xero, job.settings); });
    const result = await xero.pushInvoice(xeroIo, job.settings, job.invoice, job.customer, access);
    await store.withData(async data => {
      xero.copyConnection(data.xero, job.settings);
      const invoice = (data.invoices || []).find(row => row.id === id);
      if (!invoice) return;
      invoice.xero_invoice_id = result.xero_invoice_id || invoice.xero_invoice_id || '';
      invoice.xero_contact_id = result.xero_contact_id || invoice.xero_contact_id || '';
      invoice.xero_status = result.xero_status || '';
      invoice.last_error = result.last_error || '';
      if (result.last_synced_at) invoice.last_synced_at = result.last_synced_at;
      const customer = (data.customers || []).find(row => row.id === invoice.customer_id);
      if (customer && result.xero_contact_id) customer.xero_contact_id = result.xero_contact_id;
      if (result.paid && invoice.status !== 'paid') {
        invoice.status = 'paid';
        invoice.paid_at = result.paid_at || new Date().toISOString().slice(0, 10);
        const order = invoice.order_id && (data.orders || []).find(row => row.id === invoice.order_id);
        if (order) fulfilment.rollupOrder(data, order);
      }
    });
  } catch (err) {
    try {
      await store.withData(async data => {
        xero.copyConnection(data.xero, job.settings);
        const invoice = (data.invoices || []).find(row => row.id === id);
        if (!invoice) return;
        invoice.last_error = err && err.code === 'insufficient_scope' ? xero.SCOPE_MESSAGE : (err && err.code === 'reconnect' ? 'Reconnect' : ((err && err.message) || 'Xero sync failed'));
        if (err && err.code === 'insufficient_scope') {
          data.xero.needs_reconnect = true;
          data.xero.last_error = xero.SCOPE_MESSAGE;
        }
        if (invoice.xero_status !== 'AUTHORISED' && invoice.xero_status !== 'PAID') invoice.xero_status = 'ERROR';
      });
    } catch (saveErr) {
      console.error('Xero error could not be saved', id);
    }
    throw err;
  }
}

async function pollXeroPayments() {
  try {
    return await xeroExclusive(async () => {
      let job = null;
      await store.withData(async data => {
        if (!xero.isConnected(data.xero)) return;
        job = { settings: xero.clone(data.xero) };
      });
      if (!job) return { updated: 0 };
      const access = await xero.prepareAccess(xeroIo, job.settings);
      await store.withData(async data => { xero.copyConnection(data.xero, job.settings); });
      const remote = await xero.syncPayments(xeroIo, job.settings, access);
      let updated = 0;
      await store.withData(async data => {
        xero.copyConnection(data.xero, job.settings);
        const paid = xero.applyRemoteInvoices(data.invoices || [], remote, () => Date.now());
        const paidBills = xero.applyRemoteBills(data.supplier_bills || [], remote, () => Date.now());
        updated = paid.length + paidBills.length;
        paid.forEach(invoiceId => {
          const invoice = (data.invoices || []).find(row => row.id === invoiceId);
          const order = invoice && invoice.order_id && (data.orders || []).find(row => row.id === invoice.order_id);
          if (order) fulfilment.rollupOrder(data, order);
        });
      });
      return { updated };
    });
  } catch (err) {
    console.error('Xero payment sync failed', err && err.message);
    try {
      await store.withData(async data => {
        if (err && err.code === 'insufficient_scope') {
          data.xero.needs_reconnect = true;
          data.xero.last_error = xero.SCOPE_MESSAGE;
        } else if (err && (err.code === 'reconnect' || err.code === 'invalid_grant')) {
          data.xero.needs_reconnect = true;
          data.xero.last_error = 'Reconnect';
        }
      });
    } catch (saveErr) { /* the next poll can try again */ }
    return { updated: 0, error: err && err.message };
  }
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}

const DELETE_PAGE = {
  customer: 'customers', supplier: 'suppliers', part: 'parts', quote: 'quotes', order: 'orders',
  works_order: 'works', delivery_docket: 'dockets', invoice: 'invoices', stock: 'stock',
  purchase_order: 'procurement', goods_receipt: 'procurement', supplier_bill: 'bills',
  manufacturing_order: 'production',
};

function deleteBusinessRecord(type) {
  return async (req, res) => {
    const page = DELETE_PAGE[type];
    if (!req.user || !page || !access.allowed(req.user, 'DELETE', req.originalUrl || req.path)) {
      return res.status(403).json({ error: 'You do not have access to that.' });
    }
    await withDb(res, async data => {
      deletes.remove(data, type, req.params.id);
      res.json({ deleted: true });
    });
  };
}

function sendError(res, err) {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  const body = { error: status >= 500 ? 'Request failed' : err.message };
  if (err.order_id) body.order_id = err.order_id;
  if (err.order_number) body.order_number = err.order_number;
  if (err.confirm) body.confirm = true;
  if (err.needs_finish) body.needs_finish = true;
  if (Array.isArray(err.unfinished)) body.unfinished = err.unfinished;
  if (err.allowed != null) body.allowed = err.allowed;
  if (err.order_item_id) body.order_item_id = err.order_item_id;
  if (Array.isArray(err.linked)) body.linked = err.linked;
  res.status(status).json(body);
}

function decorateAudit(payload, names) {
  const apply = row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return;
    if (row.created_by == null && row.updated_by == null) return;
    if (!row.created_by_name) row.created_by_name = names.get(row.created_by) || '';
    if (!row.updated_by_name) row.updated_by_name = names.get(row.updated_by) || '';
  };
  if (Array.isArray(payload)) payload.forEach(apply);
  else apply(payload);
  return payload;
}

async function withDb(res, fn) {
  let payload;
  let statusCode = 200;
  let names = new Map();
  const sendJson = res.json.bind(res);
  const sendStatus = res.status.bind(res);
  res.json = (body) => { payload = body; return res; };
  res.status = (code) => { statusCode = code; return res; };
  const restore = () => { res.json = sendJson; res.status = sendStatus; };
  try {
    const method = res.req && res.req.method;
    if (method === 'GET' || method === 'HEAD') {
      await store.withRead(async data => {
        names = new Map((data.users || []).map(user => [user.id, user.full_name || user.username || '']));
        await fn(data, null);
      }, data => { records.ensureShape(data); attendance.ensureAttendance(data); });
    } else {
      await store.withData(async (data, client) => {
        records.ensureShape(data);
        attendance.ensureAttendance(data);
        attendance.applyRules(data, attendanceNow());
        data._actor = res.req && res.req.user ? res.req.user.id : null;
        names = new Map((data.users || []).map(user => [user.id, user.full_name || user.username || '']));
        await fn(data, client);
      });
    }
    restore();
    if (payload !== undefined) sendStatus(statusCode).json(decorateAudit(payload, names));
  } catch (err) {
    restore();
    if (!res.headersSent) sendError(res, err);
  }
}

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body || {};
  const data = await store.loadState();
  const user = findLoginUser(data, username);
  const failed = loginFailure(user, password);
  if (failed) return res.status(failed.status).json({ error: failed.error });
  await markLogin(user);
  res.json({ token: issueSessionToken(user, null, '8h'), user: publicUser(user) });
});

async function kioskSignIn(req, res, kind) {
  const { username, password } = req.body || {};
  const data = await store.loadState();
  const user = findLoginUser(data, username);
  const failed = loginFailure(user, password);
  if (failed) return res.status(failed.status).json({ error: failed.error });
  if (!kioskRoleAllowed(user.role || 'admin', kind)) {
    return res.status(403).json({ error: kind === 'clock' ? 'This account cannot sign in to the time clock.' : 'This account cannot sign in to pickup.' });
  }
  await markLogin(user);
  const body = { token: issueSessionToken(user, { kiosk: kind }), user: publicUser(user) };
  if (kind === 'pickup') body.drive_connected = !!(data.google_drive && data.google_drive.refresh_token_enc);
  res.json(body);
}

app.post('/api/clock/signin', (req, res) => kioskSignIn(req, res, 'clock').catch(err => sendError(res, err)));
app.post('/api/pickup/signin', (req, res) => kioskSignIn(req, res, 'pickup').catch(err => sendError(res, err)));

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    full_name: user.full_name || '',
    email: user.email || '',
    role: user.role || 'admin',
    role_label: access.roleLabel(user.role || 'admin'),
    active: user.active !== false,
    created_at: user.created_at || null,
    updated_at: user.updated_at || null,
    last_login: user.last_login || null,
    created_by_name: user.created_by_name || '',
    updated_by_name: user.updated_by_name || '',
    permissions: user.permissions && typeof user.permissions === 'object' ? user.permissions : null,
    access: access.publicAccess(user),
  };
}

function guardLastAdmin(data, user, body) {
  if (!user || user.role !== 'admin' || user.active === false) return;
  const nextRole = body.role != null ? body.role : user.role;
  const nextActive = body.active != null ? body.active !== false : user.active !== false;
  if (nextRole === 'admin' && nextActive) return;
  const others = (data.users || []).filter(row => row.id !== user.id && row.role === 'admin' && row.active !== false);
  if (!others.length) throw records.httpError(400, 'There must be at least one active Admin.');
}

function normalRole(value) {
  const role = String(value || '').toLowerCase();
  if (role !== 'admin' && role !== 'office' && role !== 'workshop' && role !== 'clock' && role !== 'pickup') {
    throw records.httpError(400, 'Choose Admin, Office, Workshop, Clock or Pickup.');
  }
  return role;
}

function findLoginUser(data, username) {
  return (data.users || []).find(row => String(row.username || '').toLowerCase() === String(username || '').toLowerCase());
}

function loginFailure(user, password) {
  if (!user || user.active === false || !bcrypt.compareSync(password || '', user.password)) {
    return { status: 401, error: user && user.active === false ? 'This account is deactivated.' : 'Invalid credentials' };
  }
  return null;
}

function issueSessionToken(user, extra, expiresIn) {
  const payload = {
    id: user.id, username: user.username, role: user.role, full_name: user.full_name || '',
    pwd: pwdStamp(user.password_changed_at), tv: Number(user.token_version) || 1,
  };
  if (extra) Object.assign(payload, extra);
  return expiresIn ? jwt.sign(payload, JWT_SECRET, { expiresIn }) : jwt.sign(payload, JWT_SECRET);
}

async function markLogin(user) {
  user.last_login = new Date().toISOString();
  await store.query('UPDATE users SET last_login = now() WHERE id = $1', [user.id]);
}

async function loadAccount(id) {
  const found = await store.query('SELECT role, active, password_changed_at, token_version, full_name, username, permissions FROM users WHERE id = $1', [id]);
  return found.rows[0] || null;
}

function accountRevoked(account, payload) {
  if (!account || account.active === false || pwdStamp(account.password_changed_at) !== pwdStamp(payload.pwd)) return true;
  if (payload.tv != null && Number(payload.tv) !== Number(account.token_version || 1)) return true;
  return false;
}

function kioskRoleAllowed(role, kind) {
  return role === 'admin' || role === kind;
}

app.get('/api/dashboard', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const today = floor.melbourneDate(new Date());
    const works = (data.works_orders || []).map(row => {
      const customer = (data.customers || []).find(item => item.id === row.customer_id);
      const order = (data.orders || []).find(item => item.id === row.order_id);
      return {
        id: row.id,
        number: row.number || '',
        part_id: row.part_id || null,
        order_id: row.order_id || null,
        part_number: row.part_number || '',
        part_name: row.part_name || '',
        quantity: row.quantity,
        finished_qty: row.finished_qty || 0,
        customer_id: row.customer_id || null,
        customer_number: customer ? (customer.number || '') : '',
        customer_name: customer ? (customer.name || '') : '',
        order_number: order ? (order.order_number || '') : '',
        status: row.status || '',
        due_date: row.due_date || '',
      };
    });
    res.json({
      quote: floor.quoteForDate(today),
      ...floor.snapshot(works, today),
    });
  });
});

app.get('/api/me', authenticate, async (req, res) => {
  const data = await store.loadState();
  const user = (data.users || []).find(row => row.id === req.user.id);
  if (!user) return res.status(401).json({ error: 'Invalid token' });
  res.json({ user: publicUser(user) });
});

app.get('/api/access-catalog', authenticate, requireAdmin, async (req, res) => {
  res.json(access.catalog());
});

app.get('/api/users', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json((data.users || []).map(publicUser));
  });
});

app.get('/api/users/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const user = (data.users || []).find(row => row.id === Number(req.params.id));
    if (!user) throw records.httpError(404, 'User not found');
    res.json(records.attachAudit(data, publicUser(user)));
  });
});

app.post('/api/users', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const body = req.body || {};
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!username) throw records.httpError(400, 'Username is required');
    if (password.length < 10) throw records.httpError(400, 'Password must be at least 10 characters.');
    if ((data.users || []).some(row => String(row.username || '').toLowerCase() === username.toLowerCase())) {
      throw records.httpError(400, 'That username is already used.');
    }
    const user = {
      id: records.nextId(data.users),
      username,
      password: bcrypt.hashSync(password, 10),
      role: normalRole(body.role || 'office'),
      full_name: String(body.full_name || '').trim(),
      email: String(body.email || '').trim(),
      active: body.active !== false,
      token_version: 1,
      password_changed_at: null,
      list_modes: {},
      permissions: access.storedPermissions(normalRole(body.role || 'office'), body.permissions),
      created_at: new Date().toISOString(),
      created_by: data._actor || null,
      updated_by: data._actor || null,
    };
    data.users.push(user);
    res.json(publicUser(user));
  });
});

app.put('/api/users/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const user = (data.users || []).find(row => row.id === Number(req.params.id));
    if (!user) throw records.httpError(404, 'User not found');
    const body = req.body || {};
    guardLastAdmin(data, user, body);
    if (body.username != null) {
      const username = String(body.username).trim();
      if (!username) throw records.httpError(400, 'Username is required');
      if ((data.users || []).some(row => row.id !== user.id && String(row.username || '').toLowerCase() === username.toLowerCase())) {
        throw records.httpError(400, 'That username is already used.');
      }
      user.username = username;
    }
    if (body.full_name != null) user.full_name = String(body.full_name).trim();
    if (body.email != null) user.email = String(body.email).trim();
    if (body.role != null) user.role = normalRole(body.role);
    if (body.active != null) user.active = body.active !== false;
    if (Object.prototype.hasOwnProperty.call(body, 'permissions') || body.reset_permissions) {
      user.permissions = body.reset_permissions ? null : access.storedPermissions(user.role, body.permissions);
    } else if (user.role === 'admin' || access.isKioskRole(user.role)) {
      user.permissions = null;
    }
    if (access.isKioskRole(user.role)) user.permissions = null;
    if (body.password) {
      const password = String(body.password);
      if (password.length < 10) throw records.httpError(400, 'Password must be at least 10 characters.');
      user.password = bcrypt.hashSync(password, 10);
      user.password_changed_at = new Date().toISOString();
      user.token_version = Number(user.token_version || 1) + 1;
    }
    if (body.active === false) user.token_version = Number(user.token_version || 1) + 1;
    user.updated_at = new Date().toISOString();
    user.updated_by = data._actor || user.updated_by || null;
    res.json(publicUser(user));
  });
});

function userNames(data, row) {
  const nameOf = id => {
    const person = (data.users || []).find(user => user.id === id);
    return person ? (person.full_name || person.username || '') : '';
  };
  row.created_by_name = nameOf(row.created_by);
  row.updated_by_name = nameOf(row.updated_by);
  return row;
}

app.post('/api/me/password', authenticate, async (req, res) => {
  const body = req.body || {};
  const current = String(body.current_password || '');
  const next = String(body.new_password || '');
  const confirm = String(body.confirm_password || '');
  if (next.length < 10) return res.status(400).json({ error: 'New password must be at least 10 characters.' });
  if (next !== confirm) return res.status(400).json({ error: 'New password and confirmation do not match.' });
  if (next === current) return res.status(400).json({ error: 'Choose a password that is different from the current one.' });
  await withDb(res, async data => {
    const user = (data.users || []).find(row => row.id === req.user.id);
    if (!user || !bcrypt.compareSync(current, user.password)) throw records.httpError(401, 'Current password is incorrect.');
    if (bcrypt.compareSync(next, user.password)) throw records.httpError(400, 'Choose a password that is different from the current one.');
    user.password = bcrypt.hashSync(next, 10);
    user.password_changed_at = new Date().toISOString();
    user.token_version = Number(user.token_version || 1) + 1;
    res.json({ ok: true });
  });
});

async function companyPayload() {
  const company = await companyLib.readCompany((sql, params) => store.query(sql, params));
  const logo = await companyLib.readLogo((sql, params) => store.query(sql, params));
  return companyLib.withLogoUrls(company, logo);
}

async function sendCompanyLogo(req, res, light) {
  try {
    const logo = await companyLib.readLogo((sql, params) => store.query(sql, params));
    if (logo && logo.bytes) {
      res.set('Content-Type', logo.mime || 'image/png');
      res.set('Cache-Control', 'no-cache');
      res.send(logo.bytes);
      return;
    }
    const file = light ? 'aston-logo-light.png' : 'aston-logo.png';
    res.sendFile(path.join(__dirname, 'public', 'img', file));
  } catch (err) {
    sendError(res, err);
  }
}

async function sendBranding(res) {
  const company = await companyLib.readCompany((sql, params) => store.query(sql, params));
  const logo = await companyLib.readLogo((sql, params) => store.query(sql, params));
  res.json(companyLib.brandingView(company, logo));
}

app.get('/company-logo', (req, res) => { sendCompanyLogo(req, res, false); });
app.get('/company-logo-light', (req, res) => { sendCompanyLogo(req, res, true); });

app.get('/api/company', authenticate, async (req, res) => {
  try {
    res.json(await companyPayload());
  } catch (err) {
    sendError(res, err);
  }
});

app.put('/api/company', authenticate, requireAdmin, async (req, res) => {
  await withDb(res, async data => {
    data.company = companyLib.applyCompanyUpdate(data.company, req.body || {});
    companyLib.rememberCompany(data.company);
    const logo = await companyLib.readLogo((sql, params) => store.query(sql, params));
    res.json(companyLib.withLogoUrls(data.company, logo));
  });
});

app.post('/api/company/logo', authenticate, requireAdmin, (req, res) => {
  logoUpload.single('logo')(req, res, async err => {
    if (err) return res.status(400).json({ error: err.message || 'Could not read the logo.' });
    try {
      await companyLib.saveLogo((sql, params) => store.query(sql, params), req.file);
      companyLib.invalidateCompanyCache();
      res.json(await companyPayload());
    } catch (saveErr) {
      sendError(res, saveErr);
    }
  });
});

app.get('/api/xero', authenticate, async (req, res) => {
  await withDb(res, async data => { res.json(xero.publicView(data.xero, xero.baseFromRequest(req))); });
});

app.put('/api/xero', authenticate, async (req, res) => {
  await withDb(res, async data => {
    data.xero = xero.applySettings(data.xero, req.body || {});
    res.json(xero.publicView(data.xero, xero.baseFromRequest(req)));
  });
});

app.post('/api/xero/connect', authenticate, async (req, res) => {
  let settings = null;
  let started = false;
  await withDb(res, async data => {
    data.xero = xero.applySettings(data.xero, req.body || {});
    if (data.xero.mode === 'standard') {
      const begun = xero.beginStandard(data.xero, xero.baseFromRequest(req));
      started = true;
      res.json({ url: begun.url });
      return;
    }
    settings = xero.clone(data.xero);
  });
  if (started || !settings) return;
  try {
    await xero.connectCustom(xeroIo, settings);
    await store.withData(async data => { xero.copyConnection(data.xero, settings); });
    res.json(xero.publicView(settings, xero.baseFromRequest(req)));
  } catch (err) {
    if (!res.headersSent) sendError(res, err);
  }
});

app.get('/api/xero/callback', async (req, res) => {
  try {
    let settings;
    await store.withData(async data => { settings = xero.clone(data.xero); });
    if (!xero.safeEqual(settings.oauth_state, req.query.state || '')) {
      res.status(400).type('text').send('Xero connection was not completed.');
      return;
    }
    await xero.exchangeCode(xeroIo, settings, req.query.code || '', xero.baseFromRequest(req));
    await store.withData(async data => {
      xero.copyConnection(data.xero, settings);
      data.xero.oauth_state = '';
    });
    res.redirect('/#xero');
  } catch (err) {
    console.error('Xero callback failed', err && err.message);
    try {
      await store.withData(async data => {
        data.xero.last_error = 'Reconnect';
        data.xero.oauth_state = '';
      });
    } catch (saveErr) { /* ignore */ }
    res.redirect('/#xero');
  }
});

app.post('/api/xero/test', authenticate, async (req, res) => {
  try {
    let settings;
    await store.withData(async data => { settings = xero.clone(data.xero); });
    await xero.testConnection(xeroIo, settings);
    await store.withData(async data => { xero.copyConnection(data.xero, settings); });
    res.json(xero.publicView(settings, xero.baseFromRequest(req)));
  } catch (err) {
    if (!res.headersSent) sendError(res, err);
  }
});

app.post('/api/xero/payments', authenticate, async (req, res) => {
  res.json(await pollXeroPayments());
});

app.get('/api/rates', authenticate, async (req, res) => {
  await withDb(res, async data => { res.json(data.rates); });
});

app.put('/api/rates/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const rate = data.rates.find(row => row.id === parseInt(req.params.id, 10));
    if (rate && req.body && req.body.value != null) rate.value = parseFloat(req.body.value);
    res.json({ updated: !!rate, rate });
  });
});

app.get('/api/workstation-groups', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(applySearch(req, data.workstation_groups, row => [row.code, row.name]));
  });
});

app.post('/api/workstation-groups', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) throw records.httpError(400, 'Workstation group name is required');
    const code = String(body.code || '').trim() || records.nextNumber(data, 'workstation', 'WCT', data.workstation_groups, 'code');
    if (data.workstation_groups.some(row => row.code === code)) throw records.httpError(400, 'Workstation code already exists');
    const group = {
      id: records.nextId(data.workstation_groups),
      code,
      name,
      type: String(body.type || '').toLowerCase() === 'subcontract' ? 'subcontract' : 'in-house',
      hourly_rate: Number(body.hourly_rate) || 0,
      laser: !!body.laser,
    };
    data.workstation_groups.push(group);
    res.json(group);
  });
});

app.put('/api/workstation-groups/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const group = data.workstation_groups.find(row => row.id === parseInt(req.params.id, 10));
    if (!group) throw records.httpError(404, 'Workstation group not found');
    const body = req.body || {};
    if (body.name != null) group.name = String(body.name).trim() || group.name;
    if (body.code != null) {
      const code = String(body.code).trim();
      if (code && data.workstation_groups.some(row => row.code === code && row.id !== group.id)) {
        throw records.httpError(400, 'Workstation code already exists');
      }
      if (code) group.code = code;
    }
    if (body.type != null) group.type = String(body.type).toLowerCase() === 'subcontract' ? 'subcontract' : 'in-house';
    if (body.hourly_rate != null) group.hourly_rate = Number(body.hourly_rate) || 0;
    if (body.laser != null) group.laser = !!body.laser;
    res.json(group);
  });
});

app.delete('/api/workstation-groups/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const id = parseInt(req.params.id, 10);
    const used = data.routings.some(routing => (routing.lines || []).some(line => line.workstation_group_id === id));
    if (used) throw records.httpError(400, 'Workstation group is used on a routing');
    const before = data.workstation_groups.length;
    data.workstation_groups = data.workstation_groups.filter(row => row.id !== id);
    if (data.workstation_groups.length === before) throw records.httpError(404, 'Workstation group not found');
    res.json({ deleted: true });
  });
});

app.get('/api/product-groups', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(applySearch(req, data.product_groups, row => [row.code, row.name]));
  });
});

app.post('/api/product-groups', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) throw records.httpError(400, 'Product group name is required');
    const code = String(body.code || '').trim() || records.nextNumber(data, 'product_group', 'PG', data.product_groups, 'code');
    if (data.product_groups.some(row => row.code === code)) throw records.httpError(400, 'Product group code already exists');
    const group = { id: records.nextId(data.product_groups), code, name };
    data.product_groups.push(group);
    res.json(group);
  });
});

app.put('/api/product-groups/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const group = data.product_groups.find(row => row.id === parseInt(req.params.id, 10));
    if (!group) throw records.httpError(404, 'Product group not found');
    const body = req.body || {};
    if (body.name != null) group.name = String(body.name).trim() || group.name;
    if (body.code != null && String(body.code).trim()) group.code = String(body.code).trim();
    res.json(group);
  });
});

app.post('/api/ap-laser/parse-dxf', authenticate, dxfUpload.single('dxf'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  try {
    const content = req.file.buffer.toString('utf8');
    const parser = new DxfParser();
    const dxf = parser.parseSync(content);
    let cutLength = 0, pierces = 0;
    (dxf.entities || []).forEach(entity => {
      if (entity.type === 'LINE' && entity.vertices?.length >= 2) {
        const dx = entity.vertices[1].x - entity.vertices[0].x;
        const dy = entity.vertices[1].y - entity.vertices[0].y;
        cutLength += Math.sqrt(dx * dx + dy * dy); pierces++;
      } else if (entity.type === 'CIRCLE') {
        cutLength += 2 * Math.PI * (entity.radius || 0); pierces++;
      } else if (entity.type === 'ARC') {
        const angle = Math.abs((entity.endAngle || 0) - (entity.startAngle || 0)) * Math.PI / 180;
        cutLength += (entity.radius || 0) * angle; pierces++;
      } else if (entity.type === 'LWPOLYLINE' || entity.type === 'POLYLINE') {
        const verts = entity.vertices || [];
        for (let i = 1; i < verts.length; i++) {
          const dx = verts[i].x - verts[i - 1].x, dy = verts[i].y - verts[i - 1].y;
          cutLength += Math.sqrt(dx * dx + dy * dy);
        }
        pierces++;
      }
    });
    res.json({ cutLength: Math.round(cutLength * 100) / 100, pierces, entityCount: (dxf.entities || []).length, utilisation: 0.78 });
  } catch (e) {
    res.status(500).json({ error: 'Failed to parse DXF' });
  }
});

app.post('/api/ap-laser/estimate', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const byName = name => {
      const rate = data.rates.find(row => row.name === name);
      return rate ? Number(rate.value) : null;
    };
    const body = req.body || {};
    res.json(records.Costing.apLaserEstimate({
      cutLengthMm: body.cutLengthMm,
      pierces: body.pierces,
      feedMmPerMin: body.feedMmPerMin,
      pierceSeconds: body.pierceSeconds,
      rates: {
        laserRate: byName('Laser Rate'),
        setupFee: byName('Setup Fee'),
        utilisation: byName('Utilisation Default'),
        laserFeed: byName('Laser Feed'),
        pierceSeconds: byName('Pierce Time'),
      },
    }));
  });
});

app.get('/api/customers', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(applySearch(req, data.customers, row => [row.number, row.name, row.company, row.contact, row.email, row.abn, row.status, row.account_manager]));
  });
});

function peekCustomerNumber(customers) {
  let max = 0;
  (customers || []).forEach(row => {
    const match = String(row.number || '').trim().match(/^CN(\d{5})$/i);
    if (match) max = Math.max(max, parseInt(match[1], 10));
  });
  return 'CN' + String(max + 1).padStart(5, '0');
}

app.get('/api/customers/next-number', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json({ number: peekCustomerNumber(data.customers) });
  });
});

function customerNumberClash(customers, number, exceptId) {
  const key = String(number || '').trim().toLowerCase();
  return (customers || []).find(row => row.id !== exceptId && String(row.number || '').trim().toLowerCase() === key) || null;
}

function rejectCustomerNumber(res, customers, number, exceptId, existingNumber) {
  const fields = {};
  const format = customerNumberError(number, existingNumber);
  if (format) fields.number = format;
  else {
    const clash = customerNumberClash(customers, number, exceptId);
    if (clash) fields.number = 'Customer number ' + String(number).trim() + ' is already used by ' + (clash.name || clash.number) + '.';
  }
  if (!fields.number) return false;
  res.status(400).json({ error: fields.number, fields });
  return true;
}

app.post('/api/customers', authenticate, async (req, res) => {
  const customerData = normalizeCustomer(req.body);
  const fields = customerFieldErrors(customerData);
  if (Object.keys(fields).length) {
    return res.status(400).json({ error: 'Please fix the highlighted fields.', fields });
  }
  await withDb(res, async data => {
    if (rejectCustomerNumber(res, data.customers, customerData.number, null, '')) return;
    const customer = Object.assign({ id: records.nextId(data.customers), created_at: new Date().toISOString() }, customerData, {
      number: storedCustomerNumber(customerData.number),
    });
    data.customers.push(customer);
    res.json(customer);
  });
});

app.delete('/api/customers/:id', authenticate, deleteBusinessRecord('customer'));

app.put('/api/customers/:id', authenticate, async (req, res) => {
  const customerData = normalizeCustomer(req.body);
  const fields = customerFieldErrors(customerData);
  if (Object.keys(fields).length) {
    return res.status(400).json({ error: 'Please fix the highlighted fields.', fields });
  }
  await withDb(res, async data => {
    const customer = data.customers.find(row => row.id === parseInt(req.params.id, 10));
    if (!customer) throw records.httpError(404, 'Customer not found');
    records.assertFresh(customer, req.body, 'customer');
    const nextNumber = customerData.number || customer.number;
    if (rejectCustomerNumber(res, data.customers, nextNumber, customer.id, customer.number)) return;
    Object.assign(customer, customerData, { number: storedCustomerNumber(nextNumber) });
    records.bumpVersion(customer);
    res.json(customer);
  });
});

app.get('/api/suppliers', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(applySearch(req, data.suppliers, row => [row.number, row.name, row.company, row.contact, row.email]));
  });
});

function peekSupplierNumber(suppliers) {
  let max = 0;
  (suppliers || []).forEach(row => {
    const match = String(row.number || '').trim().match(/^V(\d+)$/i);
    if (match) max = Math.max(max, parseInt(match[1], 10));
  });
  return 'V' + String(max + 1).padStart(5, '0');
}

function supplierNumberValue(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (!value) return '';
  if (!/^V\d+$/i.test(value)) {
    const err = records.httpError(400, 'Supplier number must be V followed by digits');
    throw err;
  }
  return 'V' + value.slice(1);
}

function supplierNumberClash(suppliers, number, exceptId) {
  const key = String(number || '').trim().toLowerCase();
  return (suppliers || []).find(row => row.id !== exceptId && String(row.number || '').trim().toLowerCase() === key) || null;
}

function leadTimeDays(body) {
  if (!body || !Object.prototype.hasOwnProperty.call(body, 'default_lead_time_days')) return undefined;
  if (body.default_lead_time_days == null || String(body.default_lead_time_days).trim() === '') return null;
  const raw = String(body.default_lead_time_days).trim();
  if (!/^\d+$/.test(raw)) throw records.httpError(400, 'Default lead time must be a whole number of days, or blank');
  return Number(raw);
}

app.get('/api/suppliers/next-number', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json({ number: peekSupplierNumber(data.suppliers) });
  });
});

app.post('/api/suppliers', authenticate, async (req, res) => {
  const supplierData = normalizeCustomer(req.body);
  delete supplierData.drive_url;
  delete supplierData.drive_path;
  delete supplierData.number;
  const fields = customerFieldErrors(supplierData);
  if (Object.keys(fields).length) {
    return res.status(400).json({ error: 'Please fix the highlighted fields.', fields });
  }
  let requested = '';
  let leadTime;
  try {
    requested = supplierNumberValue(req.body && req.body.number);
    leadTime = leadTimeDays(req.body);
  } catch (err) {
    return sendError(res, err);
  }
  await withDb(res, async (data, client) => {
    let number = requested;
    if (number) {
      const clash = supplierNumberClash(data.suppliers, number, null);
      if (clash) throw records.httpError(400, 'Supplier number ' + number + ' is already used by ' + (clash.name || clash.number) + '.');
    } else {
      number = await store.allocateSupplierNumber(client);
    }
    const supplier = Object.assign({ id: records.nextId(data.suppliers), number, created_at: new Date().toISOString() }, supplierData, {
      payment_terms_days: paymentTermsDays(req.body),
      default_lead_time_days: leadTime === undefined ? null : leadTime,
    });
    data.suppliers.push(supplier);
    res.json(supplier);
  });
});

app.delete('/api/suppliers/:id', authenticate, deleteBusinessRecord('supplier'));

app.put('/api/suppliers/:id', authenticate, async (req, res) => {
  const supplierData = normalizeCustomer(req.body);
  delete supplierData.drive_url;
  delete supplierData.drive_path;
  delete supplierData.number;
  const fields = customerFieldErrors(supplierData);
  if (Object.keys(fields).length) {
    return res.status(400).json({ error: 'Please fix the highlighted fields.', fields });
  }
  let requested;
  let leadTime;
  try {
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'number') && String(req.body.number || '').trim()) {
      requested = supplierNumberValue(req.body.number);
    }
    leadTime = leadTimeDays(req.body);
  } catch (err) {
    return sendError(res, err);
  }
  await withDb(res, async data => {
    const supplier = data.suppliers.find(row => row.id === parseInt(req.params.id, 10));
    if (!supplier) throw records.httpError(404, 'Supplier not found');
    records.assertFresh(supplier, req.body, 'supplier');
    if (requested) {
      const clash = supplierNumberClash(data.suppliers, requested, supplier.id);
      if (clash) throw records.httpError(400, 'Supplier number ' + requested + ' is already used by ' + (clash.name || clash.number) + '.');
      supplier.number = requested;
    }
    Object.assign(supplier, supplierData);
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'payment_terms_days')) supplier.payment_terms_days = paymentTermsDays(req.body);
    if (leadTime !== undefined) supplier.default_lead_time_days = leadTime;
    records.bumpVersion(supplier);
    res.json(supplier);
  });
});

app.get('/api/refs', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const can = path => access.allowed(req.user, 'GET', path);
    res.json({
      parts: can('/api/parts') ? data.parts.map(part => records.presentPart(data, part)) : [],
      stock: can('/api/stock') ? data.stock.map(item => presentStock(data, item)) : [],
      workstation_groups: can('/api/workstation-groups') ? data.workstation_groups : [],
      product_groups: can('/api/product-groups') ? data.product_groups : [],
      rates: can('/api/rates') ? data.rates : [],
      customers: can('/api/customers') ? data.customers : [],
      suppliers: can('/api/suppliers') ? data.suppliers : [],
      delivery_terms: can('/api/delivery-terms') ? deliveryTerms.listDeliveryTerms(data) : [],
    });
  });
});

app.get('/api/parts', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const matched = applySearch(req, data.parts, row => {
      const boms = data.boms.filter(item => item.part_id === row.id || item.id === row.bom_id).map(item => item.number);
      const routings = data.routings.filter(item => item.part_id === row.id || item.id === row.routing_id).map(item => item.number);
      return [row.number, row.name].concat(boms, routings);
    });
    res.json(matched.map(part => records.presentPart(data, part)));
  });
});

app.get('/api/parts/next-number', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json({ number: records.peekPartNumber(data) });
  });
});

app.get('/api/parts/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const part = data.parts.find(row => row.id === parseInt(req.params.id, 10));
    if (!part) throw records.httpError(404, 'Part not found');
    res.json(records.presentPart(data, part));
  });
});

app.post('/api/parts', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const part = records.upsertPart(data, req.body || {}, req.user.username);
    res.json(records.presentPart(data, part));
  });
});

app.put('/api/parts/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const existing = data.parts.find(row => row.id === parseInt(req.params.id, 10));
    if (!existing) throw records.httpError(404, 'Part not found');
    records.assertFresh(existing, req.body, 'part');
    const part = records.upsertPart(data, Object.assign({}, req.body, { part_id: existing.id }), req.user.username);
    res.json(records.presentPart(data, part));
  });
});

app.delete('/api/parts/:id', authenticate, deleteBusinessRecord('part'));

app.post('/api/parts/:id/files', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const part = data.parts.find(row => row.id === parseInt(req.params.id, 10));
    if (!part) throw records.httpError(404, 'Part not found');
    const name = String((req.body && req.body.name) || '').trim();
    const driveUrl = String((req.body && (req.body.drive_url || req.body.driveUrl)) || '').trim();
    if (!name) throw records.httpError(400, 'File name is required');
    if (!/^https?:\/\//i.test(driveUrl)) throw records.httpError(400, 'Drive link must be an http(s) URL');
    if (!Array.isArray(part.files)) part.files = [];
    const file = { id: records.nextId(part.files), name, drive_url: driveUrl, created_at: new Date().toISOString() };
    part.files.push(file);
    res.json(file);
  });
});

app.delete('/api/parts/:id/files/:fileId', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const part = data.parts.find(row => row.id === parseInt(req.params.id, 10));
    if (!part) throw records.httpError(404, 'Part not found');
    const before = (part.files || []).length;
    part.files = (part.files || []).filter(row => row.id !== parseInt(req.params.fileId, 10));
    if (part.files.length === before) throw records.httpError(404, 'File not found');
    res.json({ deleted: true });
  });
});

app.get('/api/boms', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const rows = data.boms.map(bom => {
      const part = data.parts.find(row => row.id === bom.part_id);
      const presented = part ? records.presentPart(data, part) : null;
      return Object.assign({}, bom, {
        part_number: part ? part.number : '',
        part_name: part ? part.name : '',
        cost: presented ? presented.bom_cost : 0,
      });
    });
    res.json(applySearch(req, rows, row => [row.number, row.name, row.part_number, row.part_name]));
  });
});

app.get('/api/boms/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const bom = data.boms.find(row => row.id === parseInt(req.params.id, 10));
    if (!bom) throw records.httpError(404, 'BOM not found');
    const part = data.parts.find(row => row.id === bom.part_id);
    res.json(Object.assign({}, bom, { part: part ? records.presentPart(data, part) : null }));
  });
});

app.get('/api/routings', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const rows = data.routings.map(routing => {
      const part = data.parts.find(row => row.id === routing.part_id);
      const presented = part ? records.presentPart(data, part) : null;
      return Object.assign({}, routing, {
        part_number: part ? part.number : '',
        part_name: part ? part.name : '',
        cost: presented ? presented.routing_cost : 0,
        minutes: presented ? presented.routing_minutes : 0,
      });
    });
    res.json(applySearch(req, rows, row => [row.number, row.name, row.part_number, row.part_name]));
  });
});

app.get('/api/routings/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const routing = data.routings.find(row => row.id === parseInt(req.params.id, 10));
    if (!routing) throw records.httpError(404, 'Routing not found');
    const part = data.parts.find(row => row.id === routing.part_id);
    res.json(Object.assign({}, routing, { part: part ? records.presentPart(data, part) : null }));
  });
});

app.post('/api/costing/preview', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const body = req.body || {};
    let bomLines = body.bomLines || [];
    let routingLines = body.routingLines || [];
    let otherFixed = body.otherFixed;
    let otherVariable = body.otherVariable;
    if (body.part_id && !body.bomLines && !body.routingLines) {
      const part = data.parts.find(row => row.id === Number(body.part_id));
      if (!part) throw records.httpError(404, 'Part not found');
      const presented = records.presentPart(data, part);
      bomLines = presented.bom ? presented.bom.lines : [];
      routingLines = presented.routing ? presented.routing.lines : [];
      otherFixed = presented.routing ? presented.routing.other_fixed_cost : 0;
      otherVariable = presented.routing ? presented.routing.other_variable_cost : 0;
    }
    res.json(records.Costing.quoteLineCost({
      bomLines,
      routingLines,
      stockById: Object.fromEntries(data.stock.map(row => [row.id, row])),
      groupsById: Object.fromEntries(data.workstation_groups.map(row => [row.id, row])),
      qty: body.qty,
      otherFixed,
      otherVariable,
      pricing: body.pricing || { pricing_mode: body.pricing_mode, markup_pct: body.markup_pct, margin_pct: body.margin_pct, unit_price: body.unit_price },
    }));
  });
});

app.get('/api/quotes', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.quotes.map(quote => {
      const customer = data.customers.find(row => row.id === quote.customer_id);
      return Object.assign({}, quote, records.presentQuote(data, quote), {
        line_count: data.quote_items.filter(row => row.quote_id === quote.id).length,
      });
    }));
  });
});

app.get('/api/quotes/lines', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(documentLines.quoteLineRows(data));
  });
});

app.get('/api/quotes/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const quote = data.quotes.find(row => row.id === parseInt(req.params.id, 10));
    if (!quote) throw records.httpError(404, 'Quote not found');
    res.json(records.presentQuote(data, quote));
  });
});

app.get('/api/settings/quote-numbers', authenticate, async (req, res) => {
  try {
    const client = await store.getPool().connect();
    try {
      const settings = await store.quoteNumberSettings(client);
      const upcoming = await store.query('SELECT last_value, is_called FROM quote_number_seq');
      const next = upcoming.rows[0].is_called ? Number(upcoming.rows[0].last_value) + 1 : Number(upcoming.rows[0].last_value);
      res.json({ prefix: settings.prefix, start: settings.start, next });
    } finally {
      client.release();
    }
  } catch (err) {
    sendError(res, err);
  }
});

app.put('/api/settings/quote-numbers', authenticate, async (req, res) => {
  await withDb(res, async (data, client) => {
    const start = Number(req.body && req.body.start);
    const saved = await store.saveQuoteNumberSettings(client, req.body && req.body.prefix, start);
    res.json(saved);
  });
});

app.post('/api/quotes', authenticate, async (req, res) => {
  await withDb(res, async (data, client) => {
    const body = req.body || {};
    if (!body.customer_id) throw records.httpError(400, 'Customer is required');
    const quoteNumber = await store.allocateQuoteNumber(client);
    const quote = records.saveQuote(data, null, body, req.user.username, quoteNumber);
    res.json(records.presentQuote(data, quote));
  });
});

app.put('/api/quotes/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const quote = data.quotes.find(row => row.id === parseInt(req.params.id, 10));
    if (!quote) throw records.httpError(404, 'Quote not found');
    records.saveQuote(data, quote, req.body || {}, req.user.username);
    res.json(records.presentQuote(data, quote));
  });
});

app.delete('/api/quotes/:id', authenticate, deleteBusinessRecord('quote'));

app.post('/api/quotes/:id/convert', authenticate, async (req, res) => {
  await withDb(res, async (data, client) => {
    const quote = data.quotes.find(row => row.id === parseInt(req.params.id, 10));
    if (!quote) throw records.httpError(404, 'Quote not found');
    const orderNumber = await store.allocateOrderNumber(client);
    const order = records.convertQuoteToOrder(data, quote, orderBodyForUser(req, null), orderNumber);
    res.json(records.presentOrder(data, order));
  });
});

function presentOrder(data, order) {
  return fulfilment.decorateOrder(data, records.presentOrder(data, order));
}

function orderBodyForUser(req, existing) {
  const body = Object.assign({}, req.body || {});
  if (access.canSeePrices(req.user) || !Array.isArray(body.lines)) return body;
  body.lines = body.lines.map((line, index) => {
    const next = Object.assign({}, line);
    delete next.unit_price;
    delete next.line_total;
    const previous = existing && (
      (line && line.id && (existing.lines || []).find(row => Number(row.id) === Number(line.id)))
      || (existing.lines || [])[index]
    );
    if (previous) next.unit_price = previous.unit_price;
    return next;
  });
  return body;
}

app.get('/api/orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.orders.map(order => presentOrder(data, order)));
  });
});

app.get('/api/orders/lines', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(documentLines.orderLineRows(data));
  });
});

app.get('/api/orders/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const order = data.orders.find(row => row.id === parseInt(req.params.id, 10));
    if (!order) throw records.httpError(404, 'Order not found');
    res.json(presentOrder(data, order));
  });
});

app.post('/api/orders', authenticate, async (req, res) => {
  await withDb(res, async (data, client) => {
    if (!access.canSeePrices(req.user)) throw records.httpError(403, 'You do not have access to that.');
    const orderNumber = await store.allocateOrderNumber(client);
    const order = records.saveOrder(data, null, orderBodyForUser(req, null), orderNumber);
    res.json(presentOrder(data, order));
  });
});

app.delete('/api/orders/:id', authenticate, deleteBusinessRecord('order'));

app.put('/api/orders/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    if (!access.canSeePrices(req.user)) throw records.httpError(403, 'You do not have access to that.');
    const existing = data.orders.find(row => row.id === parseInt(req.params.id, 10));
    if (!existing) throw records.httpError(404, 'Order not found');
    const order = records.saveOrder(data, existing, orderBodyForUser(req, existing), undefined, {
      adminOverride: req.user && req.user.role === 'admin',
    });
    fulfilment.rollupOrder(data, order);
    res.json(presentOrder(data, order));
  });
});

function customerBits(data, customerId) {
  const customer = (data.customers || []).find(row => row.id === customerId);
  return {
    customer_number: customer ? (customer.number || '') : '',
    customer_name: customer ? (customer.name || '') : '',
  };
}

function presentWorks(data, wo) {
  const order = (data.orders || []).find(row => row.id === wo.order_id);
  return records.attachAudit(data, Object.assign({}, wo, customerBits(data, wo.customer_id), {
    order_number: order ? (order.order_number || '') : '',
    actual_hours: attendance.worksActuals(data, wo.id, attendanceNow()),
  }));
}

function attendanceNow() {
  if (process.env.NODE_ENV === 'test' && process.env.ATTENDANCE_NOW) return new Date(process.env.ATTENDANCE_NOW);
  return new Date();
}

function actorName(req) {
  return (req.user && (req.user.full_name || req.user.username)) || 'Admin';
}

async function withAttendance(res, fn) {
  await store.withData(async data => {
    records.ensureShape(data);
    attendance.ensureAttendance(data);
    attendance.applyRules(data, attendanceNow());
    await fn(data);
  });
}

function clockSessionToken(req) {
  return req.headers['x-clock-session'] || '';
}

function clockEmployee(req) {
  const token = clockSessionToken(req);
  if (!token) throw records.httpError(401, 'Enter your PIN again');
  let payload;
  try { payload = jwt.verify(token, JWT_SECRET); } catch { throw records.httpError(401, 'Enter your PIN again'); }
  if (!payload || !payload.clock || !payload.jti) throw records.httpError(401, 'Enter your PIN again');
  const session = clockSessions.get(payload.jti);
  if (!session || session.employee_id !== payload.employee_id || session.expires < Date.now()) {
    clockSessions.delete(payload.jti);
    throw records.httpError(401, 'Enter your PIN again');
  }
  return payload;
}

function issueClockSession(employeeId) {
  const jti = require('crypto').randomBytes(16).toString('hex');
  const expires = Date.now() + 90 * 1000;
  clockSessions.set(jti, { employee_id: employeeId, expires });
  return jwt.sign({ clock: true, employee_id: employeeId, jti }, JWT_SECRET, { expiresIn: 90 });
}

function closeClockSession(req) {
  const token = clockSessionToken(req);
  if (!token) return;
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload && payload.jti) clockSessions.delete(payload.jti);
  } catch { /* the session is already gone */ }
}

function presentDocket(data, docket, includeSignature) {
  const order = (data.orders || []).find(row => row.id === docket.order_id);
  const customer = (data.customers || []).find(row => row.id === docket.customer_id);
  const lines = (docket.lines || []).map(line => {
    const item = order && (order.lines || []).find(row => row.id === line.order_item_id);
    const stats = item ? fulfilment.lineStats(data, item) : null;
    const allowed = item ? fulfilment.docketAllowance(data, item, docket.id) : 0;
    return Object.assign({}, line, {
      ordered_qty: item ? item.quantity : line.quantity,
      ordered: item ? item.quantity : line.quantity,
      delivered: stats ? stats.delivered : 0,
      finished: stats ? stats.finished : 0,
      ready: allowed,
      allowed,
      due_date: item ? (item.due_date || (order && order.due_date) || '') : '',
      works_orders: item ? (data.works_orders || []).filter(row => row.order_item_id === item.id).map(row => ({
        id: row.id, number: row.number, status: row.status, quantity: row.quantity, finished_qty: row.finished_qty, order_item_id: row.order_item_id, row_version: row.row_version,
      })) : [],
    });
  });
  const presented = records.attachAudit(data, Object.assign({}, docket, { lines }, customerBits(data, docket.customer_id), {
    order_number: order ? (order.order_number || '') : '',
    phone: customer ? (customer.phone || '') : '',
    contact: customer ? (customer.contact || '') : '',
    email: customer ? (customer.email || '') : '',
    purchasing_name: customer ? (customer.purchasing_name || '') : '',
    purchasing_email: customer ? (customer.purchasing_email || '') : '',
    company: data.company,
    po_files: order ? (order.po_files || []) : [],
    signed: !!docket.signed_at,
    signed_at_melbourne: pickup.melbourneStamp(docket.signed_at),
    photos_saved: !!docket.photos_saved_at,
    photos_saved_at: docket.photos_saved_at || '',
    pickup_state: pickup.pickupState(docket),
  }));
  delete presented.signature_png;
  delete presented.photo_drive_url;
  delete presented.photo_drive_id;
  if (includeSignature && docket.signature_png) {
    presented.signature_data_url = 'data:image/png;base64,' + docket.signature_png;
  }
  return presented;
}

function bearerToken(req) {
  return req.headers.authorization?.split(' ')[1] || '';
}

function authenticateKiosk(kind) {
  return async (req, res, next) => {
    const token = bearerToken(req);
    if (!token) return res.status(401).json({ error: 'Sign in to continue' });
    let payload;
    try {
      payload = jwt.verify(token, JWT_SECRET);
    } catch {
      return res.status(401).json({ error: 'Sign in to continue' });
    }
    if (!payload || payload.kiosk !== kind) return res.status(401).json({ error: 'Sign in to continue' });
    try {
      const account = await loadAccount(payload.id);
      if (accountRevoked(account, payload)) return res.status(401).json({ error: 'Sign in to continue' });
      const role = account.role || 'admin';
      if (!kioskRoleAllowed(role, kind)) return res.status(403).json({ error: 'You do not have access to that.' });
      req.user = {
        id: payload.id,
        username: account.username,
        role,
        full_name: account.full_name || '',
        kiosk: kind,
      };
      next();
    } catch {
      res.status(401).json({ error: 'Sign in to continue' });
    }
  };
}

const authenticateClock = authenticateKiosk('clock');
const authenticatePickup = authenticateKiosk('pickup');

function presentInvoice(data, invoice) {
  const order = (data.orders || []).find(row => row.id === invoice.order_id);
  const numbers = (invoice.docket_ids || []).map(id => {
    const docket = (data.delivery_dockets || []).find(row => row.id === id);
    return docket ? docket.number : '';
  }).filter(Boolean);
  return records.attachAudit(data, Object.assign({}, invoice, customerBits(data, invoice.customer_id), {
    order_number: order ? (order.order_number || '') : '',
    docket_numbers: numbers,
    company: data.company,
    po_files: order ? (order.po_files || []) : [],
    discount_amount: records.Costing.round2((Number(invoice.subtotal) || 0) * (Number(invoice.discount_pct) || 0) / 100),
  }));
}

function orderById(data, id) {
  const order = (data.orders || []).find(row => row.id === Number(id));
  if (!order) throw records.httpError(404, 'Order not found');
  return order;
}

app.post('/api/orders/:id/po-files', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const order = orderById(data, req.params.id);
    records.addPoFile(data, order, req.body || {});
    res.json({ po_files: order.po_files });
  });
});

app.put('/api/orders/:id/po-files/:fileId', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const order = orderById(data, req.params.id);
    records.updatePoFile(order, req.params.fileId, req.body || {});
    res.json({ po_files: order.po_files });
  });
});

app.delete('/api/orders/:id/po-files/:fileId', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const order = orderById(data, req.params.id);
    records.removePoFile(order, req.params.fileId);
    res.json({ po_files: order.po_files });
  });
});

app.post('/api/orders/:id/works-orders', authenticate, async (req, res) => {
  await withDb(res, async (data, client) => {
    const order = orderById(data, req.params.id);
    const created = fulfilment.planWorksOrders(data, order, req.body || {});
    for (const wo of created) wo.number = await store.allocateWorksOrderNumber(client);
    res.json(created.map(wo => presentWorks(data, wo)));
  });
});

app.get('/api/works-orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json((data.works_orders || []).map(wo => presentWorks(data, wo)));
  });
});

app.get('/api/works-orders/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const wo = (data.works_orders || []).find(row => row.id === Number(req.params.id));
    if (!wo) throw records.httpError(404, 'Works order not found');
    res.json(presentWorks(data, wo));
  });
});

app.put('/api/works-orders/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const wo = (data.works_orders || []).find(row => row.id === Number(req.params.id));
    if (!wo) throw records.httpError(404, 'Works order not found');
    const body = req.body || {};
    if (body.status) fulfilment.setWorksStatus(data, wo, body.status);
    if (body.due_date != null) wo.due_date = String(body.due_date);
    if (body.notes != null) wo.notes = String(body.notes);
    res.json(presentWorks(data, wo));
  });
});

app.post('/api/works-orders/:id/operations/:operationId', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const wo = (data.works_orders || []).find(row => row.id === Number(req.params.id));
    if (!wo) throw records.httpError(404, 'Works order not found');
    fulfilment.setOperationDone(data, wo, req.params.operationId, req.body && req.body.done);
    res.json(presentWorks(data, wo));
  });
});

app.post('/api/works-orders/:id/finish', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const wo = (data.works_orders || []).find(row => row.id === Number(req.params.id));
    if (!wo) throw records.httpError(404, 'Works order not found');
    fulfilment.assertWorksQtyChangeAllowed(wo, Number((req.body || {}).quantity) || 0, req.user);
    fulfilment.finishWorksOrder(data, wo, req.body || {});
    res.json(presentWorks(data, wo));
  });
});

app.post('/api/works-orders/:id/reopen', authenticate, async (req, res) => {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'You do not have access to that.' });
  }
  await withDb(res, async data => {
    const wo = (data.works_orders || []).find(row => row.id === Number(req.params.id));
    if (!wo) throw records.httpError(404, 'Works order not found');
    fulfilment.reopenWorksOrder(data, wo, req.body || {});
    res.json(presentWorks(data, wo));
  });
});

app.post('/api/works-orders/:id/finished-qty', authenticate, async (req, res) => {
  if (!access.allowed(req.user, 'POST', '/api/works-orders/1/finish')) {
    return res.status(403).json({ error: 'You do not have access to that.' });
  }
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'You do not have access to that.' });
  }
  await withDb(res, async data => {
    const wo = (data.works_orders || []).find(row => row.id === Number(req.params.id));
    if (!wo) throw records.httpError(404, 'Works order not found');
    const payload = req.body || {};
    if (payload.finished_qty != null && payload.finished_qty !== '' && !Number.isFinite(Number(payload.finished_qty))) {
      throw records.httpError(400, 'Enter a valid finished quantity');
    }
    fulfilment.setWorksFinishedQty(data, wo, payload);
    res.json(presentWorks(data, wo));
  });
});

app.post('/api/works-orders/finished-qty', authenticate, async (req, res) => {
  if (!access.allowed(req.user, 'POST', '/api/works-orders/1/finish')) {
    return res.status(403).json({ error: 'You do not have access to that.' });
  }
  await withDb(res, async data => {
    const updated = fulfilment.saveWorksFinishedQty(data, req.body || {}, req.user);
    const orderId = updated[0] && updated[0].order_id;
    const order = orderId ? (data.orders || []).find(row => row.id === orderId) : null;
    res.json({
      works_orders: updated.map(wo => presentWorks(data, wo)),
      order: order ? presentOrder(data, order) : null,
    });
  });
});

app.post('/api/works-orders/cover-docket', authenticate, async (req, res) => {
  if (!access.allowed(req.user, 'POST', '/api/works-orders/1/finish')) {
    return res.status(403).json({ error: 'You do not have access to that.' });
  }
  await withDb(res, async data => {
    const body = req.body || {};
    const order = orderById(data, body.order_id);
    const updated = fulfilment.coverFinishedForDocket(data, order, body);
    res.json({
      works_orders: updated.map(wo => presentWorks(data, wo)),
      order: presentOrder(data, order),
    });
  });
});

app.delete('/api/works-orders/:id', authenticate, deleteBusinessRecord('works_order'));

app.post('/api/orders/:id/delivery-dockets', authenticate, async (req, res) => {
  await withDb(res, async (data, client) => {
    const order = orderById(data, req.params.id);
    const docket = fulfilment.planDocket(data, order, req.body || {});
    docket.number = await store.allocateDocketNumber(client);
    res.json(presentDocket(data, docket));
  });
});

app.get('/api/delivery-dockets', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json((data.delivery_dockets || []).map(docket => presentDocket(data, docket)));
  });
});

async function attachDocketPhotos(presented, docket, settings) {
  const drive = Object.assign(pickup.blankDrive(), settings || {});
  let files = [];
  if (drive.refresh_token_enc && docket && docket.number) {
    try {
      files = await googleDrive.listDocketPhotos(driveIo, drive, docket.number);
    } catch (err) {
      files = [];
    }
  }
  const hasPhotos = !!(presented.photos_saved || files.length);
  presented.has_photos = hasPhotos;
  presented.photo_count = files.length;
  presented.photos_url = hasPhotos ? googleDrive.photosSearchUrl(docket.number) : '';
  return presented;
}

app.get('/api/delivery-dockets/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const docket = (data.delivery_dockets || []).find(row => row.id === Number(req.params.id));
    if (!docket) throw records.httpError(404, 'Delivery docket not found');
    const presented = presentDocket(data, docket, true);
    await attachDocketPhotos(presented, docket, data.google_drive);
    res.json(presented);
  });
});

app.put('/api/delivery-dockets/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const docket = (data.delivery_dockets || []).find(row => row.id === Number(req.params.id));
    if (!docket) throw records.httpError(404, 'Delivery docket not found');
    fulfilment.editDocket(data, docket, req.body || {});
    res.json(presentDocket(data, docket));
  });
});

app.delete('/api/delivery-dockets/:id', authenticate, async (req, res) => {
  const page = DELETE_PAGE.delivery_docket;
  if (!req.user || !page || !access.allowed(req.user, 'DELETE', req.originalUrl || req.path)) {
    return res.status(403).json({ error: 'You do not have access to that.' });
  }
  let found;
  let driveSettings;
  try {
    await store.withData(async data => {
      records.ensureShape(data);
      attendance.ensureAttendance(data);
      attendance.applyRules(data, attendanceNow());
      data._actor = req.user.id;
      const docket = (data.delivery_dockets || []).find(row => row.id === Number(req.params.id));
      if (docket && docket.signed_at && req.user.role !== 'admin') {
        throw records.httpError(409, 'Signed delivery dockets cannot be deleted');
      }
      found = deletes.remove(data, 'delivery_docket', req.params.id, { allowSigned: req.user.role === 'admin' });
      driveSettings = Object.assign(pickup.blankDrive(), data.google_drive || {});
    });
  } catch (err) {
    return sendError(res, err);
  }
  const payload = { deleted: true, order_id: found.row.order_id || null };
  if (found.row.signed_at) {
    const failedNames = [];
    try {
      if (!driveSettings.refresh_token_enc) {
        if (found.row.photos_saved_at) failedNames.push((found.row.number || 'docket') + ' photos');
      } else {
        const trashed = await googleDrive.trashDocketPhotos(driveIo, driveSettings, found.row.number);
        (trashed.failed || []).forEach(item => failedNames.push(item.name || String(item)));
      }
    } catch (err) {
      failedNames.push((found.row.number || 'docket') + ' photos');
    }
    if (failedNames.length) {
      payload.warning = 'The docket was deleted, but these photos could not be moved to the Drive trash: ' + failedNames.join(', ') + '.';
      payload.photos_not_trashed = failedNames;
    }
  }
  res.json(payload);
});

async function createFulfilmentInvoice(data, client, order, body) {
  const invoice = fulfilment.planInvoice(data, order, body || {});
  invoice.invoice_number = await store.allocateInvoiceNumber(client);
  return presentInvoice(data, invoice);
}

app.post('/api/orders/:id/invoices', authenticate, async (req, res) => {
  if (!access.canSeePrices(req.user)) return res.status(403).json({ error: 'You do not have access to that.' });
  let syncId = null;
  await withDb(res, async (data, client) => {
    const order = orderById(data, req.params.id);
    const presented = await createFulfilmentInvoice(data, client, order, req.body || {});
    const invoice = (data.invoices || []).find(row => row.id === presented.id);
    syncId = xero.markForSync(data.xero, invoice, false);
    res.json(presentInvoice(data, invoice));
  });
  if (syncId) queueXeroInvoice(syncId);
});

app.post('/api/delivery-dockets/:id/invoice', authenticate, async (req, res) => {
  if (!access.canSeePrices(req.user)) return res.status(403).json({ error: 'You do not have access to that.' });
  let syncId = null;
  await withDb(res, async (data, client) => {
    const docket = (data.delivery_dockets || []).find(row => row.id === Number(req.params.id));
    if (!docket) throw records.httpError(404, 'Delivery docket not found');
    const order = orderById(data, docket.order_id);
    const body = Object.assign({}, req.body || {}, { docket_id: docket.id });
    const presented = await createFulfilmentInvoice(data, client, order, body);
    const invoice = (data.invoices || []).find(row => row.id === presented.id);
    syncId = xero.markForSync(data.xero, invoice, false);
    res.json(presentInvoice(data, invoice));
  });
  if (syncId) queueXeroInvoice(syncId);
});

app.get('/api/invoices', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json((data.invoices || []).map(invoice => presentInvoice(data, invoice)));
  });
});

app.get('/api/invoices/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const invoice = (data.invoices || []).find(row => row.id === Number(req.params.id));
    if (!invoice) throw records.httpError(404, 'Invoice not found');
    res.json(presentInvoice(data, invoice));
  });
});

app.post('/api/invoices', authenticate, async (req, res) => {
  let syncId = null;
  await withDb(res, async (data, client) => {
    const body = req.body || {};
    if (body.order_id) {
      const order = orderById(data, body.order_id);
      const presented = await createFulfilmentInvoice(data, client, order, body);
      const invoice = (data.invoices || []).find(row => row.id === presented.id);
      syncId = xero.markForSync(data.xero, invoice, false);
      res.json(presentInvoice(data, invoice));
      return;
    }
    const id = records.nextId(data.invoices);
    const invoice_number = await store.allocateInvoiceNumber(client);
    const invoice = {
      id, invoice_number, customer_id: body.customer_id ? Number(body.customer_id) : null,
      order_id: null, status: 'unpaid', subtotal: 0, gst: 0, total: Number(body.total) || 0,
      notes: body.notes || '', due_date: body.due_date || '', paid_at: '', billing_address: '',
      customer_po: '', invoice_date: '', created_at: new Date().toISOString(), lines: [], docket_ids: [],
    };
    data.invoices.push(invoice);
    syncId = xero.markForSync(data.xero, invoice, false);
    res.json(presentInvoice(data, invoice));
  });
  if (syncId) queueXeroInvoice(syncId);
});

app.put('/api/invoices/:id', authenticate, async (req, res) => {
  let syncId = null;
  await withDb(res, async data => {
    const invoice = (data.invoices || []).find(row => row.id === Number(req.params.id));
    if (!invoice) throw records.httpError(404, 'Invoice not found');
    const wasLocked = fulfilment.invoiceIsLocked(invoice);
    const adminOverride = req.user && req.user.role === 'admin';
    fulfilment.editInvoice(data, invoice, req.body || {}, { adminOverride });
    if (!(wasLocked && adminOverride && Array.isArray((req.body || {}).lines))) {
      syncId = xero.markForSync(data.xero, invoice, false);
    }
    res.json(presentInvoice(data, invoice));
  });
  if (syncId) queueXeroInvoice(syncId);
});

app.delete('/api/invoices/:id', authenticate, deleteBusinessRecord('invoice'));

app.post('/api/invoices/:id/xero', authenticate, async (req, res) => {
  let syncId = null;
  await withDb(res, async data => {
    const invoice = (data.invoices || []).find(row => row.id === Number(req.params.id));
    if (!invoice) throw records.httpError(404, 'Invoice not found');
    syncId = xero.markForSync(data.xero, invoice, true);
    res.json(presentInvoice(data, invoice));
  });
  if (syncId) queueXeroInvoice(syncId);
});

function presentStock(data, item) {
  const group = data.product_groups.find(row => row.id === item.product_group_id);
  const suppliers = (item.suppliers || []).map(row => {
    const supplier = data.suppliers.find(entry => entry.id === row.supplier_id);
    return Object.assign({}, row, {
      supplier_name: supplier ? supplier.name : '',
      supplier_number: supplier ? supplier.number : '',
    });
  });
  const priced = records.Costing.materialUnitCost(Object.assign({}, item, { suppliers }));
  const best = records.Costing.cheapestSupplier(Object.assign({}, item, { suppliers }));
  return Object.assign({}, item, {
    suppliers,
    product_group_code: group ? group.code : '',
    product_group_name: group ? group.name : '',
    effective_cost: priced.unitCost,
    cost_source: priced.source,
    cheapest_supplier_id: best ? best.supplier_id : null,
  });
}

function nextNestedId(rows) {
  return rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0) + 1;
}

function applyMaterialSuppliers(data, item, rows) {
  const seen = new Set();
  const next = [];
  let nextId = nextNestedId((data.stock || []).flatMap(row => row.suppliers || []));
  for (const row of rows) {
    const supplierId = Number(row.supplier_id);
    if (!supplierId) continue;
    if (!data.suppliers.some(entry => entry.id === supplierId)) throw records.httpError(400, 'Supplier not found');
    if (seen.has(supplierId)) throw records.httpError(400, 'That supplier is already on this material');
    seen.add(supplierId);
    const price = Number(row.price);
    if (!Number.isFinite(price) || price < 0) throw records.httpError(400, 'Supplier price must be a number');
    let lead = row.lead_time_days === '' || row.lead_time_days == null ? null : Math.round(Number(row.lead_time_days));
    if (lead != null && (!Number.isFinite(lead) || lead < 0)) throw records.httpError(400, 'Lead time must be a number of days');
    const moq = row.moq === '' || row.moq == null ? null : Number(row.moq);
    if (moq != null && (!Number.isFinite(moq) || moq < 0)) throw records.httpError(400, 'Minimum order quantity must be a number');
    const partNo = String(row.supplier_part_no || '');
    const previous = (item.suppliers || []).find(old => Number(old.supplier_id) === supplierId);
    const same = previous
      && Number(previous.price) === price
      && String(previous.supplier_part_no || '') === partNo
      && (previous.lead_time_days == null ? null : Number(previous.lead_time_days)) === lead
      && (previous.moq == null ? null : Number(previous.moq)) === moq;
    next.push({
      id: previous ? previous.id : nextId++,
      supplier_id: supplierId,
      price,
      supplier_part_no: partNo,
      lead_time_days: lead,
      moq,
      updated_at: same ? previous.updated_at : new Date().toISOString(),
    });
  }
  item.suppliers = next;
}

app.get('/api/stock', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const rows = data.stock.map(item => presentStock(data, item));
    res.json(applySearch(req, rows, row => [row.sku, row.name, row.product_group_code, row.product_group_name]));
  });
});

app.get('/api/stock/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const item = data.stock.find(row => row.id === parseInt(req.params.id, 10));
    if (!item) throw records.httpError(404, 'Stock item not found');
    res.json(presentStock(data, item));
  });
});

app.post('/api/stock', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const body = req.body || {};
    if (!String(body.name || '').trim()) throw records.httpError(400, 'Stock name is required');
    const id = records.nextId(data.stock);
    const onHand = Number(body.on_hand) || 0;
    const item = {
      id,
      name: String(body.name).trim(),
      sku: body.sku || '',
      on_hand: onHand,
      available: body.available != null ? Number(body.available) : onHand,
      location: body.location || 'Main',
      unit: body.unit || 'pcs',
      cost: Number(body.cost) || 0,
      procured: !!body.procured,
      product_group_id: body.product_group_id ? Number(body.product_group_id) : null,
      suppliers: [],
      created_at: new Date().toISOString(),
    };
    if (Array.isArray(body.suppliers)) applyMaterialSuppliers(data, item, body.suppliers);
    data.stock.push(item);
    res.json(presentStock(data, item));
  });
});

app.put('/api/stock/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const item = data.stock.find(row => row.id === parseInt(req.params.id, 10));
    if (!item) throw records.httpError(404, 'Stock item not found');
    const body = req.body || {};
    if (body.name != null) item.name = String(body.name).trim() || item.name;
    if (body.sku != null) item.sku = String(body.sku);
    if (body.on_hand != null) item.on_hand = Number(body.on_hand) || 0;
    if (body.available != null) item.available = Number(body.available) || 0;
    if (body.location != null) item.location = String(body.location);
    if (body.unit != null) item.unit = String(body.unit);
    if (body.cost != null) item.cost = Number(body.cost) || 0;
    if (body.procured != null) item.procured = !!body.procured;
    if (body.product_group_id !== undefined) item.product_group_id = body.product_group_id ? Number(body.product_group_id) : null;
    if (Array.isArray(body.suppliers)) applyMaterialSuppliers(data, item, body.suppliers);
    if (!item.suppliers) item.suppliers = [];
    res.json(presentStock(data, item));
  });
});

app.delete('/api/stock/:id', authenticate, deleteBusinessRecord('stock'));

function poCheaperHints(data, lines, supplierId) {
  const groups = new Map();
  const cheaper = [];
  (lines || []).forEach(line => {
    const stock = data.stock.find(row => row.id === Number(line.stock_id));
    const best = stock && records.Costing.cheapestSupplier(stock);
    if (!best) return;
    if (!groups.has(best.supplier_id)) groups.set(best.supplier_id, []);
    groups.get(best.supplier_id).push(line.stock_id);
    if (supplierId && Number(best.supplier_id) !== Number(supplierId)) {
      const supplier = data.suppliers.find(row => row.id === best.supplier_id);
      cheaper.push({
        stock_id: line.stock_id,
        supplier_id: best.supplier_id,
        supplier_name: supplier ? supplier.name : '',
        supplier_number: supplier ? supplier.number : '',
        price: Number(best.price),
        lead_time_days: best.lead_time_days,
      });
    }
  });
  return {
    groups: Array.from(groups.entries()).map(([id, stockIds]) => {
      const supplier = data.suppliers.find(row => row.id === id);
      return {
        supplier_id: id,
        supplier_name: supplier ? supplier.name : '',
        supplier_number: supplier ? supplier.number : '',
        stock_ids: stockIds,
      };
    }),
    cheaper,
  };
}

function buildPurchaseLines(data, bodyLines, supplierId, existingLines, headerDate) {
  const existing = existingLines || [];
  let nextId = nextNestedId((data.purchase_orders || []).flatMap(order => order.lines || []));
  return (bodyLines || []).filter(row => row && row.stock_id).map(row => {
    const stock = data.stock.find(item => item.id === Number(row.stock_id));
    if (!stock) throw records.httpError(400, 'Material not found');
    const previous = row.id ? existing.find(line => Number(line.id) === Number(row.id)) : null;
    const best = records.Costing.cheapestSupplier(stock);
    const offer = (stock.suppliers || []).find(entry => Number(entry.supplier_id) === Number(supplierId));
    let unit = row.unit_price;
    if (unit == null || unit === '') unit = offer ? offer.price : (best ? best.price : stock.cost);
    unit = Number(unit) || 0;
    const quantity = Number(row.quantity) > 0 ? Number(row.quantity) : 1;
    const typedPart = row.supplier_part_no != null ? String(row.supplier_part_no).trim() : '';
    return {
      id: previous ? previous.id : nextId++,
      stock_id: stock.id,
      sku: stock.sku || '',
      name: stock.name || '',
      quantity,
      unit_price: unit,
      line_total: records.Costing.round2(quantity * unit),
      supplier_part_no: typedPart || (offer ? (offer.supplier_part_no || '') : ''),
      expected_date: row.expected_date != null && String(row.expected_date).trim() ? String(row.expected_date).trim() : (headerDate || ''),
    };
  });
}

function receivedOnLine(data, lineId) {
  let got = 0;
  (data.goods_receipts || []).forEach(receipt => {
    (receipt.lines || []).forEach(line => {
      if (Number(line.purchase_order_line_id) === Number(lineId)) got += Number(line.quantity) || 0;
    });
  });
  return receiving.round2(got);
}

function billedOnLine(data, lineId) {
  let billed = 0;
  (data.supplier_bills || []).forEach(bill => {
    (bill.lines || []).forEach(line => {
      if (Number(line.purchase_order_line_id) === Number(lineId)) billed += Number(line.quantity) || 0;
    });
  });
  return receiving.round2(billed);
}

function applyPurchaseOrderUpdate(data, order, body) {
  records.assertFresh(order, body, 'purchase order');
  if (body.delivery_terms != null) order.delivery_terms = String(body.delivery_terms);
  if (body.expected_date != null) order.expected_date = String(body.expected_date);
  if (body.supplier_id != null && body.supplier_id !== '') {
    const supplier = (data.suppliers || []).find(row => row.id === Number(body.supplier_id));
    if (!supplier) throw records.httpError(400, 'Choose a supplier, or add one');
    order.supplier_id = supplier.id;
    order.supplier = supplier.name;
  }
  if (!Array.isArray(body.lines)) return;
  const nextLines = buildPurchaseLines(data, body.lines, order.supplier_id, order.lines || [], order.expected_date || '');
  const kept = new Set(nextLines.map(line => Number(line.id)));
  (order.lines || []).forEach(line => {
    if (kept.has(Number(line.id))) return;
    const received = receivedOnLine(data, line.id);
    if (received > 0) throw records.httpError(400, 'Cannot remove ' + (line.sku || line.name || 'a line') + ' because ' + received + ' has already been received');
    const billed = billedOnLine(data, line.id);
    if (billed > 0) throw records.httpError(400, 'Cannot remove ' + (line.sku || line.name || 'a line') + ' because it is on a supplier bill');
  });
  nextLines.forEach(line => {
    const received = receivedOnLine(data, line.id);
    if (line.quantity + 1e-9 < received) {
      throw records.httpError(400, 'Quantity for ' + (line.sku || line.name || 'a line') + ' cannot be less than the ' + received + ' already received');
    }
    const billed = billedOnLine(data, line.id);
    if (line.quantity + 1e-9 < billed) {
      throw records.httpError(400, 'Quantity for ' + (line.sku || line.name || 'a line') + ' cannot be less than the ' + billed + ' already billed');
    }
  });
  order.lines = nextLines;
  order.total = records.Costing.round2(nextLines.reduce((sum, line) => sum + line.line_total, 0));
  refreshPurchaseStatus(data, order);
  records.bumpVersion(order);
}

function paymentTermsDays(body) {
  if (!body || body.payment_terms_days == null || body.payment_terms_days === '') return null;
  const days = Number(body.payment_terms_days);
  if (!Number.isInteger(days) || days < 0 || days > 3650) throw records.httpError(400, 'Payment terms must be a number of days');
  return days;
}

function driveFiles(list, nextId) {
  const rows = Array.isArray(list) ? list : [];
  let id = nextId;
  return rows.filter(row => row && String(row.drive_url || '').trim()).map(row => {
    const url = String(row.drive_url).trim();
    if (!/^https:\/\//i.test(url)) throw records.httpError(400, 'Document link must start with https://');
    return { id: row.id || id++, name: String(row.name || '').trim() || 'Document', drive_url: url };
  });
}

function userLabel(data, id) {
  const user = (data.users || []).find(row => row.id === id);
  return user ? (user.full_name || user.username || '') : '';
}

function refreshPurchaseStatus(data, order) {
  const receipts = (data.goods_receipts || []).filter(row => row.purchase_order_id === order.id);
  const view = { status: order.status, lines: (order.lines || []).map(line => ({ id: line.id, quantity: line.quantity })) };
  receiving.rollupPurchaseOrder(view, receipts);
  order.status = view.status;
}

function presentReceipt(data, receipt) {
  const qty = receiving.round2((receipt.lines || []).reduce((sum, line) => sum + (Number(line.quantity) || 0), 0));
  return records.attachAudit(data, Object.assign({}, receipt, {
    received_by_name: userLabel(data, receipt.received_by),
    quantity: qty,
  }));
}

function presentBill(data, bill) {
  const supplier = (data.suppliers || []).find(row => row.id === bill.supplier_id);
  const order = (data.purchase_orders || []).find(row => row.id === bill.purchase_order_id);
  return records.attachAudit(data, Object.assign({}, bill, {
    supplier: supplier ? supplier.name : '',
    supplier_number: supplier ? (supplier.number || '') : '',
    po_number: order ? (order.po_number || '') : '',
    xero_label: xero.xeroLabel(bill),
  }));
}

function presentPurchaseOrder(data, order, user) {
  const hideMoney = user && user.access ? !user.access.see_prices : user === 'workshop';
  const showBills = !user || user === 'admin' || user === 'office' || (user.access && access.canView(user.access, 'bills'));
  const supplier = data.suppliers.find(row => row.id === order.supplier_id);
  const receipts = (data.goods_receipts || []).filter(row => row.purchase_order_id === order.id);
  const view = JSON.parse(JSON.stringify(order));
  receiving.rollupPurchaseOrder(view, receipts);
  const advice = poCheaperHints(data, view.lines || [], order.supplier_id);
  const body = Object.assign(view, {
    supplier: supplier ? supplier.name : (order.supplier || ''),
    supplier_number: supplier ? supplier.number : '',
    payment_terms_days: supplier ? supplier.payment_terms_days : null,
    lines: view.lines,
    groups: advice.groups,
    cheaper: advice.cheaper,
    receipts: receipts.map(row => presentReceipt(data, row)),
  });
  if (hideMoney) {
    delete body.groups;
    delete body.cheaper;
    delete body.total;
  }
  if (showBills && !hideMoney) {
    body.bills = (data.supplier_bills || []).filter(row => row.purchase_order_id === order.id).map(row => presentBill(data, row));
  }
  return records.attachAudit(data, body);
}

app.get('/api/purchase-orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.purchase_orders.map(order => presentPurchaseOrder(data, order, req.user)));
  });
});

app.put('/api/purchase-orders/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const order = (data.purchase_orders || []).find(row => row.id === Number(req.params.id));
    if (!order) throw records.httpError(404, 'Purchase order not found');
    applyPurchaseOrderUpdate(data, order, req.body || {});
    res.json(presentPurchaseOrder(data, order, req.user));
  });
});

app.get('/api/purchase-orders/lines', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(documentLines.purchaseLineRows(data));
  });
});

app.delete('/api/purchase-orders/:id', authenticate, deleteBusinessRecord('purchase_order'));

app.get('/api/purchase-orders/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const order = (data.purchase_orders || []).find(row => row.id === Number(req.params.id));
    if (!order) throw records.httpError(404, 'Purchase order not found');
    res.json(presentPurchaseOrder(data, order, req.user));
  });
});

app.post('/api/purchase-orders', authenticate, async (req, res) => {
  await withDb(res, async (data, client) => {
    const body = req.body || {};
    const requestedLines = Array.isArray(body.lines) ? body.lines : [];
    let supplier = data.suppliers.find(row => row.id === Number(body.supplier_id));
    if (!supplier && requestedLines.length) {
      for (const row of requestedLines) {
        const stock = data.stock.find(item => item.id === Number(row.stock_id));
        const best = stock && records.Costing.cheapestSupplier(stock);
        if (best) {
          supplier = data.suppliers.find(entry => entry.id === Number(best.supplier_id));
          if (supplier) break;
        }
      }
    }
    if (!supplier) throw records.httpError(400, 'Choose a supplier, or add one');
    const lines = buildPurchaseLines(data, requestedLines, supplier.id, [], body.expected_date || '');
    const id = records.nextId(data.purchase_orders);
    const po_number = await store.allocatePurchaseOrderNumber(client);
    const total = lines.length
      ? records.Costing.round2(lines.reduce((sum, line) => sum + line.line_total, 0))
      : (Number(body.total) || 0);
    const order = {
      id, po_number, supplier: supplier.name, supplier_id: supplier.id, status: 'draft',
      total, expected_date: body.expected_date || '', notes: body.notes || '',
      delivery_terms: body.delivery_terms != null ? String(body.delivery_terms) : '', lines,
      created_at: new Date().toISOString(),
    };
    data.purchase_orders.push(order);
    res.json(presentPurchaseOrder(data, order, req.user));
  });
});

function receiptLines(order, body) {
  const requested = Array.isArray(body.lines) ? body.lines : [];
  const chosen = requested.filter(line => Number(line.quantity) > 0);
  if (!chosen.length) throw records.httpError(400, 'Enter a quantity received');
  return chosen.map(line => {
    const item = (order.lines || []).find(row => row.id === Number(line.purchase_order_line_id));
    if (!item) throw records.httpError(400, 'Purchase order line not found');
    return {
      id: line.id || null,
      purchase_order_line_id: item.id,
      stock_id: item.stock_id || null,
      quantity: Number(line.quantity),
    };
  });
}

function assignLineIds(rows, existing) {
  let next = records.nextId(existing);
  return rows.map((row, index) => ({
    id: row.id || next++,
    line_no: index,
    purchase_order_line_id: row.purchase_order_line_id || null,
    stock_id: row.stock_id || null,
    quantity: row.quantity || 0,
    sku: row.sku || '',
    name: row.name || '',
    unit_price: row.unit_price || 0,
    line_total: row.line_total || 0,
  }));
}

app.post('/api/purchase-orders/:id/receipts', authenticate, async (req, res) => {
  await withDb(res, async (data, client) => {
    const order = (data.purchase_orders || []).find(row => row.id === Number(req.params.id));
    if (!order) throw records.httpError(404, 'Purchase order not found');
    const body = req.body || {};
    const lines = assignLineIds(receiptLines(order, body).map(line => ({ ...line, id: null })), (data.goods_receipts || []).flatMap(row => row.lines || []));
    const files = driveFiles(body.files, records.nextId((data.goods_receipts || []).flatMap(row => row.files || [])));
    const receipt = {
      id: records.nextId(data.goods_receipts),
      number: await store.allocateGoodsReceiptNumber(client),
      purchase_order_id: order.id,
      received_at: body.received_at || new Date().toISOString().slice(0, 10),
      received_by: req.user.id,
      notes: String(body.notes || ''),
      created_at: new Date().toISOString(),
      lines,
      files,
    };
    data.goods_receipts.push(receipt);
    refreshPurchaseStatus(data, order);
    res.json(presentReceipt(data, receipt));
  });
});

app.put('/api/goods-receipts/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const receipt = (data.goods_receipts || []).find(row => row.id === Number(req.params.id));
    if (!receipt) throw records.httpError(404, 'Goods receipt not found');
    const order = (data.purchase_orders || []).find(row => row.id === receipt.purchase_order_id);
    if (!order) throw records.httpError(404, 'Purchase order not found');
    const body = req.body || {};
    records.assertFresh(receipt, body, 'goods receipt');
    if (body.received_at != null) receipt.received_at = String(body.received_at);
    if (body.notes != null) receipt.notes = String(body.notes);
    if (body.lines) receipt.lines = assignLineIds(receiptLines(order, body), (data.goods_receipts || []).flatMap(row => row.lines || []));
    if (body.files) receipt.files = driveFiles(body.files, records.nextId((data.goods_receipts || []).flatMap(row => row.files || [])));
    receipt.updated_at = new Date().toISOString();
    records.bumpVersion(receipt);
    refreshPurchaseStatus(data, order);
    res.json(presentReceipt(data, receipt));
  });
});

app.delete('/api/goods-receipts/:id', authenticate, deleteBusinessRecord('goods_receipt'));

function billLinesFrom(order, body) {
  const requested = Array.isArray(body.lines) && body.lines.length ? body.lines : (order.lines || []).map(line => ({
    purchase_order_line_id: line.id,
    quantity: line.quantity,
    unit_price: line.unit_price,
  }));
  return requested.map(line => {
    const item = line.purchase_order_line_id
      ? (order.lines || []).find(row => row.id === Number(line.purchase_order_line_id))
      : null;
    const quantity = Number(line.quantity);
    const unit = line.unit_price == null || line.unit_price === '' ? (item ? item.unit_price : 0) : Number(line.unit_price);
    if (!(quantity > 0)) return null;
    return {
      purchase_order_line_id: item ? item.id : (line.purchase_order_line_id || null),
      stock_id: item ? item.stock_id : (line.stock_id || null),
      sku: item ? (item.sku || '') : (line.sku || ''),
      name: item ? (item.name || '') : (line.name || ''),
      quantity,
      unit_price: Number(unit) || 0,
    };
  }).filter(Boolean);
}

app.get('/api/supplier-bills', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json((data.supplier_bills || []).map(bill => presentBill(data, bill)));
  });
});

app.get('/api/supplier-bills/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const bill = (data.supplier_bills || []).find(row => row.id === Number(req.params.id));
    if (!bill) throw records.httpError(404, 'Supplier bill not found');
    res.json(presentBill(data, bill));
  });
});

app.post('/api/purchase-orders/:id/bills', authenticate, async (req, res) => {
  await withDb(res, async (data, client) => {
    const order = (data.purchase_orders || []).find(row => row.id === Number(req.params.id));
    if (!order) throw records.httpError(404, 'Purchase order not found');
    const body = req.body || {};
    const supplier = (data.suppliers || []).find(row => row.id === (body.supplier_id ? Number(body.supplier_id) : order.supplier_id));
    const lines = assignLineIds(billLinesFrom(order, body), (data.supplier_bills || []).flatMap(row => row.lines || []));
    if (!lines.length) throw records.httpError(400, 'Add at least one bill line');
    const totals = receiving.billTotals(lines);
    const invoiceDate = body.invoice_date || new Date().toISOString().slice(0, 10);
    const bill = {
      id: records.nextId(data.supplier_bills),
      number: await store.allocateSupplierBillNumber(client),
      purchase_order_id: order.id,
      supplier_id: supplier ? supplier.id : order.supplier_id,
      supplier_invoice_number: String(body.supplier_invoice_number || '').trim(),
      invoice_date: invoiceDate,
      due_date: body.due_date || receiving.dueDate(invoiceDate, supplier && supplier.payment_terms_days),
      notes: String(body.notes || ''),
      status: 'draft',
      amount_paid: 0,
      xero_bill_id: '',
      xero_status: '',
      last_synced_at: '',
      last_error: '',
      created_at: new Date().toISOString(),
      lines,
      files: driveFiles(body.files, records.nextId((data.supplier_bills || []).flatMap(row => row.files || []))),
      ...totals,
    };
    data.supplier_bills.push(bill);
    res.json(presentBill(data, bill));
  });
});

app.put('/api/supplier-bills/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const bill = (data.supplier_bills || []).find(row => row.id === Number(req.params.id));
    if (!bill) throw records.httpError(404, 'Supplier bill not found');
    const body = req.body || {};
    records.assertFresh(bill, body, 'supplier bill');
    const order = (data.purchase_orders || []).find(row => row.id === bill.purchase_order_id) || { lines: [] };
    if (body.supplier_invoice_number != null) bill.supplier_invoice_number = String(body.supplier_invoice_number).trim();
    if (body.invoice_date != null) bill.invoice_date = String(body.invoice_date);
    if (body.due_date != null) bill.due_date = String(body.due_date);
    if (body.notes != null) bill.notes = String(body.notes);
    if (body.lines) {
      bill.lines = assignLineIds(billLinesFrom(order, body), (data.supplier_bills || []).flatMap(row => row.lines || []));
      Object.assign(bill, receiving.billTotals(bill.lines));
    }
    if (body.files) bill.files = driveFiles(body.files, records.nextId((data.supplier_bills || []).flatMap(row => row.files || [])));
    bill.updated_at = new Date().toISOString();
    records.bumpVersion(bill);
    res.json(presentBill(data, bill));
  });
});

app.delete('/api/supplier-bills/:id', authenticate, deleteBusinessRecord('supplier_bill'));

app.post('/api/supplier-bills/:id/xero', authenticate, async (req, res) => {
  let job = null;
  await store.withData(async data => {
    const bill = (data.supplier_bills || []).find(row => row.id === Number(req.params.id));
    if (!bill) throw records.httpError(404, 'Supplier bill not found');
    if (!String(bill.supplier_invoice_number || '').trim()) throw records.httpError(400, 'Enter the supplier invoice number before sending this bill to Xero.');
    const supplier = (data.suppliers || []).find(row => row.id === bill.supplier_id) || {};
    job = { settings: xero.clone(data.xero), bill: xero.clone(bill), supplier: xero.clone(supplier) };
  });
  try {
    const result = await xero.pushBill(xeroIo, job.settings, job.bill, job.supplier);
    await store.withData(async data => {
      xero.copyConnection(data.xero, job.settings);
      const bill = (data.supplier_bills || []).find(row => row.id === Number(req.params.id));
      const supplier = bill && (data.suppliers || []).find(row => row.id === bill.supplier_id);
      if (!bill) return;
      bill.xero_bill_id = result.xero_bill_id || bill.xero_bill_id || '';
      bill.xero_status = result.xero_status || '';
      bill.last_error = result.last_error || '';
      if (result.last_synced_at) bill.last_synced_at = result.last_synced_at;
      if (supplier && result.xero_contact_id) supplier.xero_contact_id = result.xero_contact_id;
      if (result.paid && bill.status !== 'paid') bill.status = 'paid';
      res.json(presentBill(data, bill));
    });
  } catch (err) {
    await store.withData(async data => {
      xero.copyConnection(data.xero, job.settings);
      const bill = (data.supplier_bills || []).find(row => row.id === Number(req.params.id));
      if (!bill) return;
      bill.last_error = err && err.message ? err.message : 'Xero sync failed';
      if (bill.xero_status !== 'AUTHORISED' && bill.xero_status !== 'PAID') bill.xero_status = 'ERROR';
    });
    sendError(res, err);
  }
});

app.get('/api/document-numbers', authenticate, async (req, res) => {
  try {
    const grn = await store.previewSeries(store.getPool(), 'receipt');
    const bil = await store.previewSeries(store.getPool(), 'bill');
    res.json({ grn, bil });
  } catch (err) { sendError(res, err); }
});

app.put('/api/document-numbers', authenticate, async (req, res) => {
  const client = await store.getPool().connect();
  try {
    await client.query('BEGIN');
    const body = req.body || {};
    if (body.grn_start != null) await store.saveSeriesStart(client, 'receipt', Number(body.grn_start));
    if (body.bil_start != null) await store.saveSeriesStart(client, 'bill', Number(body.bil_start));
    const grn = await store.previewSeries(client, 'receipt');
    const bil = await store.previewSeries(client, 'bill');
    await client.query('COMMIT');
    res.json({ grn, bil });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (rollbackErr) { /* ignore */ }
    sendError(res, err);
  } finally {
    client.release();
  }
});

function materialsForPart(data, partId) {
  const part = data.parts.find(row => row.id === Number(partId));
  if (!part) return [];
  const bom = data.boms.find(row => row.id === part.bom_id);
  if (!bom) return [];
  return (bom.lines || []).filter(line => line.stock_id).map(line => {
    const stock = data.stock.find(row => row.id === line.stock_id);
    return {
      stock_id: line.stock_id,
      sku: stock ? stock.sku : '',
      name: stock ? stock.name : '',
      unit: stock ? (stock.unit || '') : '',
      quantity: line.quantity,
    };
  });
}

app.delete('/api/manufacturing-orders/:id', authenticate, deleteBusinessRecord('manufacturing_order'));

app.get('/api/manufacturing-orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.manufacturing_orders.map(order => Object.assign({}, order, {
      materials: materialsForPart(data, order.part_id),
    })));
  });
});

app.post('/api/manufacturing-orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const { product, quantity, notes, part_id, due_date } = req.body || {};
    const id = records.nextId(data.manufacturing_orders);
    const mo_number = 'MO-' + Date.now().toString().slice(-6);
    let productName = product || '';
    let linkedPart = null;
    if (part_id) {
      linkedPart = data.parts.find(row => row.id === Number(part_id));
      if (linkedPart && !productName) productName = linkedPart.name || '';
    }
    data.manufacturing_orders.push({
      id, mo_number, product: productName, quantity: Number(quantity) || 1, status: 'planned',
      notes: notes || '', part_id: linkedPart ? linkedPart.id : null, due_date: due_date || '', created_at: new Date().toISOString(),
    });
    res.json({ id, mo_number });
  });
});

function viewSettings(body) {
  const settings = body && body.settings;
  if (settings == null) return {};
  if (typeof settings !== 'object' || Array.isArray(settings)) throw records.httpError(400, 'View settings must be an object');
  const saved = {
    filters: settings.filters && typeof settings.filters === 'object' ? settings.filters : {},
    sortKey: String(settings.sortKey || ''),
    sortDir: settings.sortDir === 'desc' ? 'desc' : 'asc',
    hidden: Array.isArray(settings.hidden) ? settings.hidden.map(key => String(key)) : [],
  };
  if (settings.mode === 'lines' || settings.mode === 'collated') saved.mode = settings.mode;
  return saved;
}

app.post('/api/print/pdf', authenticate, async (req, res) => {
  try {
    const body = req.body || {};
    const filename = pdf.safePdfName(body.filename);
    const html = String(body.html || '');
    if ((!html.includes('aston-doc') && !html.includes('sheet-page')) || html.length > 1500000) {
      return res.status(400).json({ error: 'Print content is not valid' });
    }
    const file = await pdf.htmlToPdf(html);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '"');
    res.send(file);
  } catch (err) {
    sendError(res, err);
  }
});

app.get('/api/delivery-terms', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(deliveryTerms.listDeliveryTerms(data));
  });
});

app.put('/api/delivery-terms', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(deliveryTerms.replaceDeliveryTerms(data, (req.body && req.body.terms) || []));
  });
});

app.get('/api/list-modes', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const user = (data.users || []).find(row => row.id === req.user.id);
    res.json(documentLines.listModesOf(user));
  });
});

app.put('/api/list-modes', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const user = (data.users || []).find(row => row.id === req.user.id);
    if (!user) throw records.httpError(404, 'User not found');
    const body = req.body || {};
    res.json(documentLines.applyListMode(user, String(body.module || ''), String(body.mode || '')));
  });
});

app.get('/api/saved-views', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const moduleName = String(req.query.module || '');
    const rows = (data.saved_views || []).filter(row => row.user_id === req.user.id && (!moduleName || row.module === moduleName));
    res.json(rows);
  });
});

app.post('/api/saved-views', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const body = req.body || {};
    const moduleName = String(body.module || '').trim();
    const name = String(body.name || '').trim();
    if (!moduleName || !name) throw records.httpError(400, 'A view needs a list and a name');
    data.saved_views = data.saved_views || [];
    if (data.saved_views.some(row => row.user_id === req.user.id && row.module === moduleName && row.name === name)) {
      throw records.httpError(400, 'A view with that name already exists');
    }
    const view = {
      id: records.nextId(data.saved_views),
      user_id: req.user.id,
      module: moduleName,
      name,
      settings: viewSettings(body),
      is_default: !!body.is_default,
      created_at: new Date().toISOString(),
    };
    if (view.is_default) data.saved_views.forEach(row => { if (row.user_id === view.user_id && row.module === view.module) row.is_default = false; });
    data.saved_views.push(view);
    res.json(view);
  });
});

app.put('/api/saved-views/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const view = (data.saved_views || []).find(row => row.id === parseInt(req.params.id, 10) && row.user_id === req.user.id);
    if (!view) throw records.httpError(404, 'View not found');
    const body = req.body || {};
    if (body.name != null) {
      const name = String(body.name).trim();
      if (!name) throw records.httpError(400, 'A view needs a name');
      if ((data.saved_views || []).some(row => row.id !== view.id && row.user_id === view.user_id && row.module === view.module && row.name === name)) {
        throw records.httpError(400, 'A view with that name already exists');
      }
      view.name = name;
    }
    if (body.settings != null) view.settings = viewSettings(body);
    if (body.is_default != null) {
      view.is_default = !!body.is_default;
      if (view.is_default) data.saved_views.forEach(row => { if (row.id !== view.id && row.user_id === view.user_id && row.module === view.module) row.is_default = false; });
    }
    res.json(view);
  });
});

app.delete('/api/saved-views/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const before = (data.saved_views || []).length;
    data.saved_views = (data.saved_views || []).filter(row => !(row.id === parseInt(req.params.id, 10) && row.user_id === req.user.id));
    if (data.saved_views.length === before) throw records.httpError(404, 'View not found');
    res.json({ deleted: true });
  });
});

app.get('/api/admin/backup', authenticate, requireAdmin, async (req, res) => {
  try {
    const snapshot = await backup.readSnapshot(store.getPool());
    const name = backup.filename(new Date());
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', 'attachment; filename="' + name + '"');
    const gzip = zlib.createGzip();
    gzip.pipe(res);
    gzip.end(Buffer.from(JSON.stringify(snapshot)));
  } catch (err) {
    if (!res.headersSent) sendError(res, err);
  }
});

app.get('/api/clock/branding', authenticateClock, async (req, res) => {
  try { await sendBranding(res); }
  catch (err) { sendError(res, err); }
});

app.get('/api/clock/employees', authenticateClock, async (req, res) => {
  try {
    await withAttendance(res, async data => {
      res.json((data.employees || []).filter(row => row.active !== false).map(attendance.publicEmployee));
    });
  } catch (err) { sendError(res, err); }
});

app.post('/api/clock/login', authenticateClock, async (req, res) => {
  try {
    const employeeId = Number(req.body && req.body.employee_id);
    const ip = req.ip || '';
    if (attendance.pinBlocked(employeeId, ip)) return res.status(429).json({ error: 'Too many PIN attempts. Try again later.' });
    await withAttendance(res, async data => {
      const employee = (data.employees || []).find(row => row.id === employeeId && row.active !== false);
      if (!employee || !attendance.checkPin(employee, req.body && req.body.pin)) {
        attendance.notePinFailure(employeeId, ip);
        throw records.httpError(401, 'PIN is not correct');
      }
      attendance.clearPinFailures(employeeId, ip);
      res.json({ token: issueClockSession(employee.id), status: attendance.clockStatus(data, employee.id, attendanceNow()) });
    });
  } catch (err) { sendError(res, err); }
});

app.post('/api/clock/action', authenticateClock, async (req, res) => {
  try {
    const session = clockEmployee(req);
    await withAttendance(res, async data => {
      const body = req.body || {};
      const now = attendanceNow();
      if (body.action === 'in') attendance.clockIn(data, session.employee_id, now);
      else if (body.action === 'out') attendance.clockOut(data, session.employee_id, now, false);
      else if (body.action === 'break') attendance.startBreak(data, session.employee_id, now);
      else if (body.action === 'back') attendance.endBreak(data, session.employee_id, now);
      else if (body.action === 'start') attendance.startJob(data, session.employee_id, body.works_order_id, body.operation_id, now);
      else if (body.action === 'finish') attendance.finishJob(data, session.employee_id, body.finished_qty, now);
      else throw records.httpError(400, 'Unknown clock action');
      closeClockSession(req);
      res.json({ ok: true });
    });
  } catch (err) { sendError(res, err); }
});

app.get('/api/employees', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json((data.employees || []).map(attendance.publicEmployee));
  });
});

app.post('/api/employees', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.saveEmployee(data, req.body || {}, actorName(req)));
  });
});

app.put('/api/employees/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.saveEmployee(data, Object.assign({}, req.body || {}, { id: Number(req.params.id) }), actorName(req)));
  });
});

app.get('/api/attendance/hours', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.hoursPayload(data));
  });
});

app.put('/api/attendance/hours', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.saveHours(data, req.body || {}, actorName(req)));
  });
});

app.get('/api/attendance/board', authenticate, async (req, res) => {
  try {
    await withAttendance(res, async data => {
      res.json({ now: attendanceNow().toISOString(), people: attendance.liveBoard(data, attendanceNow()) });
    });
  } catch (err) { sendError(res, err); }
});

app.get('/api/attendance/timesheet', authenticate, async (req, res) => {
  try {
    await withAttendance(res, async data => {
      const from = String(req.query.from || attendance.melbourneDate(attendanceNow()));
      const to = String(req.query.to || from);
      res.json(attendance.timesheet(data, req.query.employee_id, from, to, attendanceNow()));
    });
  } catch (err) { sendError(res, err); }
});

app.get('/api/attendance/entries', authenticate, async (req, res) => {
  try {
    await withAttendance(res, async data => {
      res.json({
        entries: data.attendance_entries || [],
        jobs: data.job_timers || [],
        audit: (data.attendance_audit || []).slice().reverse().slice(0, 100),
      });
    });
  } catch (err) { sendError(res, err); }
});

app.post('/api/attendance/entries', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.saveEntry(data, req.body || {}, actorName(req)));
  });
});

app.put('/api/attendance/entries/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.saveEntry(data, Object.assign({}, req.body || {}, { id: Number(req.params.id) }), actorName(req)));
  });
});

app.delete('/api/attendance/entries/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    attendance.deleteEntry(data, req.params.id, actorName(req));
    res.json({ deleted: true });
  });
});

app.post('/api/attendance/jobs', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.saveJob(data, req.body || {}, actorName(req)));
  });
});

app.put('/api/attendance/jobs/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.saveJob(data, Object.assign({}, req.body || {}, { id: Number(req.params.id) }), actorName(req)));
  });
});

app.delete('/api/attendance/jobs/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    attendance.deleteJob(data, req.params.id, actorName(req));
    res.json({ deleted: true });
  });
});

app.get('/api/attendance/reviews', authenticate, async (req, res) => {
  try {
    await withAttendance(res, async data => {
      res.json(attendance.reviewList(data, req.query.from, req.query.to, attendanceNow()));
    });
  } catch (err) { sendError(res, err); }
});

app.post('/api/attendance/reviews', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.saveReview(data, req.body || {}, actorName(req)));
  });
});

app.delete('/api/attendance/reviews/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    attendance.deleteReview(data, req.params.id, actorName(req));
    res.json({ deleted: true });
  });
});

app.get('/api/attendance/leave/suggestions', authenticate, async (req, res) => {
  try {
    await withAttendance(res, async data => {
      res.json(attendance.leaveSuggestions(data, req.query.from, req.query.to, attendanceNow()));
    });
  } catch (err) { sendError(res, err); }
});

app.get('/api/attendance/leave', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.leave_entries || []);
  });
});

app.post('/api/attendance/leave', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.saveLeave(data, req.body || {}, actorName(req)));
  });
});

app.put('/api/attendance/leave/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.saveLeave(data, Object.assign({}, req.body || {}, { id: Number(req.params.id) }), actorName(req)));
  });
});

app.delete('/api/attendance/leave/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    attendance.deleteLeave(data, req.params.id, actorName(req));
    res.json({ deleted: true });
  });
});

app.get('/api/attendance/holidays', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.public_holidays || []);
  });
});

app.post('/api/attendance/holidays', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(attendance.saveHoliday(data, req.body || {}, actorName(req)));
  });
});

app.delete('/api/attendance/holidays/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    attendance.deleteHoliday(data, req.params.id, actorName(req));
    res.json({ deleted: true });
  });
});

app.get('/api/pickup/branding', authenticatePickup, async (req, res) => {
  try { await sendBranding(res); }
  catch (err) { sendError(res, err); }
});

app.get('/api/pickup/status', authenticatePickup, async (req, res) => {
  await withDb(res, async data => {
    res.json({
      signed_in: true,
      drive_connected: !!(data.google_drive && data.google_drive.refresh_token_enc),
    });
  });
});

app.get('/api/pickup/dockets', authenticatePickup, async (req, res) => {
  await withDb(res, async data => {
    const query = String(req.query.q || '').trim().toLowerCase();
    const rows = (data.delivery_dockets || []).filter(pickup.awaitingPickup).map(docket => pickup.listDocket(data, docket));
    res.json(query ? rows.filter(row => [row.number, row.customer_name, row.order_number].join(' ').toLowerCase().includes(query)) : rows);
  });
});

app.get('/api/pickup/dockets/:id', authenticatePickup, async (req, res) => {
  await withDb(res, async data => {
    const docket = (data.delivery_dockets || []).find(row => row.id === Number(req.params.id));
    if (!docket || !pickup.awaitingPickup(docket)) throw records.httpError(404, 'Delivery docket not found');
    res.json(pickup.detailDocket(data, docket));
  });
});

app.get('/api/pickup/dockets/:id/photos', authenticatePickup, async (req, res) => {
  try {
    let settings;
    let docketNumber = '';
    await store.withRead(async data => {
      settings = Object.assign({}, data.google_drive || pickup.blankDrive());
      const docket = (data.delivery_dockets || []).find(row => row.id === Number(req.params.id));
      if (!docket || !pickup.awaitingPickup(docket)) throw records.httpError(404, 'Delivery docket not found');
      docketNumber = docket.number || ('docket-' + docket.id);
    });
    if (!settings.refresh_token_enc) return res.json([]);
    const files = await googleDrive.listDocketPhotos(driveIo, settings, docketNumber);
    res.json(files.map(file => ({ index: file.index, name: file.name })));
  } catch (err) {
    sendError(res, err);
  }
});

app.get('/api/pickup/dockets/:id/photos/:index', authenticatePickup, async (req, res) => {
  const index = Number(req.params.index);
  if (!Number.isInteger(index) || index < 1 || index > 10) {
    return res.status(400).json({ error: 'Photo number must be between 1 and 10' });
  }
  try {
    let settings;
    let docketNumber = '';
    await store.withRead(async data => {
      settings = Object.assign({}, data.google_drive || pickup.blankDrive());
      const docket = (data.delivery_dockets || []).find(row => row.id === Number(req.params.id));
      if (!docket || !pickup.awaitingPickup(docket)) throw records.httpError(404, 'Delivery docket not found');
      docketNumber = docket.number || ('docket-' + docket.id);
    });
    if (!settings.refresh_token_enc) throw records.httpError(400, 'Google Drive is not connected');
    const files = await googleDrive.listDocketPhotos(driveIo, settings, docketNumber);
    const file = files.find(row => row.index === index);
    if (!file) throw records.httpError(404, 'Photo not found');
    const downloaded = await googleDrive.downloadFile(driveIo, settings, file.id);
    res.setHeader('Content-Type', downloaded.mime || 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.send(downloaded.buffer);
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/pickup/dockets/:id/photos', authenticatePickup, async (req, res) => {
  const index = Number(req.body && req.body.index);
  if (!Number.isInteger(index) || index < 1 || index > 10) {
    return res.status(400).json({ error: 'Photo number must be between 1 and 10' });
  }
  let photo;
  try {
    photo = pickup.readPhoto(req.body && req.body.photo);
    if (!photo) throw records.httpError(400, 'Photo is missing');
  } catch (err) {
    return sendError(res, err);
  }
  try {
    let settings;
    let docketNumber = '';
    await store.withRead(async data => {
      settings = Object.assign({}, data.google_drive || pickup.blankDrive());
      const docket = (data.delivery_dockets || []).find(row => row.id === Number(req.params.id));
      if (!docket || !pickup.awaitingPickup(docket)) throw records.httpError(404, 'Delivery docket not found');
      docketNumber = docket.number || ('docket-' + docket.id);
    });
    if (!settings.refresh_token_enc) throw records.httpError(400, 'Google Drive is not connected');
    const uploaded = await googleDrive.uploadPhoto(driveIo, settings, pickup.photoFileName(docketNumber, index), photo);
    await store.withData(async data => {
      data.google_drive = Object.assign(pickup.blankDrive(), data.google_drive, {
        folder_id: settings.folder_id,
        folder_url: settings.folder_url,
      });
      const docket = (data.delivery_dockets || []).find(row => row.id === Number(req.params.id));
      if (docket && pickup.awaitingPickup(docket) && !docket.photos_saved_at) {
        docket.photos_saved_at = new Date().toISOString();
      }
    });
    res.json({ ok: true, index, name: pickup.photoFileName(docketNumber, index), existed: !!uploaded.existed, photos_saved: true });
  } catch (err) {
    const status = err.status || 502;
    res.status(status).json({ error: err.message || 'Photo upload failed', retry: true });
  }
});

app.post('/api/pickup/dockets/:id/sign', authenticatePickup, async (req, res) => {
  const body = req.body || {};
  const collector = String(body.collector_name || '').trim();
  if (!collector) return res.status(400).json({ error: 'Enter the collector name' });
  let signature;
  try {
    signature = pickup.readSignature(body.signature);
  } catch (err) {
    return sendError(res, err);
  }
  await withDb(res, async data => {
    const docket = (data.delivery_dockets || []).find(row => row.id === Number(req.params.id));
    if (!docket) throw records.httpError(404, 'Delivery docket not found');
    if (docket.signed_at || docket.status === 'delivered' || docket.status === 'cancelled') {
      throw records.httpError(409, 'This docket has already been signed');
    }
    docket.collector_name = collector;
    docket.signature_png = signature;
    docket.signed_at = new Date().toISOString();
    docket.status = 'delivered';
    if (req.user && req.user.id) data._actor = req.user.id;
    const order = (data.orders || []).find(row => row.id === docket.order_id);
    if (order) fulfilment.rollupOrder(data, order);
    fulfilment.refreshInvoiceDeliveryDates(data, docket.order_id);
    res.json({ ok: true, number: docket.number, signed_at: docket.signed_at });
  });
});

app.get('/api/google-drive', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(googleDrive.publicView(data.google_drive));
  });
});

app.post('/api/google-drive/connect', authenticate, async (req, res) => {
  await withDb(res, async data => {
    data.google_drive = Object.assign(pickup.blankDrive(), data.google_drive);
    const begun = googleDrive.beginConnect(data.google_drive);
    res.json({ url: begun.url });
  });
});

app.get('/api/google-drive/callback', async (req, res) => {
  try {
    let settings;
    await store.withData(async data => { settings = Object.assign(pickup.blankDrive(), data.google_drive); });
    if (!xero.safeEqual(settings.oauth_state, req.query.state || '') || !req.query.code) {
      res.status(400).type('text').send('Google Drive connection was not completed.');
      return;
    }
    const access = await googleDrive.exchangeCode(driveIo, settings, req.query.code || '');
    await googleDrive.ensureFolder(driveIo, settings, access);
    await store.withData(async data => { data.google_drive = settings; });
    res.redirect('/#pickup');
  } catch (err) {
    console.error('Google Drive callback failed', err && err.message);
    try {
      await store.withData(async data => {
        data.google_drive = Object.assign(pickup.blankDrive(), data.google_drive, { last_error: 'Reconnect', oauth_state: '' });
      });
    } catch (saveErr) { /* ignore */ }
    res.redirect('/#pickup');
  }
});

app.get('/pickup', (req, res) => res.sendFile(path.join(__dirname, 'public', 'pickup.html')));
app.get('/clock', (req, res) => res.sendFile(path.join(__dirname, 'public', 'clock.html')));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

if (require.main === module) {
  ready.then(() => {
    app.listen(PORT, '0.0.0.0', () => console.log('Faber-X running on port ' + PORT));
    setInterval(() => { pollXeroPayments(); }, 15 * 60 * 1000);
    setInterval(() => {
      store.withData(async data => {
        records.ensureShape(data);
        attendance.ensureAttendance(data);
        attendance.applyRules(data, new Date());
      }).catch(err => console.error('Attendance check failed', err && err.message));
    }, 60 * 1000);
  }).catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { app, ready, store, ensureAdminUser, setDriveIo(io) { driveIo = io || googleDrive.createIo({}); } };
