const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const path = require('path');
const DxfParser = require('dxf-parser');
const records = require('./lib/records');
const store = require('./lib/persist');
const { applySearch } = require('./lib/search');
const { normalizeCustomer, customerFieldErrors } = require('./public/customer-validation');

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
  });
}

const ready = initDB();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

if (process.env.NODE_ENV !== 'test') {
  // Login is the brute-force target. The app itself fires several calls per screen,
  // so the general cap stays high enough that one person quoting all day is not locked out.
  app.use('/api/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }));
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
  data.users = [{ id: 1, username: 'admin', password: bcrypt.hashSync('admin123', 10), role: 'admin', password_changed_at: null }];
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
    const found = await store.query('SELECT password_changed_at FROM users WHERE id = $1', [req.user.id]);
    if (!found.rows.length || pwdStamp(found.rows[0].password_changed_at) !== pwdStamp(req.user.pwd)) {
      return res.status(401).json({ error: 'Invalid token' });
    }
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
};

function sendError(res, err) {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  const body = { error: status >= 500 ? 'Request failed' : err.message };
  if (err.order_id) body.order_id = err.order_id;
  if (err.order_number) body.order_number = err.order_number;
  res.status(status).json(body);
}

async function withDb(res, fn) {
  let payload;
  let statusCode = 200;
  const sendJson = res.json.bind(res);
  const sendStatus = res.status.bind(res);
  res.json = (body) => { payload = body; return res; };
  res.status = (code) => { statusCode = code; return res; };
  const restore = () => { res.json = sendJson; res.status = sendStatus; };
  try {
    await store.withData(async (data, client) => {
      records.ensureShape(data);
      await fn(data, client);
    });
    restore();
    if (payload !== undefined) sendStatus(statusCode).json(payload);
  } catch (err) {
    restore();
    if (!res.headersSent) sendError(res, err);
  }
}

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body || {};
  const data = await store.loadState();
  const user = (data.users || []).find(row => row.username === username);
  if (!user || !bcrypt.compareSync(password || '', user.password)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  const token = jwt.sign({
    id: user.id, username: user.username, role: user.role, pwd: pwdStamp(user.password_changed_at),
  }, JWT_SECRET, { expiresIn: '8h' });
  res.json({ token, user: { username: user.username, role: user.role } });
});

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
    res.json({ ok: true });
  });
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
    res.json(applySearch(req, data.customers, row => [row.number, row.name, row.company, row.contact, row.email]));
  });
});

app.post('/api/customers', authenticate, async (req, res) => {
  const customerData = normalizeCustomer(req.body);
  const fields = customerFieldErrors(customerData);
  if (Object.keys(fields).length) {
    return res.status(400).json({ error: 'Please fix the highlighted fields.', fields });
  }
  await withDb(res, async (data, client) => {
    const number = await store.allocateCustomerNumber(client);
    const customer = Object.assign({ id: records.nextId(data.customers), number, created_at: new Date().toISOString() }, customerData);
    data.customers.push(customer);
    res.json(customer);
  });
});

app.put('/api/customers/:id', authenticate, async (req, res) => {
  const customerData = normalizeCustomer(req.body);
  const fields = customerFieldErrors(customerData);
  if (Object.keys(fields).length) {
    return res.status(400).json({ error: 'Please fix the highlighted fields.', fields });
  }
  await withDb(res, async data => {
    const customer = data.customers.find(row => row.id === parseInt(req.params.id, 10));
    if (!customer) throw records.httpError(404, 'Customer not found');
    Object.assign(customer, customerData);
    res.json(customer);
  });
});

app.get('/api/suppliers', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(applySearch(req, data.suppliers, row => [row.number, row.name, row.company, row.contact, row.email]));
  });
});

app.post('/api/suppliers', authenticate, async (req, res) => {
  const supplierData = normalizeCustomer(req.body);
  delete supplierData.drive_url;
  delete supplierData.drive_path;
  const fields = customerFieldErrors(supplierData);
  if (Object.keys(fields).length) {
    return res.status(400).json({ error: 'Please fix the highlighted fields.', fields });
  }
  await withDb(res, async (data, client) => {
    const number = await store.allocateSupplierNumber(client);
    const supplier = Object.assign({ id: records.nextId(data.suppliers), number, created_at: new Date().toISOString() }, supplierData);
    data.suppliers.push(supplier);
    res.json(supplier);
  });
});

app.put('/api/suppliers/:id', authenticate, async (req, res) => {
  const supplierData = normalizeCustomer(req.body);
  delete supplierData.drive_url;
  delete supplierData.drive_path;
  const fields = customerFieldErrors(supplierData);
  if (Object.keys(fields).length) {
    return res.status(400).json({ error: 'Please fix the highlighted fields.', fields });
  }
  await withDb(res, async data => {
    const supplier = data.suppliers.find(row => row.id === parseInt(req.params.id, 10));
    if (!supplier) throw records.httpError(404, 'Supplier not found');
    Object.assign(supplier, supplierData);
    res.json(supplier);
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
    const part = records.upsertPart(data, Object.assign({}, req.body, { part_id: existing.id }), req.user.username);
    res.json(records.presentPart(data, part));
  });
});

app.delete('/api/parts/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const removed = records.deletePart(data, req.params.id);
    if (!removed) throw records.httpError(404, 'Part not found');
    res.json({ deleted: true });
  });
});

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
    const quoteNumber = await store.allocateQuoteNumber(client);
    const quote = records.saveQuote(data, null, req.body || {}, req.user.username, quoteNumber);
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

