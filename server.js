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
const { normalizeCustomer, customerFieldErrors } = require('./public/customer-validation');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'fab-erp-secure-key-change-in-production';

const file = path.join(__dirname, 'db.json');
const adapter = new JSONFile(file);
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
  rates: [
    { id: 1, name: 'Laser Rate', value: 2.20, unit: '$/min', category: 'laser' },
    { id: 2, name: 'Setup Fee', value: 80, unit: '$', category: 'laser' },
    { id: 3, name: 'Utilisation Default', value: 0.78, unit: '%', category: 'laser' },
    { id: 4, name: 'Mild Steel Cost', value: 3.20, unit: '$/kg', category: 'material' },
    { id: 5, name: 'Stainless Cost', value: 8.50, unit: '$/kg', category: 'material' },
    { id: 6, name: 'Aluminium Cost', value: 11.00, unit: '$/kg', category: 'material' }
  ]
});

async function initDB() {
  await db.read();
  if (!db.data.users.length) {
    const hash = bcrypt.hashSync('admin123', 10);
    db.data.users.push({ id: 1, username: 'admin', password: hash, role: 'admin' });
    await db.write();
  }
}
initDB();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 100 });
app.use('/api/', limiter);

const upload = multer({
  dest: 'uploads/',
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

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  await db.read();
  const user = db.data.users.find(u => u.username === username);
  if (!user || !bcrypt.compareSync(password, user.password)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '8h' });
  res.json({ token, user: { username: user.username, role: user.role } });
});

app.get('/api/rates', authenticate, async (req, res) => {
  await db.read();
  res.json(db.data.rates);
});

app.put('/api/rates/:id', authenticate, async (req, res) => {
  const { value } = req.body;
  await db.read();
  const rate = db.data.rates.find(r => r.id === parseInt(req.params.id));
  if (rate) { rate.value = parseFloat(value); await db.write(); }
  res.json({ updated: !!rate });
});

app.post('/api/ap-laser/parse-dxf', authenticate, upload.single('dxf'), (req, res) => {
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
        cutLength += Math.sqrt(dx*dx + dy*dy); pierces++;
      } else if (entity.type === 'CIRCLE') {
        cutLength += 2 * Math.PI * (entity.radius || 0); pierces++;
      } else if (entity.type === 'ARC') {
        const angle = Math.abs((entity.endAngle||0)-(entity.startAngle||0)) * Math.PI / 180;
        cutLength += (entity.radius||0) * angle; pierces++;
      } else if (entity.type === 'LWPOLYLINE' || entity.type === 'POLYLINE') {
        const verts = entity.vertices || [];
        for (let i = 1; i < verts.length; i++) {
          const dx = verts[i].x - verts[i-1].x, dy = verts[i].y - verts[i-1].y;
          cutLength += Math.sqrt(dx*dx + dy*dy);
        }
        pierces++;
      }
    });
    fs.unlinkSync(req.file.path);
    res.json({ cutLength: Math.round(cutLength*100)/100, pierces, entityCount: (dxf.entities||[]).length, utilisation: 0.78 });
  } catch (e) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ error: 'Failed to parse DXF' });
  }
});

app.get('/api/customers', authenticate, async (req, res) => { await db.read(); res.json(db.data.customers); });
app.post('/api/customers', authenticate, async (req, res) => {
  const data = normalizeCustomer(req.body);
  const fields = customerFieldErrors(data);
  if (Object.keys(fields).length) {
    return res.status(400).json({ error: 'Please fix the highlighted fields.', fields });
  }
  await db.read();
  const id = db.data.customers.length ? Math.max(...db.data.customers.map(c => c.id)) + 1 : 1;
  const customer = { id, ...data, created_at: new Date().toISOString() };
  db.data.customers.push(customer);
  await db.write();
  res.json(customer);
});

