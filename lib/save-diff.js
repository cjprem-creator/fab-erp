// Writes only the rows that changed. Deletes are limited to primary keys that
// disappeared. A version mismatch rejects the write instead of overwriting.
const { httpError } = require('./records');

const VERSIONED = new Set([
  'users', 'customers', 'suppliers', 'product_groups', 'stock_items', 'workstation_groups', 'rates',
  'parts', 'boms', 'routings', 'quotes', 'orders', 'invoices', 'works_orders', 'delivery_dockets',
  'purchase_orders', 'goods_receipts', 'supplier_bills', 'manufacturing_orders', 'saved_views', 'delivery_terms', 'company_settings',
  'xero_settings', 'number_sequences',
]);

const DELETE_ORDER = [
  'quote_items', 'quotes', 'order_items', 'order_po_files', 'orders',
  'invoice_dockets', 'invoice_lines', 'invoices',
  'delivery_docket_lines', 'delivery_dockets',
  'works_order_operations', 'works_order_materials', 'works_orders',
  'goods_receipt_files', 'goods_receipt_lines', 'goods_receipts',
  'supplier_bill_files', 'supplier_bill_lines', 'supplier_bills',
  'purchase_order_lines', 'purchase_orders',
  'material_suppliers', 'suppliers',
  'manufacturing_orders',
  'bom_lines', 'routing_lines', 'document_versions', 'part_prices', 'part_files', 'boms', 'routings', 'parts',
  'stock_items', 'product_groups', 'workstation_groups', 'rates', 'saved_views', 'customers', 'users',
  'attendance_audit', 'attendance_day_reviews', 'leave_entries', 'job_timers', 'attendance_entries', 'employees', 'working_hours', 'attendance_settings', 'public_holidays',
  'company_settings', 'xero_settings', 'delivery_terms', 'number_sequences',
  'pickup_devices', 'google_drive_settings',
];

const ALIGN = {
  part_prices: row => row.part_id + ':' + row.sort_order,
  document_versions: row => row.doc_type + ':' + row.doc_id + ':' + row.version_no,
};

const LABELS = {
  quotes: row => 'quote ' + (row.quote_number || row.id),
  orders: row => 'order ' + (row.order_number || row.id),
  invoices: row => 'invoice ' + (row.invoice_number || row.id),
  customers: row => 'customer ' + (row.number || row.name || row.id),
  suppliers: row => 'supplier ' + (row.number || row.name || row.id),
  parts: row => 'part ' + (row.number || row.id),
  boms: row => 'BOM ' + (row.number || row.id),
  routings: row => 'routing ' + (row.number || row.id),
  purchase_orders: row => 'purchase order ' + (row.po_number || row.id),
  delivery_dockets: row => 'delivery docket ' + (row.number || row.id),
  works_orders: row => 'works order ' + (row.number || row.id),
  stock_items: row => 'stock item ' + (row.sku || row.name || row.id),
};

function keyOf(table, row) {
  return table.key.map(column => String(row[column])).join('\0');
}

function stable(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).sort().forEach(key => { out[key] = stable(value[key]); });
    return out;
  }
  return value === undefined ? null : value;
}

function payload(table, row) {
  const body = {};
  table.columns.forEach(column => {
    if (column === 'row_version') return;
    const value = row[column];
    body[column] = value === undefined ? null : value;
  });
  return JSON.stringify(stable(body));
}

function alignIds(before, after) {
  after.forEach(table => {
    const align = ALIGN[table.name];
    if (!align) return;
    const previous = before.find(item => item.name === table.name);
    if (!previous) return;
    const byKey = new Map(previous.rows.map(row => [align(row), row.id]));
    let max = previous.rows.reduce((hi, row) => Math.max(hi, Number(row.id) || 0), 0);
    const used = new Set();
    table.rows.forEach(row => {
      const found = byKey.get(align(row));
      if (found != null && !used.has(found)) {
        row.id = found;
        used.add(found);
        return;
      }
      max += 1;
      row.id = max;
      used.add(max);
    });
  });
}

function indexRows(table) {
  const map = new Map();
  table.rows.forEach(row => map.set(keyOf(table, row), row));
  return map;
}

