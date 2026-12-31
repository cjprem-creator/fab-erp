const { companyFromSettings, companyRows, rememberCompany, invalidateCompanyCache } = require('./company');
const xero = require('./xero');
const pickup = require('./pickup');
const { applyDiff, VERSIONED } = require('./save-diff');
const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');

// numeric comes back as text. Costing uses JS numbers (107.304 stays exact enough for the seeded sheet).
types.setTypeParser(1700, value => (value === null ? null : Number(value)));

const CUSTOMER_TEXT_COLUMNS = [
  'status', 'abn', 'contact_started', 'next_contact', 'account_manager', 'web', 'shipping_address', 'b2b_portal',
  'billing_first_name', 'billing_last_name', 'billing_company', 'billing_line1', 'billing_line2',
  'billing_city', 'billing_state', 'billing_postal_code', 'billing_country', 'billing_phone',
  'shipping_first_name', 'shipping_last_name', 'shipping_company', 'shipping_line1', 'shipping_line2',
  'shipping_city', 'shipping_state', 'shipping_postal_code', 'shipping_country', 'shipping_phone',
];
const CUSTOMER_NUMERIC_COLUMNS = ['trade_credit_limit', 'available_credit', 'tax_rate', 'default_discount', 'unallocated_prepayments'];
const CUSTOMER_DETAIL_COLUMNS = CUSTOMER_TEXT_COLUMNS.concat(CUSTOMER_NUMERIC_COLUMNS);

function customerDetails(row, forSave) {
  const out = {};
  CUSTOMER_TEXT_COLUMNS.forEach(key => { out[key] = row[key] == null ? '' : String(row[key]); });
  CUSTOMER_NUMERIC_COLUMNS.forEach(key => {
    if (row[key] == null || row[key] === '') out[key] = forSave ? null : '';
    else out[key] = Number(row[key]);
  });
  return out;
}

const MIGRATIONS = [
  { version: '001_schema', file: '001_schema.sql' },
  { version: '002_metric', file: '002_metric.sql' },
  { version: '003_quote_numbers', file: '003_quote_numbers.sql' },
  { version: '004_document_numbers', file: '004_document_numbers.sql' },
  { version: '005_customers_suppliers', file: '005_customers_suppliers.sql' },
  { version: '006_part_customers', file: '006_part_customers.sql' },
  { version: '007_order_items', file: '007_order_items.sql' },
  { version: '008_order_numbers', file: '008_order_numbers.sql' },
  { version: '009_material_suppliers', file: '009_material_suppliers.sql' },
  { version: '010_saved_views', file: '010_saved_views.sql' },
  { version: '011_password_changed', file: '011_password_changed.sql' },
  { version: '012_fulfilment', file: '012_fulfilment.sql' },
  { version: '013_order_po_files', file: '013_order_po_files.sql' },
  { version: '014_print_documents', file: '014_print_documents.sql' },
  { version: '015_list_modes', file: '015_list_modes.sql' },
  { version: '016_party_contacts', file: '016_party_contacts.sql' },
  { version: '017_delivery_terms', file: '017_delivery_terms.sql' },
  { version: '018_xero', file: '018_xero.sql' },
  { version: '019_row_versions', file: '019_row_versions.sql' },
  { version: '020_users_roles', file: '020_users_roles.sql' },
  { version: '021_receipts_bills', file: '021_receipts_bills.sql' },
  { version: '022_customer_details', file: '022_customer_details.sql' },
  { version: '023_supplier_lead_time', file: '023_supplier_lead_time.sql' },
  { version: '024_po_line_dates', file: '024_po_line_dates.sql' },
  { version: '025_part_notes', file: '025_part_notes.sql' },
  { version: '026_po_numbers', file: '026_po_numbers.sql' },
  { version: '027_attendance', file: '027_attendance.sql' },
  { version: '028_leave_and_hours', file: '028_leave_and_hours.sql' },
  { version: '029_clock_grace', file: '029_clock_grace.sql' },
  { version: '030_short_part_names', file: '030_short_part_names.sql' },
  { version: '031_pickup', file: '031_pickup.sql' },
  { version: '032_user_permissions', file: '032_user_permissions.sql' },
  { version: '033_order_line_due_dates', file: '033_order_line_due_dates.sql' },
  { version: '034_docket_photos_saved', file: '034_docket_photos_saved.sql' },
  { version: '035_company_settings', file: '035_company_settings.sql' },
];

let pool;

function connectionHost(connectionString) {
  const match = String(connectionString).match(/@([^/?]+)/);
  if (!match) return '';
  const hostport = match[1];
  if (hostport.startsWith('[')) return hostport.slice(1, hostport.indexOf(']'));
  return hostport.split(':')[0];
}

function poolConfig(connectionString) {
  const host = connectionHost(connectionString);
  const sslmode = (String(connectionString).match(/[?&]sslmode=([^&]+)/) || [])[1] || '';
  const local = host === 'localhost' || host === '127.0.0.1';
  const force = process.env.PGSSL === 'require' || process.env.PGSSL === 'true' || sslmode === 'require' || host.endsWith('render.com');
  let connection = connectionString;
  let ssl;
  if (!local && force && sslmode !== 'disable') {
    ssl = { rejectUnauthorized: false };
    connection = connectionString
      .replace(/([?&])sslmode=[^&]*&?/, '$1')
      .replace(/[?&]$/, '');
  }
  return { connectionString: connection, ssl };
}

function getPool() {
  if (pool) return pool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is required. Point it at Postgres, for example postgres://fab:fab@127.0.0.1:5432/fab');
  }
  pool = new Pool(poolConfig(connectionString));
  pool.on('error', err => console.error('Postgres pool error', err));
  return pool;
}

async function query(text, params) {
  return getPool().query(text, params);
}