app.get('/api/quotes', authenticate, async (req, res) => {
  await db.read();
  res.json(db.data.quotes.map(q => ({ ...q, customer_name: db.data.customers.find(c => c.id === q.customer_id)?.name || '-' })));
});
app.post('/api/quotes', authenticate, async (req, res) => {
  const { customer_id, notes, items, total } = req.body;
  await db.read();
  const id = db.data.quotes.length ? Math.max(...db.data.quotes.map(q => q.id)) + 1 : 1;
  const quote_number = 'Q-' + Date.now().toString().slice(-6);
  db.data.quotes.push({ id, customer_id, quote_number, status: 'draft', total: total||0, notes, created_at: new Date().toISOString() });
  if (items) items.forEach(item => {
    const itemId = db.data.quote_items.length ? Math.max(...db.data.quote_items.map(i => i.id)) + 1 : 1;
    db.data.quote_items.push({ id: itemId, quote_id: id, ...item });
  });
  await db.write();
  res.json({ id, quote_number });
});

app.get('/api/orders', authenticate, async (req, res) => {
  await db.read();
  res.json(db.data.orders.map(o => ({ ...o, customer_name: db.data.customers.find(c => c.id === o.customer_id)?.name || '-' })));
});
app.post('/api/orders', authenticate, async (req, res) => {
  const { customer_id, notes, total, due_date } = req.body;
  await db.read();
  const id = db.data.orders.length ? Math.max(...db.data.orders.map(o => o.id)) + 1 : 1;
  const order_number = 'CO-' + Date.now().toString().slice(-6);
  db.data.orders.push({ id, order_number, customer_id, status: 'confirmed', total: total||0, notes, due_date, created_at: new Date().toISOString() });
  await db.write();
  res.json({ id, order_number });
});

app.get('/api/invoices', authenticate, async (req, res) => {
  await db.read();
  res.json(db.data.invoices.map(i => ({ ...i, customer_name: db.data.customers.find(c => c.id === i.customer_id)?.name || '-' })));
});
app.post('/api/invoices', authenticate, async (req, res) => {
  const { customer_id, total, notes } = req.body;
  await db.read();
  const id = db.data.invoices.length ? Math.max(...db.data.invoices.map(i => i.id)) + 1 : 1;
  const invoice_number = 'INV-' + Date.now().toString().slice(-6);
  db.data.invoices.push({ id, invoice_number, customer_id, status: 'unpaid', total: total||0, notes, created_at: new Date().toISOString() });
  await db.write();
  res.json({ id, invoice_number });
});

app.get('/api/stock', authenticate, async (req, res) => { await db.read(); res.json(db.data.stock); });
app.post('/api/stock', authenticate, async (req, res) => {
  const { name, sku, on_hand, location, unit } = req.body;
  await db.read();
  const id = db.data.stock.length ? Math.max(...db.data.stock.map(s => s.id)) + 1 : 1;
  db.data.stock.push({ id, name, sku, on_hand: on_hand||0, available: on_hand||0, location: location||'Main', unit: unit||'pcs', created_at: new Date().toISOString() });
  await db.write();
  res.json({ id });
});

app.get('/api/purchase-orders', authenticate, async (req, res) => { await db.read(); res.json(db.data.purchase_orders); });
app.post('/api/purchase-orders', authenticate, async (req, res) => {
  const { supplier, total, expected_date, notes } = req.body;
  await db.read();
  const id = db.data.purchase_orders.length ? Math.max(...db.data.purchase_orders.map(p => p.id)) + 1 : 1;
  const po_number = 'PO-' + Date.now().toString().slice(-6);
  db.data.purchase_orders.push({ id, po_number, supplier, status: 'draft', total: total||0, expected_date, notes, created_at: new Date().toISOString() });
  await db.write();
  res.json({ id, po_number });
});

app.get('/api/manufacturing-orders', authenticate, async (req, res) => { await db.read(); res.json(db.data.manufacturing_orders); });
app.post('/api/manufacturing-orders', authenticate, async (req, res) => {
  const { product, quantity, notes } = req.body;
  await db.read();
  const id = db.data.manufacturing_orders.length ? Math.max(...db.data.manufacturing_orders.map(m => m.id)) + 1 : 1;
  const mo_number = 'MO-' + Date.now().toString().slice(-6);
  db.data.manufacturing_orders.push({ id, mo_number, product, quantity: quantity||1, status: 'planned', notes, created_at: new Date().toISOString() });
  await db.write();
  res.json({ id, mo_number });
});

app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.listen(PORT, () => console.log('FAB ERP running on port ' + PORT));
