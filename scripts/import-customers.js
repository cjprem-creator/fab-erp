#!/usr/bin/env node
// Load the MRPeasy customer export. Dry-run unless --apply is passed.
// Never deletes customers. Re-running matches by customer number and does not insert duplicates.
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const TEXT_FIELDS = [
  'status', 'abn', 'contact_started', 'next_contact', 'account_manager', 'web', 'shipping_address', 'b2b_portal',
  'billing_first_name', 'billing_last_name', 'billing_company', 'billing_line1', 'billing_line2',
  'billing_city', 'billing_state', 'billing_postal_code', 'billing_country', 'billing_phone',
  'shipping_first_name', 'shipping_last_name', 'shipping_company', 'shipping_line1', 'shipping_line2',
  'shipping_city', 'shipping_state', 'shipping_postal_code', 'shipping_country', 'shipping_phone',
  'name', 'contact', 'email', 'phone', 'address',
];
const NUMBER_FIELDS = ['trade_credit_limit', 'available_credit', 'default_discount', 'unallocated_prepayments'];

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index < 0 || !process.argv[index + 1]) return fallback;
  return process.argv[index + 1];
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const header = rows.shift().map(value => value.replace(/^\uFEFF/, ''));
  return rows.filter(item => item.some(value => String(value).trim())).map(item => {
    const out = {};
    header.forEach((key, index) => { out[key] = item[index] == null ? '' : item[index]; });
    return out;
  });
}

function trim(value) {
  return String(value == null ? '' : value).trim();
}

function importNumber(raw) {
  const value = trim(raw);
  return /CS$/i.test(value) ? value.slice(0, -2) : value;
}

function isoDate(value) {
  const text = trim(value);
  const match = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return text;
  return match[3] + '-' + match[2].padStart(2, '0') + '-' + match[1].padStart(2, '0');
}