function iso(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function nullIfEmpty(value) {
  return value === undefined ? null : value;
}

function quotePrefixPattern(prefix) {
  return '^' + String(prefix).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[0-9]+$';
}

async function quoteNumberSettings(client) {
  const { rows } = await client.query(`SELECT key, value FROM settings WHERE key IN ('quote_prefix', 'quote_start')`);
  const map = Object.fromEntries(rows.map(row => [row.key, row.value]));
  const start = Number(map.quote_start);
  return {
    prefix: map.quote_prefix || 'GRQ',
    start: Number.isInteger(start) ? start : 190000,
  };
}

async function highestQuoteSerial(client, prefix) {
  const { rows } = await client.query(
    `SELECT MAX((substring(quote_number from $1::int))::bigint) AS max_n
     FROM quotes
     WHERE quote_number ~ $2`,
    [String(prefix).length + 1, quotePrefixPattern(prefix)]
  );
  return rows[0].max_n == null ? null : Number(rows[0].max_n);
}

async function upcomingQuoteSerial(client) {
  const { rows } = await client.query('SELECT last_value, is_called FROM quote_number_seq');
  return rows[0].is_called ? Number(rows[0].last_value) + 1 : Number(rows[0].last_value);
}

// force: settings were just saved, so jump to max(start, highest + 1) even if that is lower than a gap in the sequence.
// otherwise only raise the sequence, so two overlapping saves cannot take the same number.
async function alignQuoteSequence(client, force) {
  await client.query(`SELECT key FROM settings WHERE key IN ('quote_prefix', 'quote_start') FOR UPDATE`);
  const settings = await quoteNumberSettings(client);
  const highest = await highestQuoteSerial(client, settings.prefix);
  const floor = highest == null ? settings.start : Math.max(settings.start, highest + 1);
  const upcoming = await upcomingQuoteSerial(client);
  const next = force ? floor : Math.max(floor, upcoming);
  if (next !== upcoming) {
    await client.query('SELECT setval($1::regclass, $2::bigint, false)', ['quote_number_seq', next]);
  }
  return { prefix: settings.prefix, start: settings.start, next };
}

async function allocateQuoteNumber(client) {
  const aligned = await alignQuoteSequence(client, false);
  const { rows } = await client.query('SELECT nextval($1::regclass) AS n', ['quote_number_seq']);
  return aligned.prefix + String(rows[0].n);
}

async function saveQuoteNumberSettings(client, prefix, start) {
  const cleanPrefix = String(prefix || '').trim();
  if (!/^[A-Za-z][A-Za-z0-9]{0,11}$/.test(cleanPrefix)) {
    const err = new Error('Quote prefix must be letters and digits, starting with a letter');
    err.status = 400;
    throw err;
  }
  if (!Number.isInteger(start) || start < 0 || start > 999999999999) {
    const err = new Error('Quote start must be a whole number');
    err.status = 400;
    throw err;
  }
  await client.query(
    `INSERT INTO settings (key, value) VALUES ('quote_prefix', $1), ('quote_start', $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [cleanPrefix, String(start)]
  );
  return alignQuoteSequence(client, true);
}

async function applyMetricUnits(runner) {
  const sql = fs.readFileSync(path.join(__dirname, 'sql', '002_metric.sql'), 'utf8');
  await (runner || getPool()).query(sql);
}

async function applyDocumentNumbers(runner) {
  const sql = fs.readFileSync(path.join(__dirname, 'sql', '004_document_numbers.sql'), 'utf8');
  await (runner || getPool()).query(sql);
}

async function applyCustomersSuppliers(runner) {
  const sql = fs.readFileSync(path.join(__dirname, 'sql', '005_customers_suppliers.sql'), 'utf8');
  await (runner || getPool()).query(sql);
}

async function applyPartCustomers(runner) {
  const sql = fs.readFileSync(path.join(__dirname, 'sql', '006_part_customers.sql'), 'utf8');
  await (runner || getPool()).query(sql);
}

async function applyOrderItems(runner) {
  const sql = fs.readFileSync(path.join(__dirname, 'sql', '007_order_items.sql'), 'utf8');
  await (runner || getPool()).query(sql);
}

async function applyOrderNumbers(runner) {
  const sql = fs.readFileSync(path.join(__dirname, 'sql', '008_order_numbers.sql'), 'utf8');
  await (runner || getPool()).query(sql);
}

const NUMBER_SERIES = {
  customer: { sequence: 'customer_number_seq', table: 'customers', column: 'number', prefix: 'CN', start: 486, width: 5 },
  supplier: { sequence: 'supplier_number_seq', table: 'suppliers', column: 'number', prefix: 'V', start: 1, width: 5 },
  order: { sequence: 'order_number_seq', table: 'orders', column: 'order_number', prefix: 'SO', start: 3930, width: 5 },
  works: { sequence: 'works_order_number_seq', table: 'works_orders', column: 'number', prefix: 'WO', start: 1, width: 5 },
  docket: { sequence: 'delivery_docket_number_seq', table: 'delivery_dockets', column: 'number', prefix: 'DEL', start: 3500, width: 5 },
  invoice: { sequence: 'invoice_number_seq', table: 'invoices', column: 'invoice_number', prefix: 'INV', start: 3600, width: 5 },
  receipt: { sequence: 'goods_receipt_number_seq', table: 'goods_receipts', column: 'number', prefix: 'GRN', start: 1, width: 5, setting: 'grn_start' },
  bill: { sequence: 'supplier_bill_number_seq', table: 'supplier_bills', column: 'number', prefix: 'BIL', start: 1, width: 5, setting: 'bil_start' },
  purchase: { sequence: 'purchase_order_number_seq', table: 'purchase_orders', column: 'po_number', prefix: 'PO', start: 3800, width: 5 },
};

async function seriesStart(client, spec) {
  if (!spec.setting) return spec.start;
  const { rows } = await client.query('SELECT value FROM settings WHERE key = $1', [spec.setting]);
  const start = Number(rows[0] && rows[0].value);
  return Number.isInteger(start) && start > 0 ? start : spec.start;
}

async function allocatePrefixedNumber(client, kind) {
  const spec = NUMBER_SERIES[kind];
  if (!spec) throw new Error('Unknown number series');
  const pattern = '^' + spec.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[0-9]+$';
  const highestResult = await client.query(
    'SELECT MAX((substring(' + spec.column + ' from $1::int))::bigint) AS max_n FROM ' + spec.table + ' WHERE ' + spec.column + ' ~ $2',
    [spec.prefix.length + 1, pattern]
  );
  const highest = highestResult.rows[0].max_n == null ? null : Number(highestResult.rows[0].max_n);
  const start = await seriesStart(client, spec);
  const floor = highest == null ? start : Math.max(start, highest + 1);
  const seq = await client.query('SELECT last_value, is_called FROM ' + spec.sequence);
  const upcoming = seq.rows[0].is_called ? Number(seq.rows[0].last_value) + 1 : Number(seq.rows[0].last_value);
  const next = Math.max(floor, upcoming);
  if (next !== upcoming) {
    await client.query('SELECT setval($1::regclass, $2::bigint, false)', [spec.sequence, next]);
  }
  const taken = await client.query('SELECT nextval($1::regclass) AS n', [spec.sequence]);
  return spec.prefix + String(taken.rows[0].n).padStart(spec.width, '0');
}

async function allocateCustomerNumber(client) {
  return allocatePrefixedNumber(client, 'customer');
}

async function allocateSupplierNumber(client) {
  return allocatePrefixedNumber(client, 'supplier');
}

async function allocateOrderNumber(client) {
  return allocatePrefixedNumber(client, 'order');
}

async function allocateWorksOrderNumber(client) {
  return allocatePrefixedNumber(client, 'works');
}

async function allocateDocketNumber(client) {
  return allocatePrefixedNumber(client, 'docket');
}

async function allocateInvoiceNumber(client) {
  return allocatePrefixedNumber(client, 'invoice');
}

async function allocateGoodsReceiptNumber(client) {
  return allocatePrefixedNumber(client, 'receipt');
}

async function allocateSupplierBillNumber(client) {
  return allocatePrefixedNumber(client, 'bill');
}

async function allocatePurchaseOrderNumber(client) {
  return allocatePrefixedNumber(client, 'purchase');
}

async function previewSeries(client, kind) {
  const spec = NUMBER_SERIES[kind];
  if (!spec) throw new Error('Unknown number series');
  const pattern = '^' + spec.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[0-9]+$';
  const highestResult = await client.query(
    'SELECT MAX((substring(' + spec.column + ' from $1::int))::bigint) AS max_n FROM ' + spec.table + ' WHERE ' + spec.column + ' ~ $2',
    [spec.prefix.length + 1, pattern]
  );
  const highest = highestResult.rows[0].max_n == null ? null : Number(highestResult.rows[0].max_n);
  const start = await seriesStart(client, spec);
  const floor = highest == null ? start : Math.max(start, highest + 1);
  const seq = await client.query('SELECT last_value, is_called FROM ' + spec.sequence);
  const upcoming = seq.rows[0].is_called ? Number(seq.rows[0].last_value) + 1 : Number(seq.rows[0].last_value);
  return { prefix: spec.prefix, start, next: Math.max(floor, upcoming) };
}

async function saveSeriesStart(client, kind, start) {
  const spec = NUMBER_SERIES[kind];
  if (!spec || !spec.setting) {
    const err = new Error('Unknown number series');
    err.status = 400;
    throw err;
  }
  if (!Number.isInteger(start) || start < 1 || start > 999999999) {
    const err = new Error('Next number must be a whole number');
    err.status = 400;
    throw err;
  }
  await client.query(
    `INSERT INTO settings (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [spec.setting, String(start)]
  );
  return previewSeries(client, kind);
}

async function migrate(client) {
  const runner = client || getPool();
  await runner.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const applied = await runner.query('SELECT version FROM schema_migrations');
  const have = new Set(applied.rows.map(row => row.version));
  for (const migration of MIGRATIONS) {
    if (have.has(migration.version)) continue;
    const sql = fs.readFileSync(path.join(__dirname, 'sql', migration.file), 'utf8');
    await runner.query(sql);
    await runner.query('INSERT INTO schema_migrations (version) VALUES ($1)', [migration.version]);
  }
  invalidateCompanyCache();
}

async function resetSchema() {
  invalidateReadCache();
  invalidateCompanyCache();
  const client = await getPool().connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    await client.query('GRANT ALL ON SCHEMA public TO CURRENT_USER');
    await client.query('GRANT ALL ON SCHEMA public TO public');
  } finally {
    client.release();
  }
}

async function loadState(client) {
  const db = client || getPool();
  const q = sql => db.query(sql);
  const users = await q('SELECT * FROM users ORDER BY id');
  const customers = await q('SELECT * FROM customers ORDER BY id');
  const suppliers = await q('SELECT * FROM suppliers ORDER BY id');
  const productGroups = await q('SELECT * FROM product_groups ORDER BY id');
  const stock = await q('SELECT * FROM stock_items ORDER BY id');
  const materialSuppliers = await q('SELECT * FROM material_suppliers ORDER BY stock_id, id');
  const groups = await q('SELECT * FROM workstation_groups ORDER BY id');
  const rates = await q('SELECT * FROM rates ORDER BY id');
  const parts = await q('SELECT * FROM parts ORDER BY id');
  const prices = await q('SELECT * FROM part_prices ORDER BY part_id, sort_order, id');
  const files = await q('SELECT * FROM part_files ORDER BY part_id, id');
  const boms = await q('SELECT * FROM boms ORDER BY id');
  const routings = await q('SELECT * FROM routings ORDER BY id');
  const bomLines = await q('SELECT * FROM bom_lines ORDER BY bom_id, line_no, id');
  const routingLines = await q('SELECT * FROM routing_lines ORDER BY routing_id, line_no, id');
  const versions = await q('SELECT * FROM document_versions ORDER BY doc_type, doc_id, version_no');
  const quotes = await q('SELECT * FROM quotes ORDER BY id');
  const quoteItems = await q('SELECT * FROM quote_items ORDER BY quote_id, line_no, id');
  const orders = await q('SELECT * FROM orders ORDER BY id');
  const orderItems = await q('SELECT * FROM order_items ORDER BY order_id, line_no, id');
  const orderPoFiles = await q('SELECT * FROM order_po_files ORDER BY order_id, id');
  const invoices = await q('SELECT * FROM invoices ORDER BY id');
  const purchaseOrders = await q('SELECT * FROM purchase_orders ORDER BY id');
  const purchaseOrderLines = await q('SELECT * FROM purchase_order_lines ORDER BY purchase_order_id, line_no, id');
  const goodsReceipts = await q('SELECT * FROM goods_receipts ORDER BY id');
  const goodsReceiptLines = await q('SELECT * FROM goods_receipt_lines ORDER BY goods_receipt_id, line_no, id');
  const goodsReceiptFiles = await q('SELECT * FROM goods_receipt_files ORDER BY goods_receipt_id, id');
  const supplierBills = await q('SELECT * FROM supplier_bills ORDER BY id');
  const supplierBillLines = await q('SELECT * FROM supplier_bill_lines ORDER BY supplier_bill_id, line_no, id');
  const supplierBillFiles = await q('SELECT * FROM supplier_bill_files ORDER BY supplier_bill_id, id');
  const manufacturingOrders = await q('SELECT * FROM manufacturing_orders ORDER BY id');
  const worksOrders = await q('SELECT * FROM works_orders ORDER BY id');
  const worksMaterials = await q('SELECT * FROM works_order_materials ORDER BY works_order_id, line_no, id');
  const worksOperations = await q('SELECT * FROM works_order_operations ORDER BY works_order_id, line_no, id');
  const deliveryDockets = await q('SELECT * FROM delivery_dockets ORDER BY id');
  const deliveryLines = await q('SELECT * FROM delivery_docket_lines ORDER BY docket_id, line_no, id');
  const invoiceLines = await q('SELECT * FROM invoice_lines ORDER BY invoice_id, line_no, id');
  const invoiceDockets = await q('SELECT * FROM invoice_dockets');
  const companySettings = await q('SELECT * FROM company_settings ORDER BY key');
  const xeroSettings = await q('SELECT * FROM xero_settings WHERE id = 1');
  const pickupDevices = await q('SELECT * FROM pickup_devices ORDER BY id');
  const driveSettings = await q('SELECT * FROM google_drive_settings WHERE id = 1');
  const deliveryTerms = await q('SELECT * FROM delivery_terms ORDER BY sort_order, id');
  const savedViews = await q('SELECT * FROM saved_views ORDER BY id');
  const sequences = await q('SELECT * FROM number_sequences ORDER BY key');
  const employees = await q('SELECT * FROM employees ORDER BY id');
  const workingHours = await q('SELECT * FROM working_hours ORDER BY weekday');
  const attendanceSettings = await q('SELECT * FROM attendance_settings ORDER BY key');
  const attendanceEntries = await q('SELECT * FROM attendance_entries ORDER BY id');
  const jobTimers = await q('SELECT * FROM job_timers ORDER BY id');
  const attendanceAudit = await q('SELECT * FROM attendance_audit ORDER BY id');
  const leaveEntries = await q('SELECT * FROM leave_entries ORDER BY id');
  const publicHolidays = await q('SELECT * FROM public_holidays ORDER BY date, id');
  const dayReviews = await q('SELECT * FROM attendance_day_reviews ORDER BY id');

  const versionsByDoc = new Map();
  versions.rows.forEach(row => {
    const key = row.doc_type + ':' + row.doc_id;
    if (!versionsByDoc.has(key)) versionsByDoc.set(key, []);
    const snapshot = row.snapshot || {};
    versionsByDoc.get(key).push({
      version_no: row.version_no,
      created_at: iso(row.created_at),
      user: row.user_name || '',
      notes: row.notes || '',
      lines: snapshot.lines || [],
      other_fixed_cost: snapshot.other_fixed_cost == null ? null : snapshot.other_fixed_cost,
      other_variable_cost: snapshot.other_variable_cost == null ? null : snapshot.other_variable_cost,
    });
  });

  const bomLineMap = new Map();
  bomLines.rows.forEach(row => {
    if (!bomLineMap.has(row.bom_id)) bomLineMap.set(row.bom_id, []);
    bomLineMap.get(row.bom_id).push({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null,
      product_group_id: row.product_group_id,
      stock_id: row.stock_id,
      notes: row.notes || '',
      uom: row.uom || '',
      quantity: row.quantity,
      fixed_quantity: row.fixed_quantity,
    });
  });

  const routingLineMap = new Map();
  routingLines.rows.forEach(row => {
    if (!routingLineMap.has(row.routing_id)) routingLineMap.set(row.routing_id, []);
    routingLineMap.get(row.routing_id).push({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null,
      workstation_group_id: row.workstation_group_id,
      description: row.description || '',
      setup_min: row.setup_min,
      cycle_min: row.cycle_min,
      fixed_cost: row.fixed_cost,
      variable_cost: row.variable_cost,
      fixed_override: row.fixed_override,
      variable_override: row.variable_override,
      capacity: row.capacity,
      time_payment: row.time_payment,
      piece_payment: row.piece_payment,
      department: row.department || '',
      thickness_mm: row.thickness_mm,
    });
  });

  const priceMap = new Map();
  prices.rows.forEach(row => {
    if (!priceMap.has(row.part_id)) priceMap.set(row.part_id, []);
    priceMap.get(row.part_id).push({ min_qty: row.min_qty, price: row.price });
  });
  const materialSupplierMap = new Map();
  materialSuppliers.rows.forEach(row => {
    if (!materialSupplierMap.has(row.stock_id)) materialSupplierMap.set(row.stock_id, []);
    materialSupplierMap.get(row.stock_id).push({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null,
      supplier_id: row.supplier_id,
      price: row.price,
      supplier_part_no: row.supplier_part_no || '',
      lead_time_days: row.lead_time_days,
      moq: row.moq,
      updated_at: iso(row.updated_at),
    });
  });
  const poLineMap = new Map();
  purchaseOrderLines.rows.forEach(row => {
    if (!poLineMap.has(row.purchase_order_id)) poLineMap.set(row.purchase_order_id, []);
    poLineMap.get(row.purchase_order_id).push({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null,
      stock_id: row.stock_id,
      sku: row.sku || '',
      name: row.name || '',
      quantity: row.quantity,
      unit_price: row.unit_price,
      line_total: row.line_total,
      supplier_part_no: row.supplier_part_no || '',
      expected_date: row.expected_date || '',
    });
  });

  const fileMap = new Map();
  files.rows.forEach(row => {
    if (!fileMap.has(row.part_id)) fileMap.set(row.part_id, []);
    fileMap.get(row.part_id).push({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null,
      name: row.name,
      drive_url: row.drive_url || '',
      created_at: iso(row.created_at),
    });
  });

  const sequenceMap = {};
  const sequenceVersions = {};
  sequences.rows.forEach(row => {
    sequenceMap[row.key] = row.value;
    sequenceVersions[row.key] = Number(row.row_version) || 1;
  });
  const companyVersions = {};
  companySettings.rows.forEach(row => { companyVersions[row.key] = Number(row.row_version) || 1; });

  return {
    users: users.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, username: row.username, password: row.password, role: row.role || 'admin',
      full_name: row.full_name || '', email: row.email || '', active: row.active !== false,
      created_at: iso(row.created_at), updated_at: iso(row.updated_at), last_login: iso(row.last_login),
      token_version: Number(row.token_version) || 1,
      password_changed_at: iso(row.password_changed_at),
      list_modes: row.list_modes && typeof row.list_modes === 'object' ? row.list_modes : {},
      permissions: row.permissions && typeof row.permissions === 'object' ? row.permissions : null,
    })),
    customers: customers.rows.map(row => Object.assign({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number || '', name: row.name, contact: row.contact || '', company: row.company || '',
      email: row.email || '', phone: row.phone || '', address: row.address || '', notes: row.notes || '',
      accounts_name: row.accounts_name || '', accounts_email: row.accounts_email || '',
      xero_contact_id: row.xero_contact_id || '',
      purchasing_name: row.purchasing_name || '', purchasing_email: row.purchasing_email || '',
      drive_url: row.drive_url || '', drive_path: row.drive_path || '',
      created_at: iso(row.created_at),
    }, customerDetails(row))),
    suppliers: suppliers.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number || '', name: row.name, contact: row.contact || '', company: row.company || '',
      email: row.email || '', phone: row.phone || '', address: row.address || '', notes: row.notes || '',
      sales_name: row.sales_name || '', sales_email: row.sales_email || '',
      xero_contact_id: row.xero_contact_id || '',
      payment_terms_days: row.payment_terms_days == null ? null : Number(row.payment_terms_days),
      default_lead_time_days: row.default_lead_time_days == null ? null : Number(row.default_lead_time_days),
      created_at: iso(row.created_at),
    })),
    product_groups: productGroups.rows.map(row => ({ id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, code: row.code, name: row.name })),
    stock: stock.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, name: row.name, sku: row.sku || '', on_hand: row.on_hand, available: row.available,
      location: row.location || '', unit: row.unit || '', cost: row.cost, procured: !!row.procured,
      product_group_id: row.product_group_id, created_at: iso(row.created_at),
      suppliers: materialSupplierMap.get(row.id) || [],
    })),
    workstation_groups: groups.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, code: row.code, name: row.name, type: row.type, hourly_rate: row.hourly_rate, laser: row.laser,
    })),
    rates: rates.rows.map(row => ({ id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, name: row.name, value: row.value, unit: row.unit || '', category: row.category || '' })),
    parts: parts.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number, name: row.name, uom: row.uom || '',
      weight: row.weight, weight_unit: row.weight_unit || 'kg',
      procured: row.procured, not_for_sale: row.not_for_sale, quality_control: row.quality_control,
      serial_numbers: row.serial_numbers, show_parts: row.show_parts, standalone_mo: row.standalone_mo,
      revision: row.revision || '', file_location: row.file_location || '', drive_url: row.drive_url || '',
      notes: row.notes || '',
      customer_id: row.customer_id, bom_id: row.bom_id, routing_id: row.routing_id,
      selling_prices: priceMap.get(row.id) || [],
      files: fileMap.get(row.id) || [],
      created_at: iso(row.created_at), updated_at: iso(row.updated_at),
    })),
    boms: boms.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number, name: row.name || '', part_id: row.part_id, routing_id: row.routing_id,
      lines: bomLineMap.get(row.id) || [],
      versions: versionsByDoc.get('bom:' + row.id) || [],
      created_at: iso(row.created_at), updated_at: iso(row.updated_at),
    })),
    routings: routings.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number, name: row.name || '', part_id: row.part_id, bom_id: row.bom_id,
      lines: routingLineMap.get(row.id) || [],
      other_fixed_cost: row.other_fixed_cost, other_variable_cost: row.other_variable_cost,
      versions: versionsByDoc.get('routing:' + row.id) || [],
      created_at: iso(row.created_at), updated_at: iso(row.updated_at),
    })),
    quotes: quotes.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, quote_number: row.quote_number, customer_id: row.customer_id, status: row.status,
      notes: row.notes || '', total: row.total, created_at: iso(row.created_at), updated_at: iso(row.updated_at),
      valid_until: row.valid_until || '', reference: row.reference || '', delivery_terms: row.delivery_terms || '',
      requested_by: row.requested_by || '',
    })),
    quote_items: quoteItems.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, quote_id: row.quote_id, part_id: row.part_id, quantity: row.quantity,
      pricing_mode: row.pricing_mode, markup_pct: row.markup_pct, margin_pct: row.margin_pct,
      unit_cost: row.unit_cost, unit_price: row.unit_price, total: row.total,
      material: row.material, labour: row.labour, subcontract: row.subcontract, setup: row.setup,
      section: row.section || '',
    })),
    orders: orders.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, order_number: row.order_number, customer_id: row.customer_id, status: row.status,
      total: row.total, notes: row.notes || '', due_date: row.due_date || '', customer_po: row.customer_po || '',
      shipping_address: row.shipping_address || '', delivery_terms: row.delivery_terms || '',
      quote_id: row.quote_id, part_id: row.part_id, part_number: row.part_number || '', part_name: row.part_name || '',
      quantity: row.quantity, created_at: iso(row.created_at),
      lines: orderItems.rows.filter(item => item.order_id === row.id).map(item => ({
        id: item.id, line_no: item.line_no, part_id: item.part_id, part_number: item.part_number || '',
        part_name: item.part_name || '', quantity: item.quantity, unit_price: item.unit_price, line_total: item.line_total,
        bom_id: item.bom_id, routing_id: item.routing_id, quote_item_id: item.quote_item_id,
        due_date: item.due_date ? String(item.due_date) : null,
      })),
      po_files: orderPoFiles.rows.filter(file => file.order_id === row.id).map(file => ({
        id: file.id, name: file.name || '', drive_url: file.drive_url || '', drive_path: file.drive_path || '',
        created_at: iso(file.created_at),
      })),
    })),
    invoices: invoices.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, invoice_number: row.invoice_number, customer_id: row.customer_id, order_id: row.order_id,
      status: row.status, subtotal: row.subtotal || 0, gst: row.gst || 0, total: row.total, notes: row.notes || '',
      due_date: row.due_date || '', paid_at: row.paid_at || '', billing_address: row.billing_address || '',
      customer_po: row.customer_po || '', invoice_date: row.invoice_date || '', created_at: iso(row.created_at),
      shipping_address: row.shipping_address || '', delivery_terms: row.delivery_terms || '',
      reference: row.reference || '', discount_pct: row.discount_pct || 0, phone: row.phone || '',
      xero_invoice_id: row.xero_invoice_id || '', xero_contact_id: row.xero_contact_id || '',
      xero_status: row.xero_status || '', last_synced_at: row.last_synced_at || '', last_error: row.last_error || '',
      lines: invoiceLines.rows.filter(line => line.invoice_id === row.id).map(line => ({
        id: line.id, line_no: line.line_no, order_item_id: line.order_item_id, docket_id: line.docket_id,
        part_id: line.part_id, part_number: line.part_number || '', part_name: line.part_name || '',
        quantity: line.quantity, unit: line.unit || '', unit_price: line.unit_price, line_total: line.line_total,
        delivery_date: line.delivery_date || '',
      })),
      docket_ids: invoiceDockets.rows.filter(link => link.invoice_id === row.id).map(link => link.docket_id),
    })),
    works_orders: worksOrders.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number, order_id: row.order_id, order_item_id: row.order_item_id,
      customer_id: row.customer_id, part_id: row.part_id, part_number: row.part_number || '', part_name: row.part_name || '',
      quantity: row.quantity, due_date: row.due_date || '', status: row.status, finished_qty: row.finished_qty || 0,
      finished_at: row.finished_at || '', bom_id: row.bom_id, routing_id: row.routing_id, notes: row.notes || '',
      created_at: iso(row.created_at),
      materials: worksMaterials.rows.filter(line => line.works_order_id === row.id).map(line => ({
        id: line.id, stock_id: line.stock_id, sku: line.sku || '', name: line.name || '', quantity: line.quantity, unit: line.unit || '',
      })),
      operations: worksOperations.rows.filter(line => line.works_order_id === row.id).map(line => ({
        id: line.id, description: line.description || '', setup_min: line.setup_min, cycle_min: line.cycle_min, done: !!line.done,
      })),
    })),
    delivery_dockets: deliveryDockets.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number, order_id: row.order_id, customer_id: row.customer_id,
      address: row.address || '', customer_po: row.customer_po || '', docket_date: row.docket_date || '',
      status: row.status, notes: row.notes || '', packages: row.packages || 0, delivered_by: row.delivered_by || '',
      delivery_terms: row.delivery_terms || '',
      collector_name: row.collector_name || '', signed_at: iso(row.signed_at),
      photos_saved_at: iso(row.photos_saved_at),
      signature_png: pickup.signatureFromDb(row.signature_png),
      photo_drive_url: row.photo_drive_url || '', photo_drive_id: row.photo_drive_id || '',
      created_at: iso(row.created_at),
      lines: deliveryLines.rows.filter(line => line.docket_id === row.id).map(line => ({
        id: line.id, line_no: line.line_no, order_item_id: line.order_item_id, part_id: line.part_id,
        part_number: line.part_number || '', part_name: line.part_name || '', quantity: line.quantity, unit: line.unit || '',
      })),
    })),
    company: rememberCompany(companyFromSettings(companySettings.rows)),
    company_versions: companyVersions,
    xero: xero.settingsFromRow(xeroSettings.rows[0]),
    pickup_devices: pickupDevices.rows.map(row => ({
      id: row.id, token_hash: row.token_hash || '', label: row.label || '',
      created_at: iso(row.created_at), last_used_at: iso(row.last_used_at), revoked_at: iso(row.revoked_at),
      created_by: row.created_by || null,
    })),
    google_drive: pickup.driveFromRow(driveSettings.rows[0]),
    sequence_versions: sequenceVersions,
    delivery_terms: deliveryTerms.rows.map(row => ({ id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, label: row.label || '', sort_order: row.sort_order || 0 })),
    goods_receipts: goodsReceipts.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null,
      number: row.number, purchase_order_id: row.purchase_order_id, received_at: row.received_at || '',
      received_by: row.received_by || null, notes: row.notes || '', created_at: iso(row.created_at), updated_at: iso(row.updated_at),
      lines: goodsReceiptLines.rows.filter(line => line.goods_receipt_id === row.id).map(line => ({
        id: line.id, line_no: line.line_no, purchase_order_line_id: line.purchase_order_line_id, stock_id: line.stock_id, quantity: line.quantity,
      })),
      files: goodsReceiptFiles.rows.filter(file => file.goods_receipt_id === row.id).map(file => ({
        id: file.id, name: file.name || '', drive_url: file.drive_url || '',
      })),
    })),
    supplier_bills: supplierBills.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null,
      number: row.number, purchase_order_id: row.purchase_order_id, supplier_id: row.supplier_id,
      supplier_invoice_number: row.supplier_invoice_number || '', invoice_date: row.invoice_date || '', due_date: row.due_date || '',
      notes: row.notes || '', subtotal: row.subtotal || 0, gst: row.gst || 0, total: row.total || 0, amount_paid: row.amount_paid || 0,
      status: row.status || 'draft', xero_bill_id: row.xero_bill_id || '', xero_status: row.xero_status || '',
      last_synced_at: row.last_synced_at || '', last_error: row.last_error || '',
      created_at: iso(row.created_at), updated_at: iso(row.updated_at),
      lines: supplierBillLines.rows.filter(line => line.supplier_bill_id === row.id).map(line => ({
        id: line.id, line_no: line.line_no, purchase_order_line_id: line.purchase_order_line_id, stock_id: line.stock_id,
        sku: line.sku || '', name: line.name || '', quantity: line.quantity, unit_price: line.unit_price, line_total: line.line_total,
      })),
      files: supplierBillFiles.rows.filter(file => file.supplier_bill_id === row.id).map(file => ({
        id: file.id, name: file.name || '', drive_url: file.drive_url || '',
      })),
    })),
    purchase_orders: purchaseOrders.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, po_number: row.po_number, supplier: row.supplier || '', supplier_id: row.supplier_id,
      status: row.status, total: row.total, expected_date: row.expected_date || '', notes: row.notes || '', delivery_terms: row.delivery_terms || '',
      created_at: iso(row.created_at),
      lines: poLineMap.get(row.id) || [],
    })),
    manufacturing_orders: manufacturingOrders.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, mo_number: row.mo_number, product: row.product || '', quantity: row.quantity,
      status: row.status, notes: row.notes || '', part_id: row.part_id, due_date: row.due_date || '',
      created_at: iso(row.created_at),
    })),
    saved_views: savedViews.rows.map(row => ({
      id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, user_id: row.user_id, module: row.module, name: row.name,
      settings: row.settings || {}, is_default: !!row.is_default, created_at: iso(row.created_at),
    })),
    sequences: sequenceMap,
    employees: employees.rows.map(row => ({
      id: row.id, name: row.name || '', pin_hash: row.pin_hash || '', active: row.active !== false, created_at: iso(row.created_at),
    })),
    working_hours: workingHours.rows.map(row => ({
      id: row.id, weekday: row.weekday, is_work_day: !!row.is_work_day, start_time: row.start_time || '06:30', end_time: row.end_time || '15:06',
      unpaid_break_min: Number(row.unpaid_break_min) || 0,
    })),
    attendance_settings: {
      job_cutoff: ((attendanceSettings.rows.find(row => row.key === 'job_cutoff') || {}).value) || '18:00',
      grace_minutes: (() => {
        const raw = (attendanceSettings.rows.find(row => row.key === 'grace_minutes') || {}).value;
        const value = raw == null || raw === '' ? 15 : Number(raw);
        return Number.isInteger(value) && value >= 0 ? value : 15;
      })(),
    },
    attendance_entries: attendanceEntries.rows.map(row => ({
      id: row.id, employee_id: row.employee_id, kind: row.kind || 'work', started_at: iso(row.started_at), ended_at: iso(row.ended_at),
      auto_clock_out: !!row.auto_clock_out, notes: row.notes || '', created_at: iso(row.created_at), updated_at: iso(row.updated_at), updated_by: row.updated_by || '',
    })),
    job_timers: jobTimers.rows.map(row => ({
      id: row.id, employee_id: row.employee_id, works_order_id: row.works_order_id, operation_id: row.operation_id,
      started_at: iso(row.started_at), ended_at: iso(row.ended_at), finished_qty: row.finished_qty == null ? null : Number(row.finished_qty),
      cutoff_stopped: !!row.cutoff_stopped, needs_fix: !!row.needs_fix, created_at: iso(row.created_at), updated_at: iso(row.updated_at), updated_by: row.updated_by || '',
    })),
    attendance_audit: attendanceAudit.rows.map(row => ({
      id: row.id, entity: row.entity || '', entity_id: row.entity_id, action: row.action || '', detail: row.detail || '', actor: row.actor || '', created_at: iso(row.created_at),
    })),
    leave_entries: leaveEntries.rows.map(row => ({
      id: row.id, employee_id: row.employee_id, date: row.date || '', code: row.code || '', hours: Number(row.hours) || 0,
      notes: row.notes || '', created_at: iso(row.created_at), updated_at: iso(row.updated_at), updated_by: row.updated_by || '',
    })),
    public_holidays: publicHolidays.rows.map(row => ({
      id: row.id, date: row.date || '', name: row.name || '', created_at: iso(row.created_at),
    })),
    attendance_day_reviews: dayReviews.rows.map(row => ({
      id: row.id, employee_id: row.employee_id, date: row.date || '', resolution: row.resolution || '',
      start_time: row.start_time || '', end_time: row.end_time || '',
      created_at: iso(row.created_at), updated_at: iso(row.updated_at), updated_by: row.updated_by || '',
    })),
  };
}

