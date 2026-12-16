const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const DxfParser = require('dxf-parser');
const { Low } = require('lowdb');
const { JSONFile } = require('lowdb/node');
const records = require('./lib/records');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'fab-erp-secure-key-change-in-production';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'db.json');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const PARTS_UPLOAD_DIR = path.join(UPLOADS_DIR, 'parts');

fs.mkdirSync(PARTS_UPLOAD_DIR, { recursive: true });

const adapter = new JSONFile(DB_PATH);
const db = new Low(adapter, {
  users: [],
  customers: [],
  quotes: [],
  quote_items: [],
  orders: [],
  invoices: [],
  stock: [],
  purchase_orders: [],
  manufacturing_orders: [],
  boms: [],
  routings: [],
  parts: [],
  product_groups: [],
  workstation_groups: [],
  sequences: {},
  rates: records.DEFAULT_RATES.map(rate => Object.assign({}, rate)),
});

async function initDB() {
  await db.read();
  if (!db.data) db.data = {};
  const shaped = records.ensureShape(db.data);
  let changed = shaped;
  if (!db.data.users.length) {
    db.data.users.push({ id: 1, username: 'admin', password: bcrypt.hashSync('admin123', 10), role: 'admin' });
    changed = true;
  }
  if (records.ensureExample(db.data)) changed = true;
  if (changed) await db.write();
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
  dest: UPLOADS_DIR,
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (path.extname(file.originalname).toLowerCase() === '.dxf') cb(null, true);
    else cb(new Error('Only DXF files allowed'));
  }
});

const partUpload = multer({
  dest: PARTS_UPLOAD_DIR,
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.dxf'];
    if (allowed.includes(path.extname(file.originalname).toLowerCase())) cb(null, true);
    else cb(new Error('Upload a PDF, image, or DXF'));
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
  try {
    await db.read();
    records.ensureShape(db.data);
    const result = await fn(db.data);
    return result;
  } catch (err) {
    sendError(res, err);
    return undefined;
  }
}

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body || {};
  await db.read();
  const user = (db.data.users || []).find(row => row.username === username);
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
    await db.write();
    res.json({ updated: !!rate, rate });
  });
});

app.get('/api/workstation-groups', authenticate, async (req, res) => {
  await withDb(res, async data => { res.json(data.workstation_groups); });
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
    await db.write();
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
    await db.write();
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
    await db.write();
    res.json({ deleted: true });
  });
});

app.get('/api/product-groups', authenticate, async (req, res) => {
  await withDb(res, async data => { res.json(data.product_groups); });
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
    await db.write();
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
    await db.write();
    res.json(group);
  });
});

app.post('/api/ap-laser/parse-dxf', authenticate, dxfUpload.single('dxf'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  try {
    const content = fs.readFileSync(req.file.path, 'utf8');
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
    fs.unlinkSync(req.file.path);
    res.json({ cutLength: Math.round(cutLength * 100) / 100, pierces, entityCount: (dxf.entities || []).length, utilisation: 0.78 });
  } catch (e) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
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
  await withDb(res, async data => { res.json(data.customers); });
});

app.post('/api/customers', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const { name, email, phone, company, address, notes } = req.body || {};
    if (!String(name || '').trim()) throw records.httpError(400, 'Customer name is required');
    const id = records.nextId(data.customers);
    const customer = {
      id, name: String(name).trim(), email: email || '', phone: phone || '',
      company: company || '', address: address || '', notes: notes || '',
      created_at: new Date().toISOString(),
    };
    data.customers.push(customer);
    await db.write();
    res.json(customer);
  });
});

app.get('/api/parts', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.parts.map(part => records.presentPart(data, part)));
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
    await db.write();
    res.json(records.presentPart(data, part));
  });
});

app.put('/api/parts/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const existing = data.parts.find(row => row.id === parseInt(req.params.id, 10));
    if (!existing) throw records.httpError(404, 'Part not found');
    const part = records.upsertPart(data, Object.assign({}, req.body, { part_id: existing.id }), req.user.username);
    await db.write();
    res.json(records.presentPart(data, part));
  });
});

app.delete('/api/parts/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const removed = records.deletePart(data, req.params.id);
    if (!removed) throw records.httpError(404, 'Part not found');
    await db.write();
    res.json({ deleted: true });
  });
});

