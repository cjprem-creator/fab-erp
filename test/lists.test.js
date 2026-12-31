const test = require('node:test');
const assert = require('node:assert/strict');
const Lists = require('../public/lists.js');

const rows = [
  { id: 1, number: 'SO03930', status: 'confirmed', total: 10, created_at: '2026-01-02' },
  { id: 2, number: 'SO03931', status: 'draft', total: 200, created_at: '2026-03-15' },
  { id: 3, number: 'SO04000', status: 'confirmed', total: 15, created_at: '2026-02-01' },
];

const columns = [
  { key: 'number', value: row => row.number },
  { key: 'status', type: 'status', value: row => row.status },
  { key: 'total', type: 'number', value: row => 'AUD ' + row.total, sortValue: row => row.total },
  { key: 'created', type: 'date', sortValue: row => row.created_at, value: row => row.created_at },
];

test('filters combine and status is an exact match', () => {
  const matched = Lists.apply(rows, columns, { filters: { status: 'confirmed', number: 'so039' } });
  assert.deepEqual(matched.map(row => row.id), [1]);
});

test('date filters are inclusive', () => {
  const matched = Lists.apply(rows, columns, { filters: { 'created:from': '2026-02-01', 'created:to': '2026-03-01' } });
  assert.deepEqual(matched.map(row => row.id), [3]);
});

test('numeric sort is not alphabetical', () => {
  const matched = Lists.apply(rows, columns, { sortKey: 'total', sortDir: 'asc' });
  assert.deepEqual(matched.map(row => row.total), [10, 15, 200]);
});

test('an old combined customer column becomes number or name', () => {
  const columns = [
    { key: 'customer_number' },
    { key: 'customer_name' },
    { key: 'total' },
  ];
  const numberView = Lists.adaptSettings({
    filters: { customer: 'CN00486' },
    sortKey: 'customer',
    sortDir: 'desc',
    hidden: ['customer'],
  }, columns);
  assert.equal(numberView.filters.customer_number, 'CN00486');
  assert.equal(numberView.filters.customer, undefined);
  assert.equal(numberView.sortKey, 'customer_name');
  assert.equal(numberView.sortDir, 'desc');
  assert.deepEqual(numberView.hidden, ['customer_number', 'customer_name']);
  const nameView = Lists.adaptSettings({ filters: { supplier: 'Plate Co' }, sortKey: 'supplier' }, [
    { key: 'supplier_number' },
    { key: 'supplier_name' },
  ]);
  assert.equal(nameView.filters.supplier_name, 'Plate Co');
  assert.equal(nameView.sortKey, 'supplier_name');
});

test('an old combined part column becomes number or description', () => {
  const columns = [{ key: 'part_number' }, { key: 'description' }];
  const numbered = Lists.adaptSettings({ filters: { part: 'AP04656' }, sortKey: 'part', hidden: ['lines'] }, columns);
  assert.equal(numbered.filters.part_number, 'AP04656');
  assert.equal(numbered.sortKey, 'part_number');
  assert.deepEqual(numbered.hidden, ['part_number', 'description']);
  const described = Lists.adaptSettings({ filters: { lines: 'Gate bracket' }, sortKey: 'product' }, columns);
  assert.equal(described.filters.description, 'Gate bracket');
  assert.equal(described.sortKey, 'part_number');
});

test('a saved orders view that still names Status maps onto the new status columns', () => {
  const columns = [
    { key: 'number' },
    { key: 'production_status' },
    { key: 'invoice_status' },
    { key: 'yet_to_invoice' },
  ];
  const confirmed = Lists.adaptSettings({ filters: { status: 'Confirmed' }, sortKey: 'status', hidden: ['status'] }, columns);
  assert.equal(confirmed.filters.production_status, 'Not started');
  assert.equal(confirmed.filters.status, undefined);
  assert.equal(confirmed.sortKey, 'production_status');
  assert.deepEqual(confirmed.hidden, ['production_status']);
  const invoiced = Lists.adaptSettings({ filters: { status: 'Invoiced' }, sortKey: 'status' }, columns);
  assert.equal(invoiced.filters.invoice_status, 'Fully invoiced');
  assert.equal(invoiced.sortKey, 'production_status');
});