app.delete('/api/quotes/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const removed = records.deleteQuote(data, req.params.id);
    if (!removed) throw records.httpError(404, 'Quote not found');
    res.json({ deleted: true });
  });
});

app.post('/api/quotes/:id/convert', authenticate, async (req, res) => {
  await withDb(res, async (data, client) => {
    const quote = data.quotes.find(row => row.id === parseInt(req.params.id, 10));
    if (!quote) throw records.httpError(404, 'Quote not found');
    const orderNumber = await store.allocateOrderNumber(client);
    const order = records.convertQuoteToOrder(data, quote, req.body || {}, orderNumber);
    res.json(records.presentOrder(data, order));
  });
});

app.get('/api/orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.orders.map(order => records.presentOrder(data, order)));
  });
});

app.get('/api/orders/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const order = data.orders.find(row => row.id === parseInt(req.params.id, 10));
    if (!order) throw records.httpError(404, 'Order not found');
    res.json(records.presentOrder(data, order));
  });
});

app.post('/api/orders', authenticate, async (req, res) => {
  await withDb(res, async (data, client) => {
    const orderNumber = await store.allocateOrderNumber(client);
    const order = records.saveOrder(data, null, req.body || {}, orderNumber);
    res.json(records.presentOrder(data, order));
  });
});

app.put('/api/orders/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const existing = data.orders.find(row => row.id === parseInt(req.params.id, 10));
    if (!existing) throw records.httpError(404, 'Order not found');
    const order = records.saveOrder(data, existing, req.body || {});
    res.json(records.presentOrder(data, order));
  });
});

app.get('/api/invoices', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.invoices.map(invoice => {
      const customer = data.customers.find(row => row.id === invoice.customer_id);
      return Object.assign({}, invoice, {
        customer_name: customer ? customer.name : '-',
        customer_number: customer ? (customer.number || '') : '',
      });
    }));
  });
});

app.post('/api/invoices', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const { customer_id, total, notes, due_date } = req.body || {};
    const id = records.nextId(data.invoices);
    const invoice_number = 'INV-' + Date.now().toString().slice(-6);
    data.invoices.push({
      id, invoice_number, customer_id: customer_id ? Number(customer_id) : null,
      status: 'unpaid', total: Number(total) || 0, notes: notes || '', due_date: due_date || '',
      created_at: new Date().toISOString(),
    });
    res.json({ id, invoice_number });
  });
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

function buildPurchaseLines(data, bodyLines, supplierId) {
  let nextId = nextNestedId((data.purchase_orders || []).flatMap(order => order.lines || []));
  return (bodyLines || []).map(row => {
    const stock = data.stock.find(item => item.id === Number(row.stock_id));
    if (!stock) throw records.httpError(400, 'Material not found');
    const best = records.Costing.cheapestSupplier(stock);
    const offer = (stock.suppliers || []).find(entry => Number(entry.supplier_id) === Number(supplierId));
    let unit = row.unit_price;
    if (unit == null || unit === '') unit = offer ? offer.price : (best ? best.price : stock.cost);
    unit = Number(unit) || 0;
    const quantity = Number(row.quantity) > 0 ? Number(row.quantity) : 1;
    return {
      id: nextId++,
      stock_id: stock.id,
      sku: stock.sku || '',
      name: stock.name || '',
      quantity,
      unit_price: unit,
      line_total: records.Costing.round2(quantity * unit),
      supplier_part_no: offer ? (offer.supplier_part_no || '') : '',
    };
  });
}

function presentPurchaseOrder(data, order) {
  const supplier = data.suppliers.find(row => row.id === order.supplier_id);
  const lines = order.lines || [];
  const advice = poCheaperHints(data, lines, order.supplier_id);
  return Object.assign({}, order, {
    supplier: supplier ? supplier.name : (order.supplier || ''),
    supplier_number: supplier ? supplier.number : '',
    lines,
    groups: advice.groups,
    cheaper: advice.cheaper,
  });
}

app.get('/api/purchase-orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.purchase_orders.map(order => presentPurchaseOrder(data, order)));
  });
});

app.post('/api/purchase-orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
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
    const lines = buildPurchaseLines(data, requestedLines, supplier.id);
    const id = records.nextId(data.purchase_orders);
    const po_number = 'PO-' + Date.now().toString().slice(-6);
    const total = lines.length
      ? records.Costing.round2(lines.reduce((sum, line) => sum + line.line_total, 0))
      : (Number(body.total) || 0);
    const order = {
      id, po_number, supplier: supplier.name, supplier_id: supplier.id, status: 'draft',
      total, expected_date: body.expected_date || '', notes: body.notes || '', lines,
      created_at: new Date().toISOString(),
    };
    data.purchase_orders.push(order);
    res.json(presentPurchaseOrder(data, order));
  });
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
      if (linkedPart && !productName) productName = linkedPart.number + ' ' + linkedPart.name;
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
  return {
    filters: settings.filters && typeof settings.filters === 'object' ? settings.filters : {},
    sortKey: String(settings.sortKey || ''),
    sortDir: settings.sortDir === 'desc' ? 'desc' : 'asc',
    hidden: Array.isArray(settings.hidden) ? settings.hidden.map(key => String(key)) : [],
  };
}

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

app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

if (require.main === module) {
  ready.then(() => {
    app.listen(PORT, '0.0.0.0', () => console.log('APRP running on port ' + PORT));
  }).catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { app, ready, store, ensureAdminUser };