app.post('/api/parts/:id/files', authenticate, partUpload.single('file'), async (req, res) => {
  try {
    await db.read();
    const part = db.data.parts.find(row => row.id === parseInt(req.params.id, 10));
    if (!part) {
      if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      return res.status(404).json({ error: 'Part not found' });
    }
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    if (!Array.isArray(part.files)) part.files = [];
    const file = {
      id: records.nextId(part.files),
      name: req.file.originalname,
      stored_path: req.file.path,
      mime: req.file.mimetype,
      created_at: new Date().toISOString(),
    };
    part.files.push(file);
    await db.write();
    res.json({ id: file.id, name: file.name, created_at: file.created_at });
  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    sendError(res, err);
  }
});

app.post('/api/parts/:id/files/link', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const part = data.parts.find(row => row.id === parseInt(req.params.id, 10));
    if (!part) throw records.httpError(404, 'Part not found');
    const name = String((req.body && req.body.name) || '').trim();
    if (!name) throw records.httpError(400, 'File name is required');
    if (!Array.isArray(part.files)) part.files = [];
    const file = { id: records.nextId(part.files), name, stored_path: null, created_at: new Date().toISOString() };
    part.files.push(file);
    await db.write();
    res.json(file);
  });
});

app.get('/api/parts/:id/files/:fileId', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const part = data.parts.find(row => row.id === parseInt(req.params.id, 10));
    if (!part) throw records.httpError(404, 'Part not found');
    const file = (part.files || []).find(row => row.id === parseInt(req.params.fileId, 10));
    if (!file) throw records.httpError(404, 'File not found');
    if (!file.stored_path) throw records.httpError(404, 'File is a reference only (not uploaded)');
    const stored = path.resolve(file.stored_path);
    if (!stored.startsWith(path.resolve(PARTS_UPLOAD_DIR))) throw records.httpError(404, 'File not found');
    if (!fs.existsSync(stored)) throw records.httpError(404, 'File is missing on disk');
    res.download(stored, file.name);
  });
});

app.get('/api/boms', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.boms.map(bom => {
      const part = data.parts.find(row => row.id === bom.part_id);
      const presented = part ? records.presentPart(data, part) : null;
      return Object.assign({}, bom, {
        part_number: part ? part.number : '',
        part_name: part ? part.name : '',
        cost: presented ? presented.bom_cost : 0,
      });
    }));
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
    res.json(data.routings.map(routing => {
      const part = data.parts.find(row => row.id === routing.part_id);
      const presented = part ? records.presentPart(data, part) : null;
      return Object.assign({}, routing, {
        part_number: part ? part.number : '',
        part_name: part ? part.name : '',
        cost: presented ? presented.routing_cost : 0,
        minutes: presented ? presented.routing_minutes : 0,
      });
    }));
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

app.post('/api/quotes', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const quote = records.saveQuote(data, null, req.body || {}, req.user.username);
    await db.write();
    res.json(records.presentQuote(data, quote));
  });
});

app.put('/api/quotes/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const quote = data.quotes.find(row => row.id === parseInt(req.params.id, 10));
    if (!quote) throw records.httpError(404, 'Quote not found');
    records.saveQuote(data, quote, req.body || {}, req.user.username);
    await db.write();
    res.json(records.presentQuote(data, quote));
  });
});

app.delete('/api/quotes/:id', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const removed = records.deleteQuote(data, req.params.id);
    if (!removed) throw records.httpError(404, 'Quote not found');
    await db.write();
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
    await db.write();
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
    await db.write();
    res.json({ id, invoice_number });
  });
});

app.get('/api/stock', authenticate, async (req, res) => {
  await withDb(res, async data => {
    res.json(data.stock.map(item => {
      const group = data.product_groups.find(row => row.id === item.product_group_id);
      return Object.assign({}, item, {
        product_group_code: group ? group.code : '',
        product_group_name: group ? group.name : '',
      });
    }));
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
    await db.write();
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
    await db.write();
    res.json(item);
  });
});

app.get('/api/purchase-orders', authenticate, async (req, res) => {
  await withDb(res, async data => { res.json(data.purchase_orders); });
});

app.post('/api/purchase-orders', authenticate, async (req, res) => {
  await withDb(res, async data => {
    const { supplier, total, expected_date, notes } = req.body || {};
    const id = records.nextId(data.purchase_orders);
    const po_number = 'PO-' + Date.now().toString().slice(-6);
    data.purchase_orders.push({
      id, po_number, supplier: supplier || '', status: 'draft', total: Number(total) || 0,
      expected_date: expected_date || '', notes: notes || '', created_at: new Date().toISOString(),
    });
    await db.write();
    res.json({ id, po_number });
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
    await db.write();
    res.json({ id, mo_number });
  });
});

app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

if (require.main === module) {
  ready.then(() => {
    app.listen(PORT, '0.0.0.0', () => console.log('FAB ERP running on port ' + PORT));
  }).catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { app, ready, db };