test('a saved list mode stays with the view when the columns change', () => {
  const next = Lists.adaptSettings({
    mode: 'lines',
    filters: { part_number: 'AP04655', number: 'SO' },
    sortKey: 'part_number',
  }, [{ key: 'number' }]);
  assert.equal(next.mode, 'lines');
  assert.equal(next.filters.number, 'SO');
  assert.equal(next.filters.part_number, undefined);
  assert.equal(next.sortKey, '');
  assert.equal(Lists.listMode({ mode: 'lines' }), 'lines');
  assert.equal(Lists.listMode({}), 'collated');
});

test('a second click of the same key is described as descending', () => {
  const matched = Lists.apply(rows, columns, { sortKey: 'number', sortDir: 'desc' });
  assert.equal(matched[0].number, 'SO04000');
});

test('not started status pills stay neutral while overdue and cancelled stay red', () => {
  assert.match(Lists.statusPill('Not started'), /pill neutral/);
  assert.match(Lists.statusPill('Overdue'), /pill bad/);
  assert.match(Lists.statusPill('Cancelled'), /pill bad/);
  assert.match(Lists.statusPill('In production'), /pill info/);
  assert.match(Lists.statusPill('Completed'), /pill good/);
  assert.match(Lists.statusPill('Delivered'), /pill good/);
  assert.match(Lists.statusPill('Not invoiced'), /pill neutral/);
  assert.match(Lists.statusPill('Part invoiced'), /pill info/);
  assert.match(Lists.statusPill('Fully invoiced'), /pill good/);
  const floor = require('fs').readFileSync(require('path').join(__dirname, '../public/app.js'), 'utf8');
  assert.match(floor, /statusPillHtml\(row\.status\)/);
  assert.equal(floor.includes("row.overdue ? '<span class=\"pill bad\">Overdue</span>' : statusPillHtml(row.status)"), false);
});

test('a new quote starts with no customer and does not reuse an abandoned draft', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '../public/app.js'), 'utf8');
  assert.match(app, /function freshQuoteDraft/);
  assert.match(app, /customer_id: ''/);
  assert.equal(app.includes('customer_id: state.customers[0]'), false);
  assert.match(app, /Choose a customer before saving this quote/);
  assert.match(app, /newDraftKeep\.quote && state\.quote && !state\.quote\.id/);
  assert.match(app, /markNewDraftDetour\(\)/);
});

test('opened records keep a Back control in the page markup', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '../public/app.js'), 'utf8');
  const html = require('fs').readFileSync(require('path').join(__dirname, '../public/index.html'), 'utf8');
  assert.match(app, /function backButtonHtml/);
  assert.match(app, /docket\.number \|\| 'Delivery docket'/);
  assert.match(app, /backButtonHtml\(\)/);
  assert.match(html, /closeAddInvoice\(\)/);
  assert.match(html, /closeAddStock\(\)/);
  assert.match(html, /closeAddMO\(\)/);
});

test('a saved CRM view that still names columns after Next contact does not hide rows', () => {
  const columns = [
    { key: 'number', value: row => row.number },
    { key: 'name', value: row => row.name },
    { key: 'contact', value: row => row.contact },
    { key: 'company', value: row => row.company },
    { key: 'phone', value: row => row.phone },
    { key: 'status', value: row => row.status },
    { key: 'abn', value: row => row.abn },
    { key: 'contact_started', value: row => row.contact_started },
    { key: 'next_contact', value: row => row.next_contact },
  ];
  const next = Lists.adaptSettings({
    filters: { account_manager: 'Sam', created: '2026', name: 'Harbour' },
    sortKey: 'account_manager',
    hidden: ['account_manager', 'web', 'created', 'phone'],
  }, columns);
  assert.equal(next.filters.account_manager, undefined);
  assert.equal(next.filters.created, undefined);
  assert.equal(next.filters.name, 'Harbour');
  assert.equal(next.sortKey, '');
  assert.deepEqual(next.hidden, ['phone']);
  const rows = Lists.apply([
    { name: 'Harbour Gates', account_manager: 'Sam', created: '2026-01-01' },
    { name: 'Other', account_manager: 'Lee', created: '2025-01-01' },
  ], columns, next);
  assert.deepEqual(rows.map(row => row.name), ['Harbour Gates']);
});

