const Costing = require('../public/costing.js');
const xero = require('./xero');
const { googleDriveDocError } = require('../public/customer-validation');

const DEFAULT_RATES = [
  { id: 1, name: 'Laser Rate', value: 2.20, unit: '$/min', category: 'laser' },
  { id: 2, name: 'Setup Fee', value: 80, unit: '$', category: 'laser' },
  { id: 3, name: 'Utilisation Default', value: 0.78, unit: '%', category: 'laser' },
  { id: 4, name: 'Mild Steel Cost', value: 3.20, unit: '$/kg', category: 'material' },
  { id: 5, name: 'Stainless Cost', value: 8.50, unit: '$/kg', category: 'material' },
  { id: 6, name: 'Aluminium Cost', value: 11.00, unit: '$/kg', category: 'material' },
  { id: 7, name: 'Laser Feed', value: 3000, unit: 'mm/min', category: 'laser' },
  { id: 8, name: 'Pierce Time', value: 1, unit: 's', category: 'laser' },
];

const COLLECTIONS = [
  'users', 'customers', 'suppliers', 'quotes', 'quote_items', 'orders', 'invoices', 'stock',
  'purchase_orders', 'goods_receipts', 'supplier_bills', 'manufacturing_orders', 'works_orders', 'delivery_dockets', 'boms', 'routings', 'parts',
  'product_groups', 'workstation_groups', 'saved_views',
  'employees', 'working_hours', 'attendance_entries', 'job_timers', 'attendance_audit', 'leave_entries', 'public_holidays', 'attendance_day_reviews',
];

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function attachAudit(data, row) {
  if (!row) return row;
  const nameOf = id => {
    const person = (data.users || []).find(user => user.id === id);
    return person ? (person.full_name || person.username || '') : '';
  };
  row.created_by_name = nameOf(row.created_by);
  row.updated_by_name = nameOf(row.updated_by);
  return row;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function assertFresh(record, body, label) {
  if (!record || !body || body.row_version == null || body.row_version === '') return;
  if (Number(body.row_version) !== Number(record.row_version || 1)) {
    throw httpError(409, 'This ' + label + ' was changed in another tab. Reload and try again.');
  }
}

function bumpVersion(record) {
  if (!record) return;
  record.row_version = Number(record.row_version || 1) + 1;
}

function nextId(list) {
  return (list || []).reduce((max, row) => Math.max(max, Number(row && row.id) || 0), 0) + 1;
}

// sequences[key] stores the last issued integer. The next call increments it.
function nextNumber(data, key, prefix, rows, field) {
  data.sequences = data.sequences || {};
  const prop = field || 'number';
  let max = Number(data.sequences[key]) || 0;
  const re = new RegExp('^' + prefix + '(\\d+)$');
  for (const row of rows || []) {
    const match = String((row && row[prop]) || '').match(re);
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  max += 1;
  data.sequences[key] = max;
  return prefix + String(max).padStart(5, '0');
}

function peekPartNumber(data) {
  const sequences = data.sequences || {};
  let max = Number(sequences.part) || 0;
  for (const row of data.parts || []) {
    const match = String((row && row.number) || '').match(/^AP(\d+)$/i);
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  return 'AP' + String(max + 1).padStart(5, '0');
}

function partNumberTaken(data, number, exceptId) {
  const key = String(number || '').trim().toLowerCase();
  return (data.parts || []).some(row => row.id !== exceptId && String(row.number || '').trim().toLowerCase() === key);
}

function followPartNumber(data, part) {
  const number = part.number || '';
  const same = id => Number(id) === Number(part.id);
  (data.orders || []).forEach(order => {
    if (same(order.part_id)) order.part_number = number;
    (order.lines || []).forEach(line => {
      if (same(line.part_id)) line.part_number = number;
    });
  });
  (data.works_orders || []).forEach(row => {
    if (same(row.part_id)) row.part_number = number;
  });
  (data.delivery_dockets || []).forEach(docket => {
    (docket.lines || []).forEach(line => {
      if (same(line.part_id)) line.part_number = number;
    });
  });
  (data.invoices || []).forEach(invoice => {
    (invoice.lines || []).forEach(line => {
      if (same(line.part_id)) line.part_number = number;
    });
  });
}

// BOM-AP04655, or BOM-AP04655-2 when the part already has a BOM. Routings use RT-.
function documentNumber(kind, partNumber, index) {
  const base = (kind === 'routing' ? 'RT-' : 'BOM-') + String(partNumber).trim();
  return index > 1 ? base + '-' + index : base;
}

function documentsForPart(data, part, kind) {
  const list = kind === 'routing' ? data.routings : data.boms;
  const primaryId = kind === 'routing' ? part.routing_id : part.bom_id;
  return (list || [])
    .filter(row => row && (row.part_id === part.id || row.id === primaryId))
    .slice()
    .sort((a, b) => {
      if (a.id === primaryId) return -1;
      if (b.id === primaryId) return 1;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
}

// Rewrite this part's BOM and routing numbers from its current part number.
// The document linked on the part keeps the plain number. Further documents
// for the same part take -2, -3, and so on, skipping any number already used.
function syncPartDocuments(data, part) {
  const partNumber = String(part && part.number || '').trim();
  if (!partNumber) return;
  for (const kind of ['bom', 'routing']) {
    const docs = documentsForPart(data, part, kind);
    const own = new Set(docs.map(row => row.id));
    const all = kind === 'routing' ? data.routings : data.boms;
    const taken = new Set((all || []).filter(row => row && !own.has(row.id)).map(row => row.number));
    let index = 1;
    for (const doc of docs) {
      let candidate = documentNumber(kind, partNumber, index);
      while (taken.has(candidate)) {
        index += 1;
        candidate = documentNumber(kind, partNumber, index);
      }
      doc.number = candidate;
      taken.add(candidate);
      index += 1;
    }
  }
}

function ensureRates(data) {
  let changed = false;
  if (!Array.isArray(data.rates)) {
    data.rates = [];
    changed = true;
  }
  for (const rate of DEFAULT_RATES) {
    if (!data.rates.some(row => row.name === rate.name)) {
      const id = data.rates.some(row => row.id === rate.id) ? nextId(data.rates) : rate.id;
      data.rates.push(Object.assign({}, rate, { id }));
      changed = true;
    }
  }
  return changed;
}

function ensureShape(data) {
  let changed = false;
  for (const key of COLLECTIONS) {
    if (!Array.isArray(data[key])) {
      data[key] = [];
      changed = true;
    }
  }
  if (!data.sequences || typeof data.sequences !== 'object' || Array.isArray(data.sequences)) {
    data.sequences = {};
    changed = true;
  }
  if (!data.xero || typeof data.xero !== 'object' || Array.isArray(data.xero)) {
    data.xero = xero.blankSettings();
    changed = true;
  }
  if (!Array.isArray(data.pickup_devices)) {
    data.pickup_devices = [];
    changed = true;
  }
  if (!data.google_drive || typeof data.google_drive !== 'object' || Array.isArray(data.google_drive)) {
    data.google_drive = require('./pickup').blankDrive();
    changed = true;
  }
  if (ensureRates(data)) changed = true;
  return changed;
}

function blankVersion(note, when, user) {
  return {
    version_no: 1,
    created_at: when,
    user: user || 'Sales',
    notes: note || 'Current version',
  };
}

function pushVersion(doc, username, note) {
  doc.versions = Array.isArray(doc.versions) ? doc.versions : [];
  const versionNo = doc.versions.reduce((max, row) => Math.max(max, Number(row.version_no) || 0), 0) + 1;
  doc.versions.push({
    version_no: versionNo,
    created_at: new Date().toISOString(),
    user: username || 'Sales',
    notes: note || '',
    lines: JSON.parse(JSON.stringify(doc.lines || [])),
    other_fixed_cost: doc.other_fixed_cost == null ? null : num(doc.other_fixed_cost),
    other_variable_cost: doc.other_variable_cost == null ? null : num(doc.other_variable_cost),
  });
}

const EXAMPLE_VERSION_AT = '2026-12-11T09:24:00.000Z';

// Sheet cost is stored at 3 decimals so 2.5 sheets land on the MRPeasy BOM cost of 268.26.
const ZINC_SHEET_COST = 107.304;

function ensureExample(data) {
  ensureShape(data);
  let changed = false;

  const exampleGroups = [
    { code: 'V00052', name: 'ASTON LASER', type: 'subcontract', hourly_rate: 0, laser: true },
    { code: 'WCT00005', name: 'FOLDING', type: 'in-house', hourly_rate: 120, laser: false },
    { code: 'V00009', name: 'United Fasteners', type: 'subcontract', hourly_rate: 0, laser: false },
    { code: 'WSG00014', name: 'ASSEMBLY', type: 'in-house', hourly_rate: 90, laser: false },
    { code: 'WCT00001', name: 'MIG WELDING', type: 'in-house', hourly_rate: 100, laser: false },
    { code: 'WCT00003', name: 'GRINDING', type: 'in-house', hourly_rate: 90, laser: false },
  ];
  for (const group of exampleGroups) {
    if (!data.workstation_groups.some(row => row.code === group.code)) {
      data.workstation_groups.push(Object.assign({ id: nextId(data.workstation_groups) }, group));
      changed = true;
    }
  }

  let productGroup = data.product_groups.find(row => row.code === 'PG00026');
  if (!productGroup) {
    productGroup = { id: nextId(data.product_groups), code: 'PG00026', name: 'SHT-ZA' };
    data.product_groups.push(productGroup);
    changed = true;
  }
  data.sequences.product_group = Math.max(Number(data.sequences.product_group) || 0, 26);

  let sheet = data.stock.find(row => row.sku === 'SHT-ZAN-1.6-1500-3000');
  if (!sheet) {
    sheet = {
      id: nextId(data.stock),
      name: 'SHT-ZAN-1.6-1500-3000 SHEET ZINC ANNEAL',
      sku: 'SHT-ZAN-1.6-1500-3000',
      on_hand: 20,
      available: 20,
      location: 'Main',
      unit: 'sht',
      cost: ZINC_SHEET_COST,
      product_group_id: productGroup.id,
      created_at: EXAMPLE_VERSION_AT,
    };
    data.stock.push(sheet);
    changed = true;
  } else if (sheet.product_group_id == null) {
    sheet.product_group_id = productGroup.id;
    changed = true;
  }

  if (!data.parts.some(row => row.number === 'AP04655')) {
    const groupId = code => {
      const found = data.workstation_groups.find(row => row.code === code);
      return found ? found.id : null;
    };
    const partId = nextId(data.parts);
    const bomId = nextId(data.boms);
    const routingId = nextId(data.routings);
    const bom = {
      id: bomId,
      number: 'BOM-AP04655',
      name: 'AP04655 DM2D_1250H_1200W_350D_Q23865 AWM BOM',
      part_id: partId,
      routing_id: routingId,
      lines: [
        {
          id: 1,
          product_group_id: productGroup.id,
          stock_id: sheet.id,
          notes: '',
          uom: sheet.unit || 'sht',
          quantity: 2.5,
          fixed_quantity: null,
        },
      ],
      versions: [blankVersion('Current version', EXAMPLE_VERSION_AT, 'Sales')],
      created_at: EXAMPLE_VERSION_AT,
      updated_at: EXAMPLE_VERSION_AT,
    };
    const op = (id, code, description, setup, cycle, fixed, variable, variableOverride) => ({
      id,
      workstation_group_id: groupId(code),
      description,
      setup_min: setup,
      cycle_min: cycle,
      fixed_cost: fixed,
      variable_cost: variable,
      fixed_override: false,
      variable_override: variableOverride,
      capacity: 1,
      time_payment: false,
      piece_payment: null,
      department: '',
    });
    const routing = {
      id: routingId,
      number: 'RT-AP04655',
      name: 'AP04655 DM2D_1250H_1200W_350D_Q23865 AWM routing',
      part_id: partId,
      bom_id: bomId,
      lines: [
        op(1, 'V00052', '16MM ZA AND 3MM GAL', 0, 0, 0, 100, true),
        op(2, 'WCT00005', '', 220, 85, 440, 170, false),
        op(3, 'V00009', 'nutserts', 0, 0, 0, 10, true),
        op(4, 'WSG00014', 'NUTSERTS ONLY ON FLOOR', 1, 10, 1.5, 15, false),
        op(5, 'WCT00001', 'weld + Grind', 30, 460, 50, 766.67, false),
        op(6, 'WCT00003', '', 1, 60, 1.5, 90, false),
      ],
      other_fixed_cost: null,
      other_variable_cost: null,
      versions: [blankVersion('Current version', EXAMPLE_VERSION_AT, 'Sales')],
      created_at: EXAMPLE_VERSION_AT,
      updated_at: EXAMPLE_VERSION_AT,
    };
    const part = {
      id: partId,
      number: 'AP04655',
      name: 'DM2D_1250H_1200W_350D_Q23865 AWM',
      uom: 'pcs',
      weight: null,
      weight_unit: 'kg',
      procured: false,
      not_for_sale: false,
      quality_control: false,
      serial_numbers: false,
      show_parts: false,
      standalone_mo: false,
      revision: 'B0',
      file_location: 'G:\\My Drive\\MANUFACTURING\\DRAWINGS\\CN00043\\AP04655',
      selling_prices: [{ min_qty: 0, price: null }],
      files: [
        {
          id: 1,
          name: 'DM2D_1250H_1200W_350D_Q23865_AWM Heidelberg Bayswater_B0.pdf',
          drive_url: '',
          created_at: EXAMPLE_VERSION_AT,
        },
      ],
      bom_id: bomId,
      routing_id: routingId,
      created_at: EXAMPLE_VERSION_AT,
      updated_at: EXAMPLE_VERSION_AT,
    };
    data.boms.push(bom);
    data.routings.push(routing);
    data.parts.push(part);
    changed = true;
  }

  data.sequences.part = Math.max(Number(data.sequences.part) || 0, 4655);
  data.sequences.bom = Math.max(Number(data.sequences.bom) || 0, 3982);
  data.sequences.routing = Math.max(Number(data.sequences.routing) || 0, 3988);
  return changed;
}

function indexById(list) {
  const map = {};
  for (const row of list || []) {
    map[row.id] = row;
    map[String(row.id)] = row;
  }
  return map;
}

function normalizePrices(list) {
  if (!Array.isArray(list)) return [];
  return list.map(row => ({
    min_qty: row.min_qty === '' || row.min_qty == null ? null : num(row.min_qty),
    price: row.price === '' || row.price == null ? null : num(row.price),
  })).filter(row => row.min_qty != null || row.price != null);
}

function assignLineIds(lines, previous) {
  const used = new Set();
  return lines.map(line => {
    let id = Number(line.id);
    if (!id || used.has(id)) id = 0;
    if (!id) {
      const maxPrev = (previous || []).reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
      const maxNow = lines.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0);
      id = Math.max(maxPrev, maxNow, ...used, 0) + 1;
    }
    used.add(id);
    return Object.assign({}, line, { id });
  });
}

function normalizeBomLines(lines, stock) {
  if (!Array.isArray(lines)) return [];
  const stockById = indexById(stock);
  return lines.filter(line => line && (line.stock_id || line.notes || num(line.quantity) || num(line.fixed_quantity))).map(line => {
    const item = stockById[Number(line.stock_id)] || null;
    let productGroupId = line.product_group_id ? Number(line.product_group_id) : null;
    if (!productGroupId && item && item.product_group_id) productGroupId = item.product_group_id;
    let uom = line.uom != null ? String(line.uom) : '';
    if (!uom && item && item.unit) uom = item.unit;
    return {
      id: Number(line.id) || undefined,
      product_group_id: productGroupId,
      stock_id: line.stock_id ? Number(line.stock_id) : null,
      notes: String(line.notes || ''),
      uom,
      quantity: num(line.quantity),
      fixed_quantity: line.fixed_quantity === '' || line.fixed_quantity == null ? null : num(line.fixed_quantity),
    };
  }).filter(line => line.stock_id);
}

function normalizeRoutingLines(lines) {
  if (!Array.isArray(lines)) return [];
  return lines.filter(line => {
    if (!line) return false;
    return line.workstation_group_id || String(line.description || '').trim() || num(line.setup_min) || num(line.cycle_min)
      || num(line.fixed_cost) || num(line.variable_cost) || num(line.piece_payment);
  }).map(line => ({
    id: Number(line.id) || undefined,
    workstation_group_id: line.workstation_group_id ? Number(line.workstation_group_id) : null,
    description: String(line.description || ''),
    setup_min: num(line.setup_min),
    cycle_min: num(line.cycle_min),
    fixed_cost: num(line.fixed_cost),
    variable_cost: num(line.variable_cost),
    fixed_override: !!line.fixed_override,
    variable_override: !!line.variable_override,
    capacity: line.capacity == null || line.capacity === '' ? 1 : (num(line.capacity) || 1),
    time_payment: !!line.time_payment,
    piece_payment: line.piece_payment === '' || line.piece_payment == null ? null : num(line.piece_payment),
    department: String(line.department || ''),
    thickness_mm: line.thickness_mm === '' || line.thickness_mm == null ? null : num(line.thickness_mm),
  }));
}

function costInputs(data, bom, routing, qty, pricing) {
  return Costing.quoteLineCost({
    bomLines: bom ? bom.lines : [],
    routingLines: routing ? routing.lines : [],
    stockById: indexById(data.stock),
    groupsById: indexById(data.workstation_groups),
    qty,
    otherFixed: routing ? routing.other_fixed_cost : 0,
    otherVariable: routing ? routing.other_variable_cost : 0,
    pricing,
  });
}

function presentPart(data, part) {
  const bom = data.boms.find(row => row.id === part.bom_id) || null;
  const routing = data.routings.find(row => row.id === part.routing_id) || null;
  const cost = costInputs(data, bom, routing, 1, { pricing_mode: 'markup', markup_pct: 0 });
  const customer = (data.customers || []).find(row => row.id === part.customer_id);
  return attachAudit(data, Object.assign({}, part, {
    customer_number: customer ? (customer.number || '') : '',
    customer_name: customer ? (customer.name || '') : '',
    bom,
    routing,
    net_cost: cost.unitCost,
    bom_cost: cost.bomCost,
    routing_cost: cost.routingCost,
    routing_minutes: cost.routingMinutes,
    cost_breakdown: {
      material: cost.material,
      labour: cost.labour,
      subcontract: cost.subcontract,
      setup: cost.setup,
    },
  }));
}

function applyBom(data, part, bomIn, username) {
  const now = new Date().toISOString();
  let bom = part.bom_id ? data.boms.find(row => row.id === part.bom_id) : null;
  if (!bom) {
    bom = {
      id: nextId(data.boms),
      number: '',
      part_id: part.id,
      lines: [],
      versions: [],
      created_at: now,
    };
    data.boms.push(bom);
    part.bom_id = bom.id;
  }
  if (bomIn) {
    const lines = assignLineIds(normalizeBomLines(bomIn.lines, data.stock), bom.lines);
    const name = bomIn.name ? String(bomIn.name) : (part.number + ' ' + part.name + ' BOM');
    const changed = JSON.stringify(bom.lines) !== JSON.stringify(lines) || bom.name !== name;
    bom.lines = lines;
    bom.name = name;
    if (changed) pushVersion(bom, username, bom.versions && bom.versions.length ? 'Updated' : 'Created');
  }
  if (!bom.versions || !bom.versions.length) pushVersion(bom, username, 'Created');
  bom.part_id = part.id;
  bom.updated_at = now;
  bumpVersion(bom);
  syncPartDocuments(data, part);
  return bom;
}

function applyRouting(data, part, routingIn, username) {
  const now = new Date().toISOString();
  let routing = part.routing_id ? data.routings.find(row => row.id === part.routing_id) : null;
  if (!routing) {
    routing = {
      id: nextId(data.routings),
      number: '',
      part_id: part.id,
      lines: [],
      other_fixed_cost: null,
      other_variable_cost: null,
      versions: [],
      created_at: now,
    };
    data.routings.push(routing);
    part.routing_id = routing.id;
  }
  if (routingIn) {
    const lines = assignLineIds(normalizeRoutingLines(routingIn.lines), routing.lines);
    const name = routingIn.name ? String(routingIn.name) : (part.number + ' ' + part.name + ' routing');
    const otherFixed = routingIn.other_fixed_cost === '' || routingIn.other_fixed_cost == null ? null : num(routingIn.other_fixed_cost);
    const otherVariable = routingIn.other_variable_cost === '' || routingIn.other_variable_cost == null ? null : num(routingIn.other_variable_cost);
    const changed = JSON.stringify(routing.lines) !== JSON.stringify(lines)
      || routing.name !== name
      || routing.other_fixed_cost !== otherFixed
      || routing.other_variable_cost !== otherVariable;
    routing.lines = lines;
    routing.name = name;
    routing.other_fixed_cost = otherFixed;
    routing.other_variable_cost = otherVariable;
    if (changed) pushVersion(routing, username, routing.versions && routing.versions.length ? 'Updated' : 'Created');
  }
  if (!routing.versions || !routing.versions.length) pushVersion(routing, username, 'Created');
  routing.part_id = part.id;
  routing.updated_at = now;
  bumpVersion(routing);
  syncPartDocuments(data, part);
  return routing;
}

function readPartFields(src, part) {
  const name = String((src && src.name != null ? src.name : part && part.name) || '').trim();
  return { name, src: src || {} };
}

function upsertPart(data, body, username) {
  ensureShape(data);
  const src = (body && (body.part || body)) || {};
  const partId = (body && body.part_id) || src.id || null;
  let part = partId ? data.parts.find(row => row.id === Number(partId)) : null;
  const now = new Date().toISOString();
  const fields = readPartFields(src, part);
  if (!fields.name) throw httpError(400, 'Part name is required');

  if (!part) {
    const requested = String(fields.src.number == null ? '' : fields.src.number).trim();
    const suggested = peekPartNumber(data);
    let number;
    if (!requested || requested.toLowerCase() === suggested.toLowerCase()) {
      number = nextNumber(data, 'part', 'AP', data.parts);
    } else {
      if (partNumberTaken(data, requested, null)) throw httpError(400, 'Part number ' + requested + ' is already used');
      number = requested;
    }
    part = {
      id: nextId(data.parts),
      number,
      files: [],
      drive_url: '',
      customer_id: null,
      created_at: now,
    };
    data.parts.push(part);
  } else if (fields.src.number != null) {
    const next = String(fields.src.number).trim();
    if (!next) throw httpError(400, 'Part number is required');
    if (next.toLowerCase() !== String(part.number || '').trim().toLowerCase()) {
      if (partNumberTaken(data, next, part.id)) throw httpError(400, 'Part number ' + next + ' is already used');
      part.number = next;
      followPartNumber(data, part);
    } else if (next !== part.number) {
      part.number = next;
      followPartNumber(data, part);
    }
  }

  part.name = fields.name;
  part.uom = fields.src.uom != null ? String(fields.src.uom) : (part.uom || 'pcs');
  part.weight = fields.src.weight === '' || fields.src.weight == null ? null : num(fields.src.weight);
  part.weight_unit = 'kg';
  part.procured = !!fields.src.procured;
  part.not_for_sale = !!fields.src.not_for_sale;
  part.quality_control = !!fields.src.quality_control;
  part.serial_numbers = !!fields.src.serial_numbers;
  part.show_parts = !!fields.src.show_parts;
  part.standalone_mo = !!fields.src.standalone_mo;
  part.revision = fields.src.revision != null ? String(fields.src.revision) : (part.revision || '');
  if (fields.src.notes != null) part.notes = String(fields.src.notes);
  else if (part.notes == null) part.notes = '';
  part.file_location = fields.src.file_location != null ? String(fields.src.file_location) : (part.file_location || '');
  if (fields.src.customer_id !== undefined) {
    const raw = fields.src.customer_id;
    const customerId = raw === '' || raw == null ? null : Number(raw);
    if (customerId && !data.customers.some(row => row.id === customerId)) throw httpError(400, 'Customer not found');
    part.customer_id = customerId;
  }
  if (fields.src.drive_url != null) {
    const driveUrl = String(fields.src.drive_url).trim();
    if (driveUrl && !/^https?:\/\//i.test(driveUrl)) throw httpError(400, 'Drive folder link must start with http:// or https://');
    part.drive_url = driveUrl;
  } else if (part.drive_url == null) part.drive_url = '';
  if (fields.src.selling_prices) part.selling_prices = normalizePrices(fields.src.selling_prices);
  else if (!Array.isArray(part.selling_prices)) part.selling_prices = [];
  if (!Array.isArray(part.files)) part.files = [];
  part.updated_at = now;
  bumpVersion(part);

  const bomIn = (body && body.bom) || fields.src.bom || null;
  const routingIn = (body && body.routing) || fields.src.routing || null;
  const bom = applyBom(data, part, bomIn, username);
  const routing = applyRouting(data, part, routingIn, username);
  bom.routing_id = routing.id;
  routing.bom_id = bom.id;
  return part;
}

function pricingFromLine(line) {
  return {
    pricing_mode: (line && line.pricing_mode) || 'markup',
    markup_pct: line && line.markup_pct,
    margin_pct: line && line.margin_pct,
    unit_price: line && line.unit_price,
  };
}

function saveQuote(data, quote, body, username, quoteNumber) {
  ensureShape(data);
  const payload = body || {};
  assertFresh(quote, payload, 'quote');
  if (!payload.customer_id) throw httpError(400, 'Customer is required');
  const customer = data.customers.find(row => row.id === Number(payload.customer_id));
  if (!customer) throw httpError(400, 'Customer not found');
  const lines = Array.isArray(payload.lines) ? payload.lines : [];
  if (!lines.length) throw httpError(400, 'Add at least one part line');

  const now = new Date().toISOString();
  let created = quote;
  if (!created) {
    if (!quoteNumber) throw httpError(500, 'Quote number was not allocated');
    created = {
      id: nextId(data.quotes),
      quote_number: quoteNumber,
      status: 'draft',
      created_at: now,
      total: 0,
    };
    data.quotes.push(created);
  }

  const items = [];
  for (const line of lines) {
    let part;
    if (line && line.part) {
      part = upsertPart(data, {
        part_id: line.part_id || line.part.id,
        part: line.part,
        bom: line.part.bom,
        routing: line.part.routing,
      }, username);
    } else if (line && line.part_id) {
      part = data.parts.find(row => row.id === Number(line.part_id));
      if (!part) throw httpError(400, 'Part not found');
    } else {
      throw httpError(400, 'Each line needs a part');
    }
    if (!part.customer_id) part.customer_id = customer.id;
    const qty = Number(line.quantity);
    if (!Number.isFinite(qty) || qty <= 0) throw httpError(400, 'Quantity must be greater than zero');
    const bom = data.boms.find(row => row.id === part.bom_id) || null;
    const routing = data.routings.find(row => row.id === part.routing_id) || null;
    const cost = costInputs(data, bom, routing, qty, pricingFromLine(line));
    items.push({
      id: nextId(data.quote_items.concat(items)),
      quote_id: created.id,
      part_id: part.id,
      quantity: qty,
      pricing_mode: cost.pricing_mode,
      markup_pct: cost.markup_pct,
      margin_pct: cost.margin_pct,
      unit_cost: cost.unitCost,
      unit_price: cost.unitPrice,
      total: cost.lineTotal,
      material: cost.material,
      labour: cost.labour,
      subcontract: cost.subcontract,
      setup: cost.setup,
      section: String((line && line.section) || ''),
    });
  }

  data.quote_items = data.quote_items.filter(row => row.quote_id !== created.id).concat(items);
  created.customer_id = Number(payload.customer_id);
  created.notes = String(payload.notes || '');
  created.valid_until = payload.valid_until != null ? String(payload.valid_until) : (created.valid_until || '');
  created.reference = payload.reference != null ? String(payload.reference) : (created.reference || '');
  created.delivery_terms = payload.delivery_terms != null ? String(payload.delivery_terms) : (created.delivery_terms || '');
  created.requested_by = payload.requested_by != null ? String(payload.requested_by) : (created.requested_by || '');
  created.total = Costing.round2(items.reduce((sum, row) => sum + row.total, 0));
  created.updated_at = now;
  if (!created.status) created.status = 'draft';
  bumpVersion(created);
  return created;
}

function presentQuote(data, quote) {
  const items = data.quote_items.filter(row => row.quote_id === quote.id).map(item => {
    const part = data.parts.find(row => row.id === item.part_id) || null;
    const presented = part ? presentPart(data, part) : null;
    const live = part ? costInputs(
      data,
      presented.bom,
      presented.routing,
      item.quantity,
      { pricing_mode: item.pricing_mode, markup_pct: item.markup_pct, margin_pct: item.margin_pct, unit_price: item.unit_price }
    ) : null;
    return Object.assign({}, item, {
      part: presented,
      live: live ? {
        material: live.material,
        labour: live.labour,
        subcontract: live.subcontract,
        setup: live.setup,
        unit_cost: live.unitCost,
        unit_price: live.unitPrice,
        total: live.lineTotal,
        markup_pct: live.markup_pct,
        margin_pct: live.margin_pct,
        bom_cost: live.bomCost,
        routing_cost: live.routingCost,
        routing_minutes: live.routingMinutes,
      } : null,
    });
  });
  const customer = data.customers.find(row => row.id === quote.customer_id);
  return attachAudit(data, Object.assign({}, quote, {
    customer_name: customer ? customer.name : '-',
    customer_number: customer ? (customer.number || '') : '',
    customer_drive_url: customer ? (customer.drive_url || '') : '',
    customer_drive_path: customer ? (customer.drive_path || '') : '',
    customer_phone: customer ? (customer.phone || '') : '',
    customer_address: customer ? (customer.address || '') : '',
    customer_contact: customer ? (customer.contact || '') : '',
    items,
  }, quoteOrderSummary(data, quote)));
}

function quoteOrderSummary(data, quote) {
  const linked = (data.orders || []).filter(row => row.quote_id === quote.id).sort((a, b) => a.id - b.id);
  const first = linked[0];
  return {
    order_id: first ? first.id : null,
    order_number: first ? first.order_number : '',
    order_count: linked.length,
  };
}

function presentOrder(data, order) {
  const customer = data.customers.find(row => row.id === order.customer_id);
  const quote = (data.quotes || []).find(row => row.id === order.quote_id);
  return attachAudit(data, Object.assign({}, order, {
    customer_name: customer ? customer.name : '-',
    customer_number: customer ? (customer.number || '') : '',
    quote_number: quote ? quote.quote_number : '',
    lines: (order.lines || []).map(line => Object.assign({}, line, {
      due_date: line.due_date ? String(line.due_date) : null,
      effective_due_date: (line.due_date || order.due_date || ''),
    })),
    po_files: order.po_files || [],
    po_attached: !!(order.po_files && order.po_files.length),
  }));
}

function syncOrderFromLines(order) {
  const lines = order.lines || [];
  const first = lines[0];
  order.part_id = first && first.part_id ? first.part_id : null;
  order.part_number = first ? (first.part_number || '') : '';
  order.part_name = first ? (first.part_name || '') : '';
  order.quantity = first ? first.quantity : null;
  order.total = Costing.round2(lines.reduce((sum, line) => sum + (Number(line.line_total) || 0), 0));
}

function nextOrderItemId(data) {
  const lines = [];
  (data.orders || []).forEach(order => (order.lines || []).forEach(line => lines.push(line)));
  return nextId(lines);
}

function lineDueDate(value, orderDue) {
  const due = value == null ? '' : String(value).trim();
  if (!due) return null;
  if (orderDue && due === String(orderDue)) return null;
  return due;
}

function effectiveLineDue(line, orderDue) {
  return (line && line.due_date) || orderDue || '';
}

function orderLineLocked(data, line) {
  if (!line || !line.id) return false;
  const stats = require('./fulfilment').lineStats(data, line);
  return stats.delivered > 1e-9 || stats.invoiced > 1e-9;
}

function findExistingOrderLine(existing, line, index) {
  if (!existing || !existing.lines) return null;
  if (line && line.id) {
    const found = existing.lines.find(row => Number(row.id) === Number(line.id));
    if (found) return found;
  }
  return existing.lines[index] || null;
}

function assertOrderLinesEditable(data, existing, payload, options) {
  if (!existing) return;
  const adminOverride = !!(options && options.adminOverride);
  const incoming = Array.isArray(payload.lines) ? payload.lines.filter(line => line && line.include !== false) : [];
  const used = new Set();
  (existing.lines || []).forEach((line, index) => {
    if (!orderLineLocked(data, line)) return;
    const matchIndex = incoming.findIndex((row, rowIndex) => {
      if (used.has(rowIndex)) return false;
      if (row.id && Number(row.id) === Number(line.id)) return true;
      return !row.id && rowIndex === index;
    });
    if (matchIndex < 0) throw httpError(400, (line.part_number || 'This line') + ' has been delivered or invoiced and cannot be removed');
    used.add(matchIndex);
    const match = incoming[matchIndex];
    const qty = Number(match.quantity);
    const price = match.unit_price != null && match.unit_price !== '' ? Number(match.unit_price) : Number(line.unit_price);
    const partId = match.part_id != null && match.part_id !== '' ? Number(match.part_id) : Number(line.part_id);
    const headerDue = payload.due_date != null ? payload.due_date : existing.due_date;
    const previousDue = line.due_date ? String(line.due_date) : null;
    const due = match.due_date === undefined ? previousDue : lineDueDate(match.due_date, headerDue);
    const qtyChanged = Math.abs(qty - Number(line.quantity)) > 1e-9;
    const priceChanged = Math.abs(price - Number(line.unit_price)) > 1e-9;
    if (partId !== Number(line.part_id) || due !== previousDue) {
      throw httpError(400, (line.part_number || 'This line') + ' has been delivered or invoiced and cannot be changed');
    }
    if (!adminOverride && (qtyChanged || priceChanged)) {
      throw httpError(400, (line.part_number || 'This line') + ' has been delivered or invoiced and cannot be changed');
    }
    if (adminOverride && qtyChanged && !(qty > 0)) {
      throw httpError(400, 'Quantity must be greater than zero');
    }
  });
}

function lineFromPart(data, part, quantity, unitPrice, quoteItemId, dueDate) {
  const qty = Number(quantity);
  const price = Number(unitPrice) || 0;
  const bom = data.boms.find(row => row.id === part.bom_id) || null;
  const routing = data.routings.find(row => row.id === part.routing_id) || null;
  return {
    part_id: part.id,
    part_number: part.number || '',
    part_name: part.name || '',
    quantity: qty,
    unit_price: price,
    line_total: Costing.round2(qty * price),
    bom_id: bom ? bom.id : null,
    routing_id: routing ? routing.id : null,
    quote_item_id: quoteItemId || null,
    due_date: dueDate || null,
  };
}

function buildOrderLines(data, payload) {
  const raw = Array.isArray(payload.lines) ? payload.lines : [];
  if (!raw.length && payload.part_id) {
    raw.push({
      part_id: payload.part_id,
      quantity: payload.quantity,
      unit_price: payload.unit_price,
      line_total: payload.total,
      due_date: payload.due_date,
    });
  }
  const chosen = raw.filter(line => line && line.include !== false);
  if (!chosen.length) throw httpError(400, 'Add at least one part line');
  const orderDue = payload.due_date != null ? String(payload.due_date) : '';
  return chosen.map(line => {
    const part = data.parts.find(row => row.id === Number(line.part_id));
    if (!part) throw httpError(400, 'Part not found');
    const qty = Number(line.quantity);
    if (!(qty > 0)) throw httpError(400, 'Quantity must be greater than zero');
    let price = line.unit_price != null && line.unit_price !== '' ? Number(line.unit_price) : null;
    if (price == null && line.line_total != null && qty > 0) price = Number(line.line_total) / qty;
    if (price == null) {
      const cost = orderAmountForPart(data, part, qty);
      price = qty > 0 ? cost.totalCost / qty : cost.totalCost;
    }
    const built = lineFromPart(data, part, qty, price, line.quote_item_id, lineDueDate(line.due_date, orderDue));
    if (line.id) built.id = Number(line.id);
    return built;
  });
}

function saveOrder(data, existing, body, orderNumber, options) {
  ensureShape(data);
  const payload = Object.assign({}, body || {});
  assertFresh(existing, payload, 'order');
  if (payload.due_date == null && existing) payload.due_date = existing.due_date || '';
  assertOrderLinesEditable(data, existing, payload, options);
  const lines = buildOrderLines(data, payload).map((line, index) => {
    const previous = findExistingOrderLine(existing, line, index);
    return Object.assign({ id: previous && previous.id ? previous.id : (line.id || nextOrderItemId(data)) }, line, { line_no: index });
  });
  // nextOrderItemId only sees already stored lines. Assign ids after, uniquely.
  const used = new Set();
  (data.orders || []).forEach(order => {
    if (existing && order.id === existing.id) return;
    (order.lines || []).forEach(line => used.add(line.id));
  });
  lines.forEach(line => {
    if (!line.id || used.has(line.id)) {
      let id = 1;
      while (used.has(id)) id += 1;
      line.id = id;
    }
    used.add(line.id);
  });
  const now = new Date().toISOString();
  if (!existing && !orderNumber) throw httpError(500, 'Order number was not allocated');
  const order = existing || {
    id: nextId(data.orders),
    order_number: orderNumber,
    status: 'confirmed',
    created_at: now,
    lines: [],
  };
  if (!existing) data.orders.push(order);
  order.customer_id = payload.customer_id ? Number(payload.customer_id) : null;
  order.quote_id = payload.quote_id ? Number(payload.quote_id) : (order.quote_id || null);
  order.due_date = payload.due_date != null ? String(payload.due_date) : (order.due_date || '');
  order.customer_po = payload.customer_po != null ? String(payload.customer_po) : (order.customer_po || '');
  order.shipping_address = payload.shipping_address != null ? String(payload.shipping_address) : (order.shipping_address || '');
  order.delivery_terms = payload.delivery_terms != null ? String(payload.delivery_terms) : (order.delivery_terms || '');
  order.notes = payload.notes != null ? String(payload.notes) : (order.notes || '');
  order.status = order.status || 'confirmed';
  order.lines = lines;
  if (!Array.isArray(order.po_files)) order.po_files = [];
  if (Array.isArray(payload.po_files)) applyPoFiles(data, order, payload.po_files);
  syncOrderFromLines(order);
  bumpVersion(order);
  return order;
}

function nextPoFileId(data) {
  const rows = [];
  (data.orders || []).forEach(order => (order.po_files || []).forEach(file => rows.push(file)));
  return nextId(rows);
}

function normalizePoFile(body, id, createdAt) {
  const src = body || {};
  const driveUrl = String(src.drive_url || '').trim();
  const message = googleDriveDocError(driveUrl);
  if (message) throw httpError(400, message);
  return {
    id,
    name: String(src.name || src.label || '').trim(),
    drive_url: driveUrl,
    drive_path: String(src.drive_path || '').trim(),
    created_at: createdAt || src.created_at || new Date().toISOString(),
  };
}

function applyPoFiles(data, order, list) {
  const used = new Set();
  (data.orders || []).forEach(row => {
    if (row.id === order.id) return;
    (row.po_files || []).forEach(file => used.add(Number(file.id)));
  });
  order.po_files = (list || []).map(file => {
    let id = Number(file && file.id);
    if (!id || used.has(id)) {
      id = 1;
      while (used.has(id)) id += 1;
    }
    used.add(id);
    return normalizePoFile(file, id, file && file.created_at);
  });
  return order.po_files;
}

function addPoFile(data, order, body) {
  if (!Array.isArray(order.po_files)) order.po_files = [];
  const file = normalizePoFile(body, nextPoFileId(data));
  order.po_files.push(file);
  return file;
}

function updatePoFile(order, fileId, body) {
  const file = (order.po_files || []).find(row => row.id === Number(fileId));
  if (!file) throw httpError(404, 'PO link not found');
  const next = normalizePoFile(body, file.id, file.created_at);
  Object.assign(file, next);
  return file;
}

function removePoFile(order, fileId) {
  const before = (order.po_files || []).length;
  order.po_files = (order.po_files || []).filter(row => row.id !== Number(fileId));
  if (order.po_files.length === before) throw httpError(404, 'PO link not found');
  return order.po_files;
}

function convertQuoteToOrder(data, quote, body, orderNumber) {
  const payload = body || {};
  const existing = (data.orders || []).filter(row => row.quote_id === quote.id).sort((a, b) => a.id - b.id);
  if (existing.length && !payload.another) {
    const err = httpError(409, 'This quote already has order ' + existing[0].order_number);
    err.order_id = existing[0].id;
    err.order_number = existing[0].order_number;
    throw err;
  }
  const order = saveOrder(data, null, {
    customer_id: quote.customer_id,
    quote_id: quote.id,
    due_date: payload.due_date || '',
    customer_po: payload.customer_po || '',
    delivery_terms: payload.delivery_terms != null ? String(payload.delivery_terms) : (quote.delivery_terms || ''),
    notes: payload.notes != null ? payload.notes : (quote.notes || ''),
    lines: payload.lines,
    po_files: payload.po_files,
  }, orderNumber);
  quote.status = 'accepted';
  quote.updated_at = new Date().toISOString();
  return order;
}

function deleteQuote(data, id) {
  const quote = data.quotes.find(row => row.id === Number(id));
  if (!quote) return false;
  require('./deletes').remove(data, 'quote', id);
  return true;
}

function deletePart(data, id) {
  const part = data.parts.find(row => row.id === Number(id));
  if (!part) return false;
  require('./deletes').remove(data, 'part', id);
  return true;
}

function orderAmountForPart(data, part, quantity) {
  const qty = Number(quantity) > 0 ? Number(quantity) : 1;
  const bom = data.boms.find(row => row.id === part.bom_id) || null;
  const routing = data.routings.find(row => row.id === part.routing_id) || null;
  return costInputs(data, bom, routing, qty, { pricing_mode: 'markup', markup_pct: 0 });
}

module.exports = {
  DEFAULT_RATES,
  ZINC_SHEET_COST,
  Costing,
  ensureShape,
  ensureRates,
  ensureExample,
  nextId,
  nextNumber,
  peekPartNumber,
  documentNumber,
  syncPartDocuments,
  presentPart,
  presentQuote,
  presentOrder,
  convertQuoteToOrder,
  saveOrder,
  lineDueDate,
  effectiveLineDue,
  orderLineLocked,
  addPoFile,
  updatePoFile,
  removePoFile,
  upsertPart,
  saveQuote,
  deleteQuote,
  deletePart,
  orderAmountForPart,
  httpError,
  attachAudit,
  assertFresh,
  bumpVersion,
};
