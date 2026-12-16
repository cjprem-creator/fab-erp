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
    if (!data.users.length) {
      data.users.push({ id: 1, username: 'admin', password: bcrypt.hashSync('admin123', 10), role: 'admin' });
    }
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

const authenticate = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
};

function sendError(res, err) {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Request failed' : err.message });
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
  const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '8h' });
  res.json({ token, user: { username: user.username, role: user.role } });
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
      return Object.assign({}, quote, {
        customer_name: customer ? customer.name : '-',
        customer_number: customer ? (customer.number || '') : '',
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

app.get('/api/orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.orders.map(order => {
      const customer = data.customers.find(row => row.id === order.customer_id);
      const part = order.part_id ? data.parts.find(row => row.id === order.part_id) : null;
      return Object.assign({}, order, {
        customer_name: customer ? customer.name : '-',
        part_number: part ? part.number : (order.part_number || ''),
        part_name: part ? part.name : (order.part_name || ''),
      });
    }));
  });
});

app.post('/api/orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const body = req.body || {};
    const id = records.nextId(data.orders);
    const order_number = 'CO-' + Date.now().toString().slice(-6);
    let total = Number(body.total) || 0;
    let part_id = null;
    let part_number = '';
    let part_name = '';
    const quantity = Number(body.quantity) > 0 ? Number(body.quantity) : null;
    if (body.part_id) {
      const part = data.parts.find(row => row.id === Number(body.part_id));
      if (!part) throw records.httpError(400, 'Part not found');
      part_id = part.id;
      part_number = part.number;
      part_name = part.name;
      if (body.total == null || body.total === '') {
        const cost = records.orderAmountForPart(data, part, quantity || 1);
        total = cost.totalCost;
      }
    }
    const order = {
      id, order_number, customer_id: body.customer_id ? Number(body.customer_id) : null,
      status: 'confirmed', total, notes: body.notes || '', due_date: body.due_date || '',
      part_id, part_number, part_name, quantity,
      created_at: new Date().toISOString(),
    };
    data.orders.push(order);
    res.json({ id, order_number, total, part_number });
  });
});

app.get('/api/invoices', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.invoices.map(invoice => {
      const customer = data.customers.find(row => row.id === invoice.customer_id);
      return Object.assign({}, invoice, { customer_name: customer ? customer.name : '-' });
    }));
  });
});

app.post('/api/invoices', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const { customer_id, total, notes } = req.body || {};
    const id = records.nextId(data.invoices);
    const invoice_number = 'INV-' + Date.now().toString().slice(-6);
    data.invoices.push({
      id, invoice_number, customer_id: customer_id ? Number(customer_id) : null,
      status: 'unpaid', total: Number(total) || 0, notes: notes || '',
      created_at: new Date().toISOString(),
    });
    res.json({ id, invoice_number });
  });
});

app.get('/api/stock', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const rows = data.stock.map(item => {
      const group = data.product_groups.find(row => row.id === item.product_group_id);
      return Object.assign({}, item, {
        product_group_code: group ? group.code : '',
        product_group_name: group ? group.name : '',
      });
    });
    res.json(applySearch(req, rows, row => [row.sku, row.name, row.product_group_code, row.product_group_name]));
  });
});

app.post('/api/stock', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const body = req.body || {};
    if (!String(body.name || '').trim()) throw records.httpError(400, 'Stock name is required');
    const id = records.nextId(data.stock);
    const onHand = Number(body.on_hand) || 0;
    data.stock.push({
      id,
      name: String(body.name).trim(),
      sku: body.sku || '',
      on_hand: onHand,
      available: body.available != null ? Number(body.available) : onHand,
      location: body.location || 'Main',
      unit: body.unit || 'pcs',
      cost: Number(body.cost) || 0,
      product_group_id: body.product_group_id ? Number(body.product_group_id) : null,
      created_at: new Date().toISOString(),
    });
    res.json({ id });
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
    if (body.product_group_id !== undefined) item.product_group_id = body.product_group_id ? Number(body.product_group_id) : null;
    res.json(item);
  });
});

function presentPurchaseOrder(data, order) {
  const supplier = data.suppliers.find(row => row.id === order.supplier_id);
  return Object.assign({}, order, {
    supplier: supplier ? supplier.name : (order.supplier || ''),
    supplier_number: supplier ? supplier.number : '',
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
    const supplier = data.suppliers.find(row => row.id === Number(body.supplier_id));
    if (!supplier) throw records.httpError(400, 'Choose a supplier, or add one');
    const id = records.nextId(data.purchase_orders);
    const po_number = 'PO-' + Date.now().toString().slice(-6);
    const order = {
      id, po_number, supplier: supplier.name, supplier_id: supplier.id, status: 'draft',
      total: Number(body.total) || 0, expected_date: body.expected_date || '', notes: body.notes || '',
      created_at: new Date().toISOString(),
    };
    data.purchase_orders.push(order);
    res.json(presentPurchaseOrder(data, order));
  });
});

app.get('/api/manufacturing-orders', authenticate, async (req, res) => {
  await withDb(res, async data => { res.json(data.manufacturing_orders); });
});

app.post('/api/manufacturing-orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const { product, quantity, notes, part_id } = req.body || {};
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
      notes: notes || '', part_id: linkedPart ? linkedPart.id : null, created_at: new Date().toISOString(),
    });
    res.json({ id, mo_number });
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

module.exports = { app, ready, store };