test('the CRM list stops at Next contact and the customer form keeps the later fields', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '../public/app.js'), 'utf8');
  const list = app.slice(app.indexOf('async function loadCustomers'), app.indexOf('const PARTY_FIELDS'));
  assert.match(list, /key: 'next_contact'/);
  assert.equal(list.includes("key: 'account_manager'"), false);
  assert.equal(list.includes("key: 'created'"), false);
  assert.equal(list.includes("key: 'web'"), false);
  assert.match(app, /\['account_manager', 'Account manager', 'text'\]/);
  assert.match(app, /\['shipping_phone', 'Address phone \(Shipping\)', 'text'\]/);
});

test('a saved view that still names the removed Folder column does not break', () => {
  const next = Lists.adaptSettings({
    filters: { folder: 'Drive', name: 'Harbour' },
    sortKey: 'folder',
    hidden: ['folder', 'phone'],
  }, [{ key: 'name' }, { key: 'phone' }]);
  assert.equal(next.filters.folder, undefined);
  assert.equal(next.filters.name, 'Harbour');
  assert.equal(next.sortKey, '');
  assert.deepEqual(next.hidden, ['phone']);
});

test('a saved quotes view that still names the removed Delete column does not break', () => {
  const DocumentLists = require('../public/document-lists');
  const quotes = DocumentLists.quoteSets({
    aud: value => String(value),
    date: value => value || '',
    status: value => value || '',
    orderLink: () => '',
    quoteLink: () => '',
    customerLink: () => '',
    recordLink: () => '',
    partLink: () => '',
    stockLink: () => '',
    supplierLink: () => '',
    poAttached: () => '',
  });
  const next = Lists.adaptSettings({
    filters: { actions: 'Delete', number: 'GRQ190001' },
    sortKey: 'actions',
    hidden: ['actions', 'due'],
  }, quotes.collated);
  assert.equal(next.filters.actions, undefined);
  assert.equal(next.filters.number, 'GRQ190001');
  assert.equal(next.sortKey, '');
  assert.deepEqual(next.hidden, ['due']);
  const rows = Lists.apply([
    { quote_number: 'GRQ190001', number: 'GRQ190001' },
    { quote_number: 'GRQ190002', number: 'GRQ190002' },
  ], quotes.collated, next);
  assert.deepEqual(rows.map(row => row.quote_number), ['GRQ190001']);
});