async function insertRows(client, table, columns, rows) {
  if (!rows.length) return;
  const width = columns.length;
  const values = [];
  const groups = rows.map((row, index) => {
    const offset = index * width;
    columns.forEach(column => {
      const value = row[column];
      values.push(value === undefined ? null : value);
    });
    return '(' + columns.map((_, column) => '$' + (offset + column + 1)).join(',') + ')';
  });
  const names = columns.map(column => '"' + column + '"').join(', ');
  await client.query('INSERT INTO ' + table + ' (' + names + ') VALUES ' + groups.join(', '), values);
}

async function resetSerial(client, table) {
  const found = await client.query('SELECT pg_get_serial_sequence($1, $2) AS seq', [table.replace(/"/g, ''), 'id']);
  // Tables use integer primary keys assigned by the app, not serial columns.
  if (!found.rows[0] || !found.rows[0].seq) return;
}

function collectRows(data) {
  const tables = [];
  const AUDIT_TABLES = new Set(['customers', 'suppliers', 'stock_items', 'parts', 'boms', 'routings', 'quotes', 'orders', 'works_orders', 'delivery_dockets', 'invoices', 'purchase_orders', 'manufacturing_orders', 'goods_receipts', 'supplier_bills']);
  function add(name, columns, rows, key) {
    let cols = columns;
    let mapped = rows;
    if (AUDIT_TABLES.has(name)) {
      if (!cols.includes('created_by')) cols = cols.concat(['created_by', 'updated_by']);
      mapped = rows.map(row => Object.assign({}, row, { created_by: row.created_by || null, updated_by: row.updated_by || null }));
    }
    if (VERSIONED.has(name)) {
      if (!cols.includes('row_version')) cols = cols.concat(['row_version']);
      mapped = rows.map(row => Object.assign({}, row, { row_version: Number(row.row_version) || 1 }));
    }
    tables.push({ name, columns: cols, rows: mapped, key: key || ['id'] });
  }
                                                                          
  add('users', ['id', 'username', 'password', 'role', 'password_changed_at', 'list_modes', 'full_name', 'email', 'active', 'created_at', 'updated_at', 'last_login', 'token_version', 'permissions'], (data.users || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, username: row.username, password: row.password, role: row.role || 'admin',
    full_name: row.full_name || '', email: row.email || '', active: row.active !== false,
    created_at: row.created_at || new Date().toISOString(), updated_at: row.updated_at || row.created_at || new Date().toISOString(),
    last_login: row.last_login || null, token_version: Number(row.token_version) || 1,
    password_changed_at: row.password_changed_at || null,
    list_modes: row.list_modes && typeof row.list_modes === 'object' ? row.list_modes : {},
    permissions: row.permissions && typeof row.permissions === 'object' ? row.permissions : null,
  })));
  add('customers', ['id', 'number', 'name', 'contact', 'company', 'email', 'phone', 'address', 'notes', 'accounts_name', 'accounts_email', 'purchasing_name', 'purchasing_email', 'drive_url', 'drive_path', 'xero_contact_id', 'created_at'].concat(CUSTOMER_DETAIL_COLUMNS), (data.customers || []).map(row => Object.assign({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number || null, name: row.name || '', contact: row.contact || '', company: row.company || '',
    email: row.email || '', phone: row.phone || '', address: row.address || '', notes: row.notes || '',
    accounts_name: row.accounts_name || '', accounts_email: row.accounts_email || '',
    xero_contact_id: row.xero_contact_id || '',
    purchasing_name: row.purchasing_name || '', purchasing_email: row.purchasing_email || '',
    drive_url: row.drive_url || '', drive_path: row.drive_path || '',
    created_at: row.created_at || new Date().toISOString(),
  }, customerDetails(row, true))));
  add('suppliers', ['id', 'number', 'name', 'contact', 'company', 'email', 'phone', 'address', 'notes', 'sales_name', 'sales_email', 'xero_contact_id', 'payment_terms_days', 'default_lead_time_days', 'created_at'], (data.suppliers || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number || null, name: row.name || '', contact: row.contact || '', company: row.company || '',
    email: row.email || '', phone: row.phone || '', address: row.address || '', notes: row.notes || '',
    sales_name: row.sales_name || '', sales_email: row.sales_email || '',
    xero_contact_id: row.xero_contact_id || '',
    payment_terms_days: row.payment_terms_days == null || row.payment_terms_days === '' ? null : Number(row.payment_terms_days),
    default_lead_time_days: row.default_lead_time_days == null || row.default_lead_time_days === '' ? null : Number(row.default_lead_time_days),
    created_at: row.created_at || new Date().toISOString(),
  })));
  add('product_groups', ['id', 'code', 'name'], data.product_groups || []);
  add('stock_items', ['id', 'name', 'sku', 'on_hand', 'available', 'location', 'unit', 'cost', 'procured', 'product_group_id', 'created_at'], (data.stock || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, name: row.name || '', sku: row.sku || '', on_hand: row.on_hand || 0, available: row.available == null ? (row.on_hand || 0) : row.available,
    location: row.location || 'Main', unit: row.unit || 'pcs', cost: row.cost || 0, procured: !!row.procured,
    product_group_id: row.product_group_id || null, created_at: row.created_at || new Date().toISOString(),
  })));
  const materialSupplierRows = [];
  (data.stock || []).forEach(item => {
    (item.suppliers || []).forEach(row => {
      materialSupplierRows.push({
        id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, stock_id: item.id, supplier_id: row.supplier_id, price: row.price || 0,
        supplier_part_no: row.supplier_part_no || '', lead_time_days: row.lead_time_days == null || row.lead_time_days === '' ? null : row.lead_time_days,
        moq: row.moq == null || row.moq === '' ? null : row.moq, updated_at: row.updated_at || new Date().toISOString(),
      });
    });
  });
  add('material_suppliers', ['id', 'stock_id', 'supplier_id', 'price', 'supplier_part_no', 'lead_time_days', 'moq', 'updated_at'], materialSupplierRows);
  add('workstation_groups', ['id', 'code', 'name', 'type', 'hourly_rate', 'laser'], (data.workstation_groups || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, code: row.code, name: row.name, type: row.type || 'in-house', hourly_rate: row.hourly_rate || 0, laser: !!row.laser,
  })));
  add('rates', ['id', 'name', 'value', 'unit', 'category'], data.rates || []);
  add('parts', ['id', 'number', 'name', 'uom', 'weight', 'weight_unit', 'procured', 'not_for_sale', 'quality_control', 'serial_numbers', 'show_parts', 'standalone_mo', 'revision', 'file_location', 'drive_url', 'notes', 'customer_id', 'bom_id', 'routing_id', 'created_at', 'updated_at'], (data.parts || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number, name: row.name, uom: row.uom || '', weight: row.weight == null ? null : row.weight,
    weight_unit: row.weight_unit || 'kg', procured: !!row.procured, not_for_sale: !!row.not_for_sale,
    quality_control: !!row.quality_control, serial_numbers: !!row.serial_numbers, show_parts: !!row.show_parts,
    standalone_mo: !!row.standalone_mo, revision: row.revision || '', file_location: row.file_location || '', drive_url: row.drive_url || '',
    notes: row.notes || '',
    customer_id: row.customer_id || null, bom_id: row.bom_id || null, routing_id: row.routing_id || null,
    created_at: row.created_at || new Date().toISOString(), updated_at: row.updated_at || row.created_at || new Date().toISOString(),
  })));

  const prices = [];
  const files = [];
  (data.parts || []).forEach(part => {
    (part.selling_prices || []).forEach((price, index) => {
      prices.push({
        id: prices.length + 1, part_id: part.id, min_qty: price.min_qty == null ? null : price.min_qty,
        price: price.price == null ? null : price.price, sort_order: index,
      });
    });
    (part.files || []).forEach(file => {
      files.push({
        id: file.id, part_id: part.id, name: file.name || '', drive_url: file.drive_url || '',
        created_at: file.created_at || new Date().toISOString(),
      });
    });
  });
  add('part_prices', ['id', 'part_id', 'min_qty', 'price', 'sort_order'], prices);
  add('part_files', ['id', 'part_id', 'name', 'drive_url', 'created_at'], files, ['part_id', 'id']);
  add('boms', ['id', 'number', 'name', 'part_id', 'routing_id', 'created_at', 'updated_at'], (data.boms || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number, name: row.name || '', part_id: row.part_id, routing_id: row.routing_id || null,
    created_at: row.created_at || new Date().toISOString(), updated_at: row.updated_at || row.created_at || new Date().toISOString(),
  })));
  add('routings', ['id', 'number', 'name', 'part_id', 'bom_id', 'other_fixed_cost', 'other_variable_cost', 'created_at', 'updated_at'], (data.routings || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number, name: row.name || '', part_id: row.part_id, bom_id: row.bom_id || null,
    other_fixed_cost: row.other_fixed_cost == null ? null : row.other_fixed_cost,
    other_variable_cost: row.other_variable_cost == null ? null : row.other_variable_cost,
    created_at: row.created_at || new Date().toISOString(), updated_at: row.updated_at || row.created_at || new Date().toISOString(),
  })));

  const bomLineRows = [];
  (data.boms || []).forEach(bom => {
    (bom.lines || []).forEach((line, index) => {
      bomLineRows.push({
        id: line.id, bom_id: bom.id, line_no: index, product_group_id: line.product_group_id || null,
        stock_id: line.stock_id || null, notes: line.notes || '', uom: line.uom || '',
        quantity: line.quantity || 0, fixed_quantity: line.fixed_quantity == null || line.fixed_quantity === '' ? null : line.fixed_quantity,
      });
    });
  });
  add('bom_lines', ['id', 'bom_id', 'line_no', 'product_group_id', 'stock_id', 'notes', 'uom', 'quantity', 'fixed_quantity'], bomLineRows, ['bom_id', 'id']);

  const routingLineRows = [];
  (data.routings || []).forEach(routing => {
    (routing.lines || []).forEach((line, index) => {
      routingLineRows.push({
        id: line.id, routing_id: routing.id, line_no: index, workstation_group_id: line.workstation_group_id || null,
        description: line.description || '', setup_min: line.setup_min || 0, cycle_min: line.cycle_min || 0,
        fixed_cost: line.fixed_cost || 0, variable_cost: line.variable_cost || 0,
        fixed_override: !!line.fixed_override, variable_override: !!line.variable_override,
        capacity: line.capacity == null ? 1 : line.capacity, time_payment: !!line.time_payment,
        piece_payment: line.piece_payment == null || line.piece_payment === '' ? null : line.piece_payment,
        department: line.department || '',
        thickness_mm: line.thickness_mm == null || line.thickness_mm === '' ? null : line.thickness_mm,
      });
    });
  });
  add('routing_lines', ['id', 'routing_id', 'line_no', 'workstation_group_id', 'description', 'setup_min', 'cycle_min', 'fixed_cost', 'variable_cost', 'fixed_override', 'variable_override', 'capacity', 'time_payment', 'piece_payment', 'department', 'thickness_mm'], routingLineRows, ['routing_id', 'id']);

  const versionRows = [];
  let versionId = 1;
  function pushDocs(type, docs) {
    (docs || []).forEach(doc => {
      (doc.versions || []).forEach(version => {
        versionRows.push({
          id: versionId++,
          doc_type: type,
          doc_id: doc.id,
          version_no: version.version_no,
          created_at: version.created_at || new Date().toISOString(),
          user_name: version.user || '',
          notes: version.notes || '',
          snapshot: {
            lines: version.lines || [],
            other_fixed_cost: version.other_fixed_cost == null ? null : version.other_fixed_cost,
            other_variable_cost: version.other_variable_cost == null ? null : version.other_variable_cost,
          },
        });
      });
    });
  }
  pushDocs('bom', data.boms);
  pushDocs('routing', data.routings);
  add('document_versions', ['id', 'doc_type', 'doc_id', 'version_no', 'created_at', 'user_name', 'notes', 'snapshot'], versionRows);

  add('quotes', ['id', 'quote_number', 'customer_id', 'status', 'notes', 'total', 'valid_until', 'reference', 'delivery_terms', 'requested_by', 'created_at', 'updated_at'], (data.quotes || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, quote_number: row.quote_number, customer_id: row.customer_id || null, status: row.status || 'draft',
    notes: row.notes || '', total: row.total || 0, valid_until: row.valid_until || '', reference: row.reference || '',
    delivery_terms: row.delivery_terms || '', requested_by: row.requested_by || '',
    created_at: row.created_at || new Date().toISOString(), updated_at: row.updated_at || null,
  })));
  const quoteItemRows = [];
  const itemsByQuote = new Map();
  (data.quote_items || []).forEach(item => {
    if (!itemsByQuote.has(item.quote_id)) itemsByQuote.set(item.quote_id, []);
    itemsByQuote.get(item.quote_id).push(item);
  });
  itemsByQuote.forEach(items => {
    items.forEach((item, index) => {
      quoteItemRows.push({
        id: item.id, quote_id: item.quote_id, line_no: index, part_id: item.part_id || null,
        quantity: item.quantity, pricing_mode: item.pricing_mode || 'markup',
        markup_pct: item.markup_pct || 0, margin_pct: item.margin_pct || 0,
        unit_cost: item.unit_cost || 0, unit_price: item.unit_price || 0, total: item.total || 0,
        material: item.material || 0, labour: item.labour || 0, subcontract: item.subcontract || 0, setup: item.setup || 0,
        section: item.section || '',
      });
    });
  });
  add('quote_items', ['id', 'quote_id', 'line_no', 'part_id', 'quantity', 'pricing_mode', 'markup_pct', 'margin_pct', 'unit_cost', 'unit_price', 'total', 'material', 'labour', 'subcontract', 'setup', 'section'], quoteItemRows);

  add('orders', ['id', 'order_number', 'customer_id', 'quote_id', 'status', 'total', 'notes', 'due_date', 'customer_po', 'shipping_address', 'delivery_terms', 'part_id', 'part_number', 'part_name', 'quantity', 'created_at'], (data.orders || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, order_number: row.order_number, customer_id: row.customer_id || null, quote_id: row.quote_id || null,
    status: row.status || 'confirmed', total: row.total || 0, notes: row.notes || '', due_date: row.due_date || '',
    customer_po: row.customer_po || '', shipping_address: row.shipping_address || '', delivery_terms: row.delivery_terms || '',
    part_id: row.part_id || null, part_number: row.part_number || '',
    part_name: row.part_name || '', quantity: row.quantity == null ? null : row.quantity,
    created_at: row.created_at || new Date().toISOString(),
  })));
  const orderPoRows = [];
  (data.orders || []).forEach(order => {
    (order.po_files || []).forEach(file => {
      orderPoRows.push({
        id: file.id, order_id: order.id, name: file.name || '', drive_url: file.drive_url || '',
        drive_path: file.drive_path || '', created_at: file.created_at || new Date().toISOString(),
      });
    });
  });
  add('order_po_files', ['id', 'order_id', 'name', 'drive_url', 'drive_path', 'created_at'], orderPoRows);
  const orderItemRows = [];
  (data.orders || []).forEach(order => {
    (order.lines || []).forEach((line, index) => {
      orderItemRows.push({
        id: line.id, order_id: order.id, line_no: index, part_id: line.part_id || null,
        part_number: line.part_number || '', part_name: line.part_name || '',
        quantity: line.quantity == null ? 1 : line.quantity, unit_price: line.unit_price || 0,
        line_total: line.line_total || 0, bom_id: line.bom_id || null, routing_id: line.routing_id || null,
        quote_item_id: line.quote_item_id || null,
        due_date: line.due_date ? String(line.due_date) : null,
      });
    });
  });
  add('order_items', ['id', 'order_id', 'line_no', 'part_id', 'part_number', 'part_name', 'quantity', 'unit_price', 'line_total', 'bom_id', 'routing_id', 'quote_item_id', 'due_date'], orderItemRows);
  add('works_orders', ['id', 'number', 'order_id', 'order_item_id', 'customer_id', 'part_id', 'part_number', 'part_name', 'quantity', 'due_date', 'status', 'finished_qty', 'finished_at', 'bom_id', 'routing_id', 'notes', 'created_at'], (data.works_orders || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number, order_id: row.order_id || null, order_item_id: row.order_item_id || null,
    customer_id: row.customer_id || null, part_id: row.part_id || null, part_number: row.part_number || '',
    part_name: row.part_name || '', quantity: row.quantity || 0, due_date: row.due_date || '', status: row.status || 'not_started',
    finished_qty: row.finished_qty || 0, finished_at: row.finished_at || '', bom_id: row.bom_id || null, routing_id: row.routing_id || null,
    notes: row.notes || '', created_at: row.created_at || new Date().toISOString(),
  })));
  const worksMaterialRows = [];
  const worksOperationRows = [];
  (data.works_orders || []).forEach(wo => {
    (wo.materials || []).forEach((line, index) => {
      worksMaterialRows.push({
        id: line.id, works_order_id: wo.id, line_no: index, stock_id: line.stock_id || null,
        sku: line.sku || '', name: line.name || '', quantity: line.quantity || 0, unit: line.unit || '',
      });
    });
    (wo.operations || []).forEach((line, index) => {
      worksOperationRows.push({
        id: line.id, works_order_id: wo.id, line_no: index, description: line.description || '',
        setup_min: line.setup_min || 0, cycle_min: line.cycle_min || 0, done: !!line.done,
      });
    });
  });
  add('works_order_materials', ['id', 'works_order_id', 'line_no', 'stock_id', 'sku', 'name', 'quantity', 'unit'], worksMaterialRows);
  add('works_order_operations', ['id', 'works_order_id', 'line_no', 'description', 'setup_min', 'cycle_min', 'done'], worksOperationRows);
  add('delivery_dockets', ['id', 'number', 'order_id', 'customer_id', 'address', 'customer_po', 'docket_date', 'status', 'notes', 'packages', 'delivered_by', 'delivery_terms', 'collector_name', 'signed_at', 'photos_saved_at', 'signature_png', 'photo_drive_url', 'photo_drive_id', 'created_at'], (data.delivery_dockets || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, number: row.number, order_id: row.order_id || null, customer_id: row.customer_id || null,
    address: row.address || '', customer_po: row.customer_po || '', docket_date: row.docket_date || '',
    status: row.status || 'draft', notes: row.notes || '', packages: Math.round(Number(row.packages) || 0), delivered_by: row.delivered_by || '',
    delivery_terms: row.delivery_terms || '',
    collector_name: row.collector_name || '', signed_at: row.signed_at || null,
    photos_saved_at: row.photos_saved_at || null,
    signature_png: pickup.signatureToDb(row.signature_png),
    photo_drive_url: row.photo_drive_url || '', photo_drive_id: row.photo_drive_id || '',
    created_at: row.created_at || new Date().toISOString(),
  })));
  const docketLineRows = [];
  (data.delivery_dockets || []).forEach(docket => {
    (docket.lines || []).forEach((line, index) => {
      docketLineRows.push({
        id: line.id, docket_id: docket.id, line_no: index, order_item_id: line.order_item_id || null,
        part_id: line.part_id || null, part_number: line.part_number || '', part_name: line.part_name || '',
        quantity: line.quantity || 0, unit: line.unit || 'pcs',
      });
    });
  });
  add('delivery_docket_lines', ['id', 'docket_id', 'line_no', 'order_item_id', 'part_id', 'part_number', 'part_name', 'quantity', 'unit'], docketLineRows);
  add('invoices', ['id', 'invoice_number', 'customer_id', 'order_id', 'status', 'subtotal', 'gst', 'total', 'notes', 'due_date', 'paid_at', 'billing_address', 'shipping_address', 'delivery_terms', 'reference', 'discount_pct', 'phone', 'customer_po', 'invoice_date', 'xero_invoice_id', 'xero_contact_id', 'xero_status', 'last_synced_at', 'last_error', 'created_at'], (data.invoices || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, invoice_number: row.invoice_number, customer_id: row.customer_id || null, order_id: row.order_id || null,
    status: row.status || 'unpaid', subtotal: row.subtotal || 0, gst: row.gst || 0, total: row.total || 0,
    notes: row.notes || '', due_date: row.due_date || '', paid_at: row.paid_at || '', billing_address: row.billing_address || '',
    shipping_address: row.shipping_address || '', delivery_terms: row.delivery_terms || '', reference: row.reference || '',
    discount_pct: row.discount_pct || 0, phone: row.phone || '',
    customer_po: row.customer_po || '', invoice_date: row.invoice_date || '',
    xero_invoice_id: row.xero_invoice_id || '', xero_contact_id: row.xero_contact_id || '',
    xero_status: row.xero_status || '', last_synced_at: row.last_synced_at || '', last_error: row.last_error || '',
    created_at: row.created_at || new Date().toISOString(),
  })));
  const invoiceLineRows = [];
  const invoiceDocketRows = [];
  (data.invoices || []).forEach(invoice => {
    (invoice.lines || []).forEach((line, index) => {
      invoiceLineRows.push({
        id: line.id, invoice_id: invoice.id, line_no: index, order_item_id: line.order_item_id || null,
        docket_id: line.docket_id || null, part_id: line.part_id || null, part_number: line.part_number || '',
        part_name: line.part_name || '', quantity: line.quantity || 0, unit: line.unit || 'pcs',
        unit_price: line.unit_price || 0, line_total: line.line_total || 0, delivery_date: line.delivery_date || '',
      });
    });
    (invoice.docket_ids || []).forEach(docketId => {
      if (docketId) invoiceDocketRows.push({ invoice_id: invoice.id, docket_id: docketId });
    });
  });
  add('invoice_lines', ['id', 'invoice_id', 'line_no', 'order_item_id', 'docket_id', 'part_id', 'part_number', 'part_name', 'quantity', 'unit', 'unit_price', 'line_total', 'delivery_date'], invoiceLineRows);
  add('invoice_dockets', ['invoice_id', 'docket_id'], invoiceDocketRows, ['invoice_id', 'docket_id']);
  add('company_settings', ['key', 'value'], companyRows(data.company).map(row => ({
    key: row.key,
    value: row.value,
    row_version: data.company_versions && data.company_versions[row.key] || 1,
  })), ['key']);
  add('xero_settings', ['id', 'mode', 'client_id', 'client_secret_enc', 'auto_send', 'sales_account', 'tax_type', 'purchases_account', 'purchases_tax_type', 'tenant_id', 'tenant_name', 'access_token_enc', 'refresh_token_enc', 'access_expires_at', 'refresh_expires_at', 'connected_at', 'accounts', 'tax_rates', 'last_payment_sync_at', 'needs_reconnect', 'last_error', 'oauth_state'], [xero.rowFromSettings(data.xero)]);
  add('pickup_devices', ['id', 'token_hash', 'label', 'created_at', 'last_used_at', 'revoked_at', 'created_by'], (data.pickup_devices || []).map(row => ({
    id: row.id, token_hash: row.token_hash || '', label: row.label || '',
    created_at: row.created_at || new Date().toISOString(), last_used_at: row.last_used_at || null, revoked_at: row.revoked_at || null,
    created_by: row.created_by || null,
  })));
  add('google_drive_settings', ['id', 'refresh_token_enc', 'folder_id', 'folder_url', 'connected_at', 'oauth_state', 'last_error'], [{
    id: 1,
    refresh_token_enc: (data.google_drive && data.google_drive.refresh_token_enc) || '',
    folder_id: (data.google_drive && data.google_drive.folder_id) || '',
    folder_url: (data.google_drive && data.google_drive.folder_url) || '',
    connected_at: (data.google_drive && data.google_drive.connected_at) || '',
    oauth_state: (data.google_drive && data.google_drive.oauth_state) || '',
    last_error: (data.google_drive && data.google_drive.last_error) || '',
  }]);
  add('delivery_terms', ['id', 'label', 'sort_order'], (data.delivery_terms || []).map((row, index) => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, label: row.label || '', sort_order: row.sort_order || index + 1,
  })));
  add('purchase_orders', ['id', 'po_number', 'supplier', 'supplier_id', 'status', 'total', 'expected_date', 'notes', 'delivery_terms', 'created_at'], (data.purchase_orders || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, po_number: row.po_number, supplier: row.supplier || '', supplier_id: row.supplier_id || null, status: row.status || 'draft',
    total: row.total || 0, expected_date: row.expected_date || '', notes: row.notes || '', delivery_terms: row.delivery_terms || '',
    created_at: row.created_at || new Date().toISOString(),
  })));
  const poLineRows = [];
  (data.purchase_orders || []).forEach(order => {
    (order.lines || []).forEach((line, index) => {
      poLineRows.push({
        id: line.id, purchase_order_id: order.id, line_no: index, stock_id: line.stock_id || null,
        sku: line.sku || '', name: line.name || '', quantity: line.quantity == null ? 1 : line.quantity,
        unit_price: line.unit_price || 0, line_total: line.line_total || 0, supplier_part_no: line.supplier_part_no || '',
        expected_date: line.expected_date || '',
      });
    });
  });
  add('purchase_order_lines', ['id', 'purchase_order_id', 'line_no', 'stock_id', 'sku', 'name', 'quantity', 'unit_price', 'line_total', 'supplier_part_no', 'expected_date'], poLineRows);
  add('goods_receipts', ['id', 'number', 'purchase_order_id', 'received_at', 'received_by', 'notes', 'created_at', 'updated_at'], (data.goods_receipts || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null,
    number: row.number, purchase_order_id: row.purchase_order_id, received_at: row.received_at || '',
    received_by: row.received_by || null, notes: row.notes || '',
    created_at: row.created_at || new Date().toISOString(), updated_at: row.updated_at || row.created_at || new Date().toISOString(),
  })));
  const receiptLineRows = [];
  const receiptFileRows = [];
  (data.goods_receipts || []).forEach(receipt => {
    (receipt.lines || []).forEach((line, index) => {
      receiptLineRows.push({
        id: line.id, goods_receipt_id: receipt.id, line_no: index, purchase_order_line_id: line.purchase_order_line_id || null,
        stock_id: line.stock_id || null, quantity: line.quantity || 0,
      });
    });
    (receipt.files || []).forEach(file => {
      if (file && file.drive_url) receiptFileRows.push({ id: file.id, goods_receipt_id: receipt.id, name: file.name || '', drive_url: file.drive_url || '' });
    });
  });
  add('goods_receipt_lines', ['id', 'goods_receipt_id', 'line_no', 'purchase_order_line_id', 'stock_id', 'quantity'], receiptLineRows);
  add('goods_receipt_files', ['id', 'goods_receipt_id', 'name', 'drive_url'], receiptFileRows);
  add('supplier_bills', ['id', 'number', 'purchase_order_id', 'supplier_id', 'supplier_invoice_number', 'invoice_date', 'due_date', 'notes', 'subtotal', 'gst', 'total', 'amount_paid', 'status', 'xero_bill_id', 'xero_status', 'last_synced_at', 'last_error', 'created_at', 'updated_at'], (data.supplier_bills || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null,
    number: row.number, purchase_order_id: row.purchase_order_id || null, supplier_id: row.supplier_id || null,
    supplier_invoice_number: row.supplier_invoice_number || '', invoice_date: row.invoice_date || '', due_date: row.due_date || '',
    notes: row.notes || '', subtotal: row.subtotal || 0, gst: row.gst || 0, total: row.total || 0, amount_paid: row.amount_paid || 0,
    status: row.status || 'draft', xero_bill_id: row.xero_bill_id || '', xero_status: row.xero_status || '',
    last_synced_at: row.last_synced_at || '', last_error: row.last_error || '',
    created_at: row.created_at || new Date().toISOString(), updated_at: row.updated_at || row.created_at || new Date().toISOString(),
  })));
  const billLineRows = [];
  const billFileRows = [];
  (data.supplier_bills || []).forEach(bill => {
    (bill.lines || []).forEach((line, index) => {
      billLineRows.push({
        id: line.id, supplier_bill_id: bill.id, line_no: index, purchase_order_line_id: line.purchase_order_line_id || null,
        stock_id: line.stock_id || null, sku: line.sku || '', name: line.name || '', quantity: line.quantity || 0,
        unit_price: line.unit_price || 0, line_total: line.line_total || 0,
      });
    });
    (bill.files || []).forEach(file => {
      if (file && file.drive_url) billFileRows.push({ id: file.id, supplier_bill_id: bill.id, name: file.name || '', drive_url: file.drive_url || '' });
    });
  });
  add('supplier_bill_lines', ['id', 'supplier_bill_id', 'line_no', 'purchase_order_line_id', 'stock_id', 'sku', 'name', 'quantity', 'unit_price', 'line_total'], billLineRows);
  add('supplier_bill_files', ['id', 'supplier_bill_id', 'name', 'drive_url'], billFileRows);
  add('manufacturing_orders', ['id', 'mo_number', 'product', 'quantity', 'status', 'notes', 'part_id', 'due_date', 'created_at'], (data.manufacturing_orders || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, mo_number: row.mo_number, product: row.product || '', quantity: row.quantity || 1,
    status: row.status || 'planned', notes: row.notes || '', part_id: row.part_id || null, due_date: row.due_date || '',
    created_at: row.created_at || new Date().toISOString(),
  })));
  add('saved_views', ['id', 'user_id', 'module', 'name', 'settings', 'is_default', 'created_at'], (data.saved_views || []).map(row => ({
    id: row.id, row_version: Number(row.row_version) || 1, created_by: row.created_by || null, updated_by: row.updated_by || null, user_id: row.user_id, module: row.module || '', name: row.name || '',
    settings: row.settings || {}, is_default: !!row.is_default, created_at: row.created_at || new Date().toISOString(),
  })));
  const sequenceRows = Object.keys(data.sequences || {}).sort().map(key => ({
    key,
    value: data.sequences[key],
    row_version: data.sequence_versions && data.sequence_versions[key] || 1,
  }));
  add('number_sequences', ['key', 'value'], sequenceRows, ['key']);
  add('employees', ['id', 'name', 'pin_hash', 'active', 'created_at'], (data.employees || []).map(row => ({
    id: row.id, name: row.name || '', pin_hash: row.pin_hash || '', active: row.active !== false, created_at: row.created_at || new Date().toISOString(),
  })));
  add('working_hours', ['id', 'weekday', 'is_work_day', 'start_time', 'end_time', 'unpaid_break_min'], (data.working_hours || []).map(row => ({
    id: row.id || row.weekday, weekday: row.weekday, is_work_day: !!row.is_work_day, start_time: row.start_time || '06:30', end_time: row.end_time || '15:06',
    unpaid_break_min: Number(row.unpaid_break_min) || 0,
  })));
  add('attendance_settings', ['key', 'value'], [
    { key: 'job_cutoff', value: (data.attendance_settings && data.attendance_settings.job_cutoff) || '18:00' },
    { key: 'grace_minutes', value: String(data.attendance_settings && data.attendance_settings.grace_minutes != null ? data.attendance_settings.grace_minutes : 15) },
  ], ['key']);
  add('attendance_entries', ['id', 'employee_id', 'kind', 'started_at', 'ended_at', 'auto_clock_out', 'notes', 'created_at', 'updated_at', 'updated_by'], (data.attendance_entries || []).map(row => ({
    id: row.id, employee_id: row.employee_id, kind: row.kind || 'work', started_at: row.started_at, ended_at: row.ended_at || null,
    auto_clock_out: !!row.auto_clock_out, notes: row.notes || '', created_at: row.created_at || new Date().toISOString(),
    updated_at: row.updated_at || null, updated_by: row.updated_by || '',
  })));
  add('job_timers', ['id', 'employee_id', 'works_order_id', 'operation_id', 'started_at', 'ended_at', 'finished_qty', 'cutoff_stopped', 'needs_fix', 'created_at', 'updated_at', 'updated_by'], (data.job_timers || []).map(row => ({
    id: row.id, employee_id: row.employee_id, works_order_id: row.works_order_id, operation_id: row.operation_id,
    started_at: row.started_at, ended_at: row.ended_at || null, finished_qty: row.finished_qty == null ? null : row.finished_qty,
    cutoff_stopped: !!row.cutoff_stopped, needs_fix: !!row.needs_fix, created_at: row.created_at || new Date().toISOString(),
    updated_at: row.updated_at || null, updated_by: row.updated_by || '',
  })));
  add('attendance_audit', ['id', 'entity', 'entity_id', 'action', 'detail', 'actor', 'created_at'], (data.attendance_audit || []).map(row => ({
    id: row.id, entity: row.entity || '', entity_id: row.entity_id || null, action: row.action || '', detail: row.detail || '', actor: row.actor || '', created_at: row.created_at || new Date().toISOString(),
  })));
  add('leave_entries', ['id', 'employee_id', 'date', 'code', 'hours', 'notes', 'created_at', 'updated_at', 'updated_by'], (data.leave_entries || []).map(row => ({
    id: row.id, employee_id: row.employee_id, date: row.date || '', code: row.code || '', hours: Number(row.hours) || 0,
    notes: row.notes || '', created_at: row.created_at || new Date().toISOString(), updated_at: row.updated_at || null, updated_by: row.updated_by || '',
  })));
  add('public_holidays', ['id', 'date', 'name', 'created_at'], (data.public_holidays || []).map(row => ({
    id: row.id, date: row.date || '', name: row.name || '', created_at: row.created_at || new Date().toISOString(),
  })));
  add('attendance_day_reviews', ['id', 'employee_id', 'date', 'resolution', 'start_time', 'end_time', 'created_at', 'updated_at', 'updated_by'], (data.attendance_day_reviews || []).map(row => ({
    id: row.id, employee_id: row.employee_id, date: row.date || '', resolution: row.resolution || '',
    start_time: row.start_time || '', end_time: row.end_time || '',
    created_at: row.created_at || new Date().toISOString(), updated_at: row.updated_at || null, updated_by: row.updated_by || '',
  })));
  return tables;
}