function conflict(table, row) {
  const label = LABELS[table] ? LABELS[table](row) : 'record';
  return httpError(409, 'This ' + label + ' was changed in another tab. Reload and try again.');
}

async function insertRow(client, table, row) {
  const columns = table.columns.slice();
  if (VERSIONED.has(table.name) && !columns.includes('row_version')) columns.push('row_version');
  const values = columns.map(column => {
    if (column === 'row_version') return Number(row.row_version) || 1;
    return row[column] === undefined ? null : row[column];
  });
  const names = columns.map(column => '"' + column + '"').join(', ');
  const slots = columns.map((_, index) => '$' + (index + 1)).join(', ');
  const updates = columns
    .filter(column => !table.key.includes(column))
    .map(column => '"' + column + '" = EXCLUDED."' + column + '"')
    .join(', ');
  const sql = 'INSERT INTO ' + table.name + ' (' + names + ') VALUES (' + slots + ')'
    + (updates ? ' ON CONFLICT (' + table.key.map(column => '"' + column + '"').join(', ') + ') DO UPDATE SET ' + updates : '');
  await client.query(sql, values);
}

async function updateRow(client, table, beforeRow, afterRow) {
  const columns = table.columns.filter(column => column !== 'row_version' && !table.key.includes(column));
  const values = columns.map(column => afterRow[column] === undefined ? null : afterRow[column]);
  const sets = columns.map((column, index) => '"' + column + '" = $' + (index + 1));
  const expected = Number(beforeRow.row_version) || 1;
  if (VERSIONED.has(table.name)) sets.push('row_version = row_version + 1');
  table.key.forEach(column => values.push(beforeRow[column]));
  let where = table.key.map((column, index) => '"' + column + '" = $' + (columns.length + index + 1)).join(' AND ');
  if (VERSIONED.has(table.name)) {
    values.push(expected);
    where += ' AND row_version = $' + values.length;
  }
  const result = await client.query(
    'UPDATE ' + table.name + ' SET ' + sets.join(', ') + ' WHERE ' + where,
    values
  );
  if (!result.rowCount) throw conflict(table.name, beforeRow);
}

async function deleteRow(client, table, row) {
  const values = [];
  const where = table.key.map(column => {
    values.push(row[column]);
    return '"' + column + '" = $' + values.length;
  }).join(' AND ');
  if (!where) throw new Error('Refusing to delete from ' + table.name + ' without a key');
  await client.query('DELETE FROM ' + table.name + ' WHERE ' + where, values);
}

function byName(tables) {
  const map = new Map();
  tables.forEach(table => map.set(table.name, table));
  return map;
}

async function applyDiff(client, beforeTables, afterTables) {
  alignIds(beforeTables, afterTables);
  const before = byName(beforeTables);
  const after = byName(afterTables);
  const names = DELETE_ORDER.filter(name => before.has(name) || after.has(name));
  after.forEach((_, name) => { if (!names.includes(name)) names.push(name); });

  for (const name of names) {
    const previous = before.get(name) || { name, columns: [], rows: [], key: ['id'] };
    const next = after.get(name) || { name, columns: previous.columns, rows: [], key: previous.key };
    const oldRows = indexRows(previous);
    const newRows = indexRows(next);
    for (const [key, row] of oldRows) {
      if (!newRows.has(key)) await deleteRow(client, previous.key ? previous : next, row);
    }
  }

  const insertOrder = names.slice().reverse();
  for (const name of insertOrder) {
    const previous = before.get(name) || { name, columns: (after.get(name) || {}).columns || [], rows: [], key: (after.get(name) || {}).key || ['id'] };
    const next = after.get(name);
    if (!next) continue;
    const oldRows = indexRows(previous);
    const newRows = indexRows(next);
    for (const [key, row] of newRows) {
      const prior = oldRows.get(key);
      if (!prior) await insertRow(client, next, row);
      else if (payload(next, prior) !== payload(next, row)) await updateRow(client, next, prior, row);
    }
  }
}

module.exports = { applyDiff, alignIds, VERSIONED, payload };