test('table headings use native sticky and an opaque heading background', () => {
  const css = require('fs').readFileSync(require('path').join(__dirname, '../public/styles.css'), 'utf8');
  const app = require('fs').readFileSync(require('path').join(__dirname, '../public/app.js'), 'utf8');
  assert.match(css, /\.table-scroll \{[^}]*overflow: visible/);
  assert.match(css, /\.table-scroll thead th \{[^}]*position: sticky/);
  assert.match(css, /thead th \{ background: #FFCD00; color: #0E3438; \}/);
  assert.match(css, /thead tr\.filters th \{ background: #FFF1B8; color: #0E3438; \}/);
  assert.match(css, /\.table-scroll\.is-wide \{ overflow: auto;/);
  assert.equal(app.includes('translateY('), false);
  assert.match(app, /function layoutTableScrolls/);
  assert.match(app, /function stickyTopFor/);
  const typeahead = require('fs').readFileSync(require('path').join(__dirname, '../public/typeahead.js'), 'utf8');
  assert.match(typeahead, /document\.body\.appendChild\(menu\)/);
  assert.equal(app.includes("key: 'folder'"), false);
  assert.match(css, /\.drive-path \{[^}]*overflow-wrap: anywhere/);
});

test('list columns keep ids, dates, money and statuses fitted and truncate names', () => {
  assert.equal(Lists.columnKind({ key: 'number' }), 'id');
  assert.equal(Lists.columnKind({ key: 'customer_number' }), 'id');
  assert.equal(Lists.columnKind({ key: 'due', type: 'date' }), 'date');
  assert.equal(Lists.columnKind({ key: 'total', type: 'number' }), 'num');
  assert.equal(Lists.columnKind({ key: 'status', type: 'status' }), 'status');
  assert.equal(Lists.columnKind({ key: 'customer_name' }), 'flex');
  assert.equal(Lists.columnKind({ key: 'description' }), 'flex');
  assert.equal(Lists.columnKind({ key: 'customer_po' }), 'flex');
  assert.equal(Lists.columnKind({ key: 'part_number' }), 'flex');
  assert.equal(Lists.columnKind({ key: 'phone' }), 'phone');
  assert.equal(Lists.columnKind({ key: 'sku' }), 'code');
  const css = require('fs').readFileSync(require('path').join(__dirname, '../public/styles.css'), 'utf8');
  assert.match(css, /table\.list-table \{ width: 100%; max-width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; font-size: 13px; \}/);
  assert.match(css, /table\.list-table tbody td \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/);
  const lists = require('fs').readFileSync(require('path').join(__dirname, '../public/lists.js'), 'utf8');
  assert.match(lists, /title="/);
  assert.equal(lists.includes('FIT_WIDTH'), false);
  assert.match(lists, /const keepContent = kind !== 'flex' \|\| preserve\(th\);/);
  assert.match(lists, /th\.dataset\.sort === 'description'/);
  assert.equal(lists.includes("th.dataset.sort === 'customer_name'"), false);
  assert.match(css, /table#orders-table\.list-table td\.col-customer \{[\s\S]*white-space: nowrap;[\s\S]*overflow: hidden;[\s\S]*text-overflow: ellipsis;/);
  assert.match(css, /max-width: 6\.15rem;/);
});

test('a saved orders view still hides columns after Production status moves', () => {
  const DocumentLists = require('../public/document-lists');
  const helpers = {
    aud: value => String(value),
    date: value => value || '',
    recordLink: () => '',
    customerLink: () => '',
    partLink: () => '',
    quoteLink: () => '',
    poAttached: () => '',
  };
  const orders = DocumentLists.orderSets(helpers);
  const collated = Lists.adaptSettings({
    mode: 'collated',
    hidden: ['created', 'customer_number', 'invoice_status', 'production_status'],
    sortKey: 'production_status',
    filters: { production_status: 'In production' },
  }, orders.collated);
  assert.deepEqual(collated.hidden, ['created', 'customer_number', 'invoice_status', 'production_status']);
  assert.equal(collated.sortKey, 'production_status');
  assert.equal(collated.filters.production_status, 'In production');
  const lines = Lists.adaptSettings({
    mode: 'lines',
    hidden: ['line_no', 'unit_price', 'production_status'],
    sortKey: 'customer_name',
  }, orders.lines);
  assert.deepEqual(lines.hidden, ['line_no', 'unit_price', 'production_status']);
  assert.equal(lines.sortKey, 'customer_name');
  assert.equal(Lists.columnKind(orders.collated.find(column => column.key === 'customer_name')), 'customer');
  assert.equal(Lists.columnKind(orders.lines.find(column => column.key === 'description')), 'flex');
});

test('short columns take their content width and leftover goes to long text', () => {
  const plan = Lists.planColumnWidths([
    { kind: 'id', need: 74 },
    { kind: 'id', need: 78 },
    { kind: 'flex', need: 160 },
    { kind: 'num', need: 46 },
    { kind: 'num', need: 48 },
    { kind: 'id', need: 80 },
    { kind: 'flex', need: 120 },
    { kind: 'id', need: 72 },
    { kind: 'status', need: 96 },
    { kind: 'due', need: 132 },
  ], 1280);
  assert.equal(plan.tight, false);
  assert.equal(plan.widths.reduce((sum, width) => sum + width, 0), 1280);
  assert.equal(plan.widths[3], 46);
  assert.equal(plan.widths[4], 48);
  assert.equal(plan.widths[0], 74);
  assert.ok(plan.widths[2] > 280);
  assert.ok(plan.widths[6] > 240);
  assert.ok(plan.widths[3] < 70);
});

test('sku and phone expand to their full content when spare width remains', () => {
  const plan = Lists.planColumnWidths([
    { kind: 'flex', need: 180 },
    { kind: 'code', need: 214 },
    { kind: 'flex', need: 140 },
    { kind: 'num', need: 168 },
    { kind: 'phone', need: 122 },
  ], 1600);
  assert.equal(plan.tight, false);
  assert.equal(plan.widths[1], 214);
  assert.equal(plan.widths[3], 168);
  assert.equal(plan.widths[4], 122);
  assert.ok(plan.widths[0] > 180);
  assert.equal(plan.widths.reduce((sum, width) => sum + width, 0), 1600);
});

test('long text shrinks first, then sku and phone, before ids and quantities', () => {
  const plan = Lists.planColumnWidths([
    { kind: 'id', need: 74, floor: 52 },
    { kind: 'code', need: 214, floor: 56 },
    { kind: 'flex', need: 260, floor: 56 },
    { kind: 'num', need: 48, floor: 40 },
    { kind: 'phone', need: 122, floor: 64 },
    { kind: 'flex', need: 200, floor: 56 },
  ], 520);
  assert.equal(plan.widths[0], 74);
  assert.equal(plan.widths[3], 48);
  assert.ok(plan.widths[2] <= 80);
  assert.ok(plan.widths[5] <= 80);
  assert.ok(plan.widths[1] < 214);
  assert.ok(plan.widths[4] < 122);
  assert.equal(plan.widths.reduce((sum, width) => sum + width, 0), 520);
});

test('list rows are not marked as whole-row open targets', () => {
  const source = require('fs').readFileSync(require('path').join(__dirname, '../public/lists.js'), 'utf8');
  assert.equal(source.includes('data-open'), false);
  assert.equal(/onOpen\(event\)/.test(source), false);
});

test('list tables show money as a figure and keep AUD on detail pages and print', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '../public/app.js'), 'utf8');
  const lists = require('fs').readFileSync(require('path').join(__dirname, '../public/document-lists.js'), 'utf8');
  const print = require('fs').readFileSync(require('path').join(__dirname, '../public/print.js'), 'utf8');
  assert.match(app, /function listMoney\(value\)/);
  assert.match(app, /return n\.toLocaleString\('en-AU', \{ minimumFractionDigits: 2, maximumFractionDigits: 2 \}\);/);
  assert.match(app, /aud: listMoney/);
  assert.match(app, /value: row => listMoney\(row\.net_cost\)/);
  assert.match(app, /value: row => listMoney\(row\.subtotal \|\| 0\)/);
  assert.match(app, /value: row => listMoney\(row\.total \|\| 0\)/);
  assert.match(app, /value: row => listMoney\(row\.amount_paid \|\| 0\)/);
  assert.match(app, /function aud\(value\) \{\n  const n = Costing\.round2\(value\);\n  return 'AUD ' \+ n\.toLocaleString/);
  assert.match(app, /<span data-testid="quote-total">\$\{aud\(totals\.total\)\}<\/span>/);
  assert.match(lists, /show: row => h\.aud\(row\.total \|\| 0\)/);
  assert.match(print, /return 'AUD ' \+ amount\.toLocaleString/);
  assert.equal(app.includes("value: row => aud(row.total"), false);
  assert.equal(app.includes("value: row => aud(row.net_cost)"), false);
});

test('users without prices still lose money and PO attached columns on the orders list', () => {
  const app = require('fs').readFileSync(require('path').join(__dirname, '../public/app.js'), 'utf8');
  assert.match(app, /function withoutMoneyColumns\(columns\)/);
  assert.match(app, /column\.key !== 'yet_to_invoice'/);
  assert.match(app, /function withoutPoColumns\(columns\)/);
  assert.match(app, /if \(hideMoney\(\)\) next = withoutMoneyColumns\(next\);/);
  assert.match(app, /if \(hideMoney\(\)\) next = withoutPoColumns\(next\);/);
  assert.match(app, /poAttached: row => hideMoney\(\) \? ''/);
});