const READ_CACHE_MS = 4000;
let readCache = null;
let readCacheAt = 0;
let readCacheGen = 0;
let readCacheLoad = null;

function freezeDeep(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  if (Array.isArray(value)) value.forEach(freezeDeep);
  else Object.keys(value).forEach(key => freezeDeep(value[key]));
  return value;
}

function invalidateReadCache() {
  readCache = null;
  readCacheAt = 0;
  readCacheGen += 1;
  readCacheLoad = null;
}

async function withRead(fn, prepare) {
  const now = Date.now();
  if (readCache && now - readCacheAt < READ_CACHE_MS) {
    await fn(readCache);
    return;
  }
  if (!readCacheLoad) {
    const gen = readCacheGen;
    readCacheLoad = (async () => {
      const data = await loadState();
      if (typeof prepare === 'function') prepare(data);
      freezeDeep(data);
      if (gen === readCacheGen) {
        readCache = data;
        readCacheAt = Date.now();
      }
      return data;
    })().finally(() => {
      if (readCacheLoad && gen === readCacheGen) readCacheLoad = null;
    });
  }
  const data = await readCacheLoad;
  await fn(data);
}

async function withData(fn) {
  invalidateReadCache();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(840021)');
    const data = await loadState(client);
    const before = JSON.parse(JSON.stringify(data));
    await fn(data, client);
    if (JSON.stringify(data) !== JSON.stringify(before)) await saveChanges(client, before, data);
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (rollbackErr) { /* connection already failed */ }
    throw err;
  } finally {
    invalidateReadCache();
    client.release();
  }
}