function numeric(value) {
  const text = trim(value);
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function abnOf(row) {
  if (trim(row.Number) === 'CN00148' || trim(row['Reg. no.']).toLowerCase() === '30days') return '';
  return trim(row['Reg. no.']) || trim(row['Tax/VAT number']);
}

function contactOf(row) {
  return [trim(row['First name']), trim(row['Last name'])].filter(Boolean).join(' ');
}

function mapped(row) {
  const number = importNumber(row.Number);
  return {
    number,
    source_number: trim(row.Number),
    name: trim(row.Name),
    status: trim(row.Status),
    abn: abnOf(row),
    contact_started: isoDate(row['Contact started']),
    next_contact: isoDate(row['Next contact']),
    account_manager: trim(row['Account manager']),
    phone: trim(row.Phone),
    email: trim(row.Email),
    web: trim(row.Web),
    address: trim(row.Address),
    shipping_address: trim(row['Shipping address']),
    trade_credit_limit: numeric(row['Trade credit limit']),
    available_credit: numeric(row['Available credit']),
    tax_rate: 10,
    default_discount: numeric(row['Default discount']),
    unallocated_prepayments: numeric(row['Unallocated prepayments']),
    b2b_portal: trim(row["B2B Customer's portal"]),
    contact: contactOf(row),
    billing_first_name: trim(row['First name']),
    billing_last_name: trim(row['Last name']),
    billing_company: trim(row['Address company name']),
    billing_line1: trim(row['First line of address']),
    billing_line2: trim(row['Second line of address']),
    billing_city: trim(row.City),
    billing_state: trim(row.State),
    billing_postal_code: trim(row['Postal code']),
    billing_country: trim(row.Country),
    billing_phone: trim(row['Address phone']),
    shipping_first_name: trim(row['First name (Shipping)']),
    shipping_last_name: trim(row['Last name (Shipping)']),
    shipping_company: trim(row['Address company name (Shipping)']),
    shipping_line1: trim(row['First line of address (Shipping)']),
    shipping_line2: trim(row['Second line of address (Shipping)']),
    shipping_city: trim(row['City (Shipping)']),
    shipping_state: trim(row['State (Shipping)']),
    shipping_postal_code: trim(row['Postal Code (Shipping)']),
    shipping_country: trim(row['Country (Shipping)']),
    shipping_phone: trim(row['Address phone (Shipping)']),
  };
}

function blank(value) {
  return value == null || String(value).trim() === '';
}

function nameKey(value) {
  return trim(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function merge(existing, incoming) {
  const next = Object.assign({}, existing);
  next.number = incoming.number;
  TEXT_FIELDS.forEach(key => {
    if (blank(next[key]) && !blank(incoming[key])) next[key] = incoming[key];
  });
  NUMBER_FIELDS.forEach(key => {
    if (blank(next[key]) && incoming[key] != null) next[key] = incoming[key];
  });
  next.tax_rate = 10;
  return next;
}

function plan(csvRows, customers) {
  const byNumber = new Map(customers.map(row => [trim(row.number).toLowerCase(), row]));
  const inserts = [];
  const updates = [];
  const skipped = [];
  const nameMatches = [];
  const stripped = [];
  csvRows.forEach(raw => {
    const incoming = mapped(raw);
    if (incoming.source_number !== incoming.number) stripped.push(incoming.source_number + ' -> ' + incoming.number);
    if (incoming.source_number.toUpperCase() === 'CN00480' && /raven tanks/i.test(incoming.name)) {
      skipped.push({ number: incoming.source_number, name: incoming.name, reason: 'Raven Tanks stays CN00488 and this CSV row is not imported' });
      customers.forEach(row => {
        if (nameKey(row.name) === nameKey(incoming.name) || /raven tanks/i.test(row.name || '')) {
          nameMatches.push({ csv_number: incoming.source_number, csv_name: incoming.name, existing_number: row.number, existing_name: row.name, note: 'CSV row skipped; existing customer left unchanged' });
        }
      });
      return;
    }
    let existing = byNumber.get(incoming.number.toLowerCase()) || null;
    if (!existing && incoming.number === 'CN00047') {
      existing = customers.find(row => trim(row.number).toUpperCase() === 'CN00490' && /proa energy/i.test(row.name || '')) || null;
    }
    customers.forEach(row => {
      if (existing && row.id === existing.id) return;
      if (nameKey(row.name) && nameKey(row.name) === nameKey(incoming.name)) {
        nameMatches.push({ csv_number: incoming.number, csv_name: incoming.name, existing_number: row.number, existing_name: row.name });
      }
    });
    if (existing) {
      updates.push({ id: existing.id, from: existing.number, to: incoming.number, name: existing.name, csv_name: incoming.name, row: merge(existing, incoming) });
      byNumber.set(incoming.number.toLowerCase(), existing);
    } else {
      inserts.push(incoming);
      byNumber.set(incoming.number.toLowerCase(), { number: incoming.number, name: incoming.name });
    }
  });
  const untouched = customers.filter(row => {
    const number = trim(row.number).toUpperCase();
    return ['CN00486', 'CN00487', 'CN00488', 'CN00489'].includes(number);
  }).map(row => ({ id: row.id, number: row.number, name: row.name }));
  return { inserts, updates, skipped, nameMatches, stripped, untouched };
}

async function main() {
  const apply = process.argv.includes('--apply');
  const csvPath = arg('--csv', path.join(__dirname, 'customers-cj-list.csv'));
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('Set DATABASE_URL to the Faber-X database. Dry-run is the default. Pass --apply to write.');
    process.exit(1);
  }
  const csvRows = parseCsv(fs.readFileSync(csvPath, 'utf8'));
  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  try {
    const columns = await client.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'customers'`);
    const have = new Set(columns.rows.map(row => row.column_name));
    if (!have.has('abn') || !have.has('billing_city')) {
      throw new Error('Customer detail columns are missing. Deploy the customer migration before running this import.');
    }
    const existing = await client.query('SELECT * FROM customers ORDER BY id');
    const result = plan(csvRows, existing.rows);
    const summary = {
      mode: apply ? 'apply' : 'dry-run',
      csv_rows: csvRows.length,
      insert: result.inserts.length,
      update: result.updates.length,
      skipped: result.skipped.length,
      stripped_cs: result.stripped,
      skipped_rows: result.skipped,
      updates: result.updates.map(row => ({ id: row.id, from: row.from, to: row.to, name: row.name, csv_name: row.csv_name })),
      name_matches: result.nameMatches,
      untouched: result.untouched,
    };
    console.log(JSON.stringify(summary, null, 2));
    if (!apply) {
      console.error('Dry-run only. Re-run with --apply to write these inserts and updates.');
      return;
    }
    await client.query('BEGIN');
    const nextId = await client.query('SELECT COALESCE(MAX(id), 0) + 1 AS id FROM customers');
    let id = Number(nextId.rows[0].id);
    for (const row of result.inserts) {
      await client.query(
        `INSERT INTO customers (
          id, number, name, contact, email, phone, address, status, abn, contact_started, next_contact, account_manager, web,
          shipping_address, trade_credit_limit, available_credit, tax_rate, default_discount, unallocated_prepayments, b2b_portal,
          billing_first_name, billing_last_name, billing_company, billing_line1, billing_line2, billing_city, billing_state, billing_postal_code, billing_country, billing_phone,
          shipping_first_name, shipping_last_name, shipping_company, shipping_line1, shipping_line2, shipping_city, shipping_state, shipping_postal_code, shipping_country, shipping_phone,
          created_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40, now()
        )`,
        [id++, row.number, row.name, row.contact, row.email, row.phone, row.address, row.status, row.abn, row.contact_started, row.next_contact, row.account_manager, row.web,
          row.shipping_address, row.trade_credit_limit, row.available_credit, row.tax_rate, row.default_discount, row.unallocated_prepayments, row.b2b_portal,
          row.billing_first_name, row.billing_last_name, row.billing_company, row.billing_line1, row.billing_line2, row.billing_city, row.billing_state, row.billing_postal_code, row.billing_country, row.billing_phone,
          row.shipping_first_name, row.shipping_last_name, row.shipping_company, row.shipping_line1, row.shipping_line2, row.shipping_city, row.shipping_state, row.shipping_postal_code, row.shipping_country, row.shipping_phone]
      );
    }
    for (const item of result.updates) {
      const row = item.row;
      await client.query(
        `UPDATE customers SET
          number=$2, name=$3, contact=$4, email=$5, phone=$6, address=$7, status=$8, abn=$9, contact_started=$10, next_contact=$11, account_manager=$12, web=$13,
          shipping_address=$14, trade_credit_limit=$15, available_credit=$16, tax_rate=$17, default_discount=$18, unallocated_prepayments=$19, b2b_portal=$20,
          billing_first_name=$21, billing_last_name=$22, billing_company=$23, billing_line1=$24, billing_line2=$25, billing_city=$26, billing_state=$27, billing_postal_code=$28, billing_country=$29, billing_phone=$30,
          shipping_first_name=$31, shipping_last_name=$32, shipping_company=$33, shipping_line1=$34, shipping_line2=$35, shipping_city=$36, shipping_state=$37, shipping_postal_code=$38, shipping_country=$39, shipping_phone=$40,
          row_version = row_version + 1
        WHERE id=$1`,
        [row.id, row.number, row.name, row.contact || '', row.email || '', row.phone || '', row.address || '', row.status || '', row.abn || '', row.contact_started || '', row.next_contact || '', row.account_manager || '', row.web || '',
          row.shipping_address || '', row.trade_credit_limit, row.available_credit, row.tax_rate, row.default_discount, row.unallocated_prepayments, row.b2b_portal || '',
          row.billing_first_name || '', row.billing_last_name || '', row.billing_company || '', row.billing_line1 || '', row.billing_line2 || '', row.billing_city || '', row.billing_state || '', row.billing_postal_code || '', row.billing_country || '', row.billing_phone || '',
          row.shipping_first_name || '', row.shipping_last_name || '', row.shipping_company || '', row.shipping_line1 || '', row.shipping_line2 || '', row.shipping_city || '', row.shipping_state || '', row.shipping_postal_code || '', row.shipping_country || '', row.shipping_phone || '']
      );
    }
    await client.query('COMMIT');
    console.error('Applied ' + result.inserts.length + ' inserts and ' + result.updates.length + ' updates.');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (rollbackErr) { /* no transaction */ }
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  main().catch(err => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = { parseCsv, mapped, plan, importNumber };