const ACTOR_LISTS = ['customers', 'suppliers', 'stock', 'parts', 'boms', 'routings', 'quotes', 'orders', 'works_orders', 'delivery_dockets', 'invoices', 'purchase_orders', 'manufacturing_orders', 'goods_receipts', 'supplier_bills'];

function stampActor(before, after) {
  const actor = after && after._actor;
  if (!actor) return;
  ACTOR_LISTS.forEach(key => {
    const now = after[key] || [];
    const prev = new Map((before[key] || []).map(row => [row.id, row]));
    now.forEach(row => {
      if (!row || row.id == null) return;
      const old = prev.get(row.id);
      if (!old) {
        if (!row.created_by) row.created_by = actor;
        row.updated_by = actor;
        return;
      }
      const left = Object.assign({}, old, { created_by: null, updated_by: null, row_version: null });
      const right = Object.assign({}, row, { created_by: null, updated_by: null, row_version: null });
      if (JSON.stringify(left) !== JSON.stringify(right)) row.updated_by = actor;
    });
  });
}

async function saveChanges(client, before, after) {
  stampActor(before, after);
  await applyDiff(client, collectRows(before), collectRows(after));
}

async function saveDirect(data) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const next = collectRows(data);
    const empty = next.map(table => ({ name: table.name, columns: table.columns, rows: [], key: table.key }));
    await applyDiff(client, empty, next);
    await alignQuoteSequence(client, false);
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (rollbackErr) { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  getPool,
  query,
  applyMetricUnits,
  applyDocumentNumbers,
  applyCustomersSuppliers,
  applyPartCustomers,
  applyOrderItems,
  applyOrderNumbers,
  allocateOrderNumber,
  allocateWorksOrderNumber,
  allocateDocketNumber,
  allocateInvoiceNumber,
  allocateGoodsReceiptNumber,
  allocateSupplierBillNumber,
  allocatePurchaseOrderNumber,
  previewSeries,
  saveSeriesStart,
  allocateCustomerNumber,
  allocateSupplierNumber,
  allocateQuoteNumber,
  saveQuoteNumberSettings,
  quoteNumberSettings,
  migrate,
  resetSchema,
  loadState,
  saveChanges,
  collectRows,
  saveDirect,
  withData,
  withRead,
  invalidateReadCache,
  poolConfig,
};
