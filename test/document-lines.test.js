const test = require('node:test');
const assert = require('node:assert/strict');
const lines = require('../lib/document-lines');
const DocumentLists = require('../public/document-lists');

const helpers = {
  aud: value => String(value),
  date: value => value || '',
  status: value => value || '',
  orderLink: () => '',
  quoteLink: row => row && row.quote_id ? `<a href="#quote/${row.quote_id}">${row.quote_number || ''}</a>` : ((row && row.quote_number) || ''),
  poAttached: () => '',
  customerLink: (row, field) => row && row.customer_id ? `<a href="#customer/${row.customer_id}">${row[field] || ''}</a>` : (row && row[field]) || '',
  recordLink: (kind, id, label) => id && label ? `<a href="#${kind}/${id}">${label}</a>` : (label || ''),
  partLink: (row, field) => row && row.part_id && row[field] ? `<a href="#part/${row.part_id}">${row[field]}</a>` : ((row && row[field]) || ''),
  stockLink: (row, field) => row && row.stock_id && row[field] ? `<a href="#stock/${row.stock_id}">${row[field]}</a>` : ((row && row[field]) || ''),
  supplierLink: (row, field) => row && row.supplier_id && row[field] ? `<a href="#supplier/${row.supplier_id}">${row[field]}</a>` : ((row && row[field]) || ''),
};

test('collated columns have no part number and line columns keep number and description apart', () => {
  const orders = DocumentLists.orderSets(helpers);
  assert.equal(orders.collated.some(column => column.key === 'part_number'), false);
  assert.equal(orders.collated.some(column => column.key === 'description'), false);
  assert.equal(orders.lines.some(column => column.key === 'part_number'), true);
  assert.equal(orders.lines.some(column => column.key === 'description'), true);
  assert.equal(orders.lines.some(column => column.key === 'released'), false);
  assert.equal(orders.lines.some(column => column.key === 'unit'), false);
  assert.equal(orders.lines.some(column => column.key === 'works_orders'), true);
  assert.equal(orders.lines.find(column => column.key === 'works_orders').label, 'WO');
  assert.equal(orders.lines.find(column => column.key === 'works_orders').value({
    works_orders: [{ number: 'WO00021', status: 'finished' }, { number: 'WO00022', status: 'in_progress' }],
  }), 'WO00021, WO00022');
  assert.equal(orders.collated.some(column => column.key === 'works_orders'), false);
  assert.deepEqual(orders.lines.slice(0, 8).map(column => column.label), ['SO number', 'Customer', 'Customer PO', 'AP number', 'Description', 'WO', 'Qty', 'Production status']);
  assert.deepEqual(orders.lines.slice(-2).map(column => column.label), ['PO attached', 'QN']);
  assert.deepEqual(orders.collated.slice(0, 8).map(column => column.label), ['SO number', 'Customer', 'Customer PO', 'Due date', 'Production status', 'Total lines', 'Total ex GST', 'Yet to invoice']);
  assert.deepEqual(orders.collated.slice(-2).map(column => column.label), ['PO attached', 'QN']);
  assert.equal(orders.lines.find(column => column.key === 'customer_name').kind, 'customer');
  assert.equal(orders.collated.find(column => column.key === 'customer_name').kind, 'customer');
  assert.equal(orders.collated.find(column => column.key === 'due').value({ due_date: '2026-12-18' }), '2026-12-18');
  assert.equal(orders.collated.find(column => column.key === 'lines').value({ lines: [{}, {}] }), 2);
  assert.equal(orders.lines.find(column => column.key === 'customer_name').value({ customer_name: 'Acme' }), 'Acme');
  assert.equal(orders.collated.find(column => column.key === 'quote').value({ quote_number: 'GRQ190009' }), 'GRQ190009');
  assert.equal(orders.lines.find(column => column.key === 'quote').value({ quote_number: 'GRQ190009' }), 'GRQ190009');
  const quotes = DocumentLists.quoteSets(helpers);
  assert.equal(quotes.collated.some(column => column.key === 'part_number'), false);
  assert.equal(quotes.lines.filter(column => column.key === 'part_number' || column.key === 'description').length, 2);
  const purchase = DocumentLists.purchaseSets(helpers);
  assert.equal(purchase.collated.some(column => column.key === 'part_number'), false);
  assert.equal(purchase.lines.find(column => column.key === 'part_number').label, 'Material code');
});

test('a quote with two lines becomes two rows that open the same quote', () => {
  const rows = lines.quoteLineRows({
    quotes: [{ id: 1, quote_number: 'GRQ190001', customer_id: 2, status: 'draft', valid_until: '2026-12-31', reference: 'PO-1', created_at: '2026-12-01' }],
    quote_items: [
      { id: 10, quote_id: 1, part_id: 5, quantity: 2, unit_price: 10, total: 20 },
      { id: 11, quote_id: 1, part_id: 6, quantity: 1, unit_price: 5, total: 5 },
    ],
    parts: [{ id: 5, number: 'AP1', name: 'Plate' }, { id: 6, number: 'AP2', name: 'Bracket' }],
    customers: [{ id: 2, number: 'CN1', name: 'Acme' }],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, 1);
  assert.equal(rows[1].id, 1);
  assert.deepEqual(rows.map(row => row.line_no), [1, 2]);
  assert.equal(rows[0].part_number, 'AP1');
  assert.equal(rows[0].description, 'Plate');
  assert.equal(rows[1].description, 'Bracket');
  assert.equal(rows[0].customer_po, 'PO-1');
  assert.equal(rows[0].customer_id, 2);
  assert.equal(rows[0].customer_number, 'CN1');
  assert.equal(rows[0].customer_name, 'Acme');
  assert.equal(rows[0].part_id, 5);
});

test('an order line carries progress quantities and a purchase line uses the material code', () => {
  const orders = lines.orderLineRows({
    orders: [{
      id: 3, order_number: 'SO03930', customer_id: 2, quote_id: 11, status: 'confirmed', due_date: '2026-12-18', customer_po: 'PO-9', created_at: '2026-12-01',
      po_files: [{ id: 1, name: 'Signed PO' }],
      lines: [
        { id: 8, part_id: 5, part_number: 'AP1', part_name: 'Plate', quantity: 4, unit_price: 10, line_total: 40 },
        { id: 9, part_id: 5, part_number: 'AP1', part_name: 'Plate', quantity: 1, unit_price: 10, line_total: 10, due_date: '2026-12-22' },
      ],
    }],
    customers: [{ id: 2, number: 'CN1', name: 'Acme' }],
    works_orders: [], delivery_dockets: [], invoices: [], quotes: [{ id: 11, quote_number: 'GRQ190009' }],
  });
  assert.equal(orders.length, 2);
  assert.equal(orders[1].due_date, '2026-12-22');
  assert.equal(orders[0].id, 3);
  assert.equal(orders[0].part_number, 'AP1');
  assert.equal(orders[0].description, 'Plate');
  assert.equal(orders[0].released, 0);
  assert.deepEqual(orders[0].works_orders, []);
  assert.equal(orders[0].invoiced, 0);
  assert.equal(orders[0].yet_to_invoice, 40);
  assert.equal(orders[0].production_status, 'Not started');
  assert.equal(orders[0].invoice_status, 'Not invoiced');
  assert.equal(orders[0].due_date, '2026-12-18');
  assert.equal(orders[0].customer_id, 2);
  assert.equal(orders[0].customer_number, 'CN1');
  assert.equal(orders[0].customer_name, 'Acme');
  assert.equal(orders[0].quote_id, 11);
  assert.equal(orders[0].quote_number, 'GRQ190009');
  assert.equal(orders[0].po_files.length, 1);
  assert.equal(orders[0].customer_po, 'PO-9');
  const purchase = lines.purchaseLineRows({
    purchase_orders: [{
      id: 4, po_number: 'PO-1', supplier_id: 7, status: 'draft', expected_date: '2026-12-19', created_at: '2026-12-02',
      lines: [{ id: 1, stock_id: 9, sku: 'SH1', name: 'Sheet', quantity: 2, unit_price: 3, line_total: 6 }],
    }],
    suppliers: [{ id: 7, number: 'V00001', name: 'Steel Co' }],
    stock: [{ id: 9, sku: 'SH1', name: 'Sheet', unit: 'sht' }],
  });
  assert.equal(purchase[0].part_number, 'SH1');
  assert.equal(purchase[0].description, 'Sheet');
  assert.equal(purchase[0].unit, 'sht');
  assert.equal(purchase[0].supplier_number, 'V00001');
  assert.equal(orders[0].part_id, 5);
  assert.equal(purchase[0].stock_id, 9);
  assert.equal(purchase[0].supplier_id, 7);
});

test('identifying list columns are links and value columns stay plain text', () => {
  const quotes = DocumentLists.quoteSets(helpers);
  const orders = DocumentLists.orderSets(helpers);
  const purchase = DocumentLists.purchaseSets(helpers);
  const quote = { id: 1, quote_number: 'GRQ1', number: 'GRQ1', part_id: 5, part_number: 'AP1', description: 'Plate', customer_id: 2, customer_number: 'CN1', customer_name: 'Acme', quantity: 2, unit_price: 10, line_total: 20, status: 'draft' };
  const order = { id: 3, order_number: 'SO1', number: 'SO1', part_id: 5, part_number: 'AP1', description: 'Plate', customer_id: 2, customer_number: 'CN1', customer_name: 'Acme', customer_po: 'PO-9', quantity: 4, unit_price: 10, line_total: 40, status: 'confirmed', quote_id: 11, quote_number: 'GRQ190009', po_files: [{ id: 1 }] };
  const po = { id: 4, po_number: 'PO1', number: 'PO1', stock_id: 9, part_number: 'SH1', description: 'Sheet', supplier_id: 7, supplier_number: 'V1', supplier: 'Steel', supplier_name: 'Steel', quantity: 2, unit_price: 3, line_total: 6, status: 'draft' };

  assert.match(quotes.collated.find(column => column.key === 'number').html(quote), /href="#quote\/1"/);
  assert.match(quotes.lines.find(column => column.key === 'part_number').html(quote), /href="#part\/5"/);
  assert.match(quotes.lines.find(column => column.key === 'description').html(quote), /href="#part\/5"/);
  assert.equal(quotes.lines.find(column => column.key === 'quantity').html, undefined);
  assert.equal(quotes.lines.find(column => column.key === 'unit_price').html, undefined);
  assert.equal(quotes.lines.find(column => column.key === 'line_total').html, undefined);
  assert.equal(quotes.collated.find(column => column.key === 'status').html, undefined);
  assert.equal(quotes.collated.find(column => column.key === 'total').html, undefined);

  assert.match(orders.collated.find(column => column.key === 'number').html(order), /href="#order\/3"/);
  assert.match(orders.lines.find(column => column.key === 'number').html(order), /href="#order\/3"/);
  assert.match(orders.lines.find(column => column.key === 'part_number').html(order), /href="#part\/5"/);
  assert.match(orders.lines.find(column => column.key === 'customer_number').html(order), /href="#customer\/2"/);
  assert.match(orders.collated.find(column => column.key === 'customer_name').html(order), /href="#customer\/2"/);
  assert.match(orders.lines.find(column => column.key === 'customer_name').html(order), /href="#customer\/2"/);
  assert.match(orders.collated.find(column => column.key === 'quote').html(order), /GRQ190009/);
  assert.match(orders.lines.find(column => column.key === 'quote').html(order), /GRQ190009/);
  assert.equal(orders.lines.find(column => column.key === 'quantity').html, undefined);
  assert.equal(orders.lines.find(column => column.key === 'unit_price').html, undefined);
  assert.equal(orders.lines.find(column => column.key === 'line_total').html, undefined);
  assert.equal(orders.lines.find(column => column.key === 'due').html, undefined);
  assert.equal(orders.lines.find(column => column.key === 'production_status').html, undefined);
  assert.equal(orders.lines.find(column => column.key === 'invoice_status').html, undefined);
  assert.equal(orders.collated.some(column => column.key === 'status'), false);
  assert.equal(orders.lines.some(column => column.key === 'status'), false);
  assert.equal(orders.collated.some(column => column.key === 'yet_to_invoice'), true);
  assert.equal(orders.lines.some(column => column.key === 'yet_to_invoice'), true);

  assert.match(purchase.collated.find(column => column.key === 'number').html(po), /href="#po\/4"/);
  assert.match(purchase.collated.find(column => column.key === 'supplier_number').html(po), /href="#supplier\/7"/);
  assert.match(purchase.lines.find(column => column.key === 'part_number').html(po), /href="#stock\/9"/);
  assert.match(purchase.lines.find(column => column.key === 'supplier_name').html(po), /href="#supplier\/7"/);
  assert.equal(purchase.lines.find(column => column.key === 'quantity').html, undefined);
  assert.equal(purchase.lines.find(column => column.key === 'unit_price').html, undefined);
  assert.equal(purchase.lines.find(column => column.key === 'line_total').html, undefined);
  assert.equal(purchase.collated.find(column => column.key === 'status').html, undefined);
});

test('the quotes list has no Delete column and an opened quote still has Delete', () => {
  const quotes = DocumentLists.quoteSets(helpers);
  const orders = DocumentLists.orderSets(helpers);
  const purchase = DocumentLists.purchaseSets(helpers);
  assert.equal(quotes.collated.some(column => column.key === 'actions'), false);
  assert.equal(quotes.lines.some(column => column.key === 'actions'), false);
  assert.equal(quotes.collated.some(column => /delete/i.test(column.label || '')), false);
  assert.equal(orders.collated.some(column => column.key === 'actions'), false);
  assert.equal(purchase.collated.some(column => column.key === 'actions'), false);
  const app = require('fs').readFileSync(require('path').join(__dirname, '../public/app.js'), 'utf8');
  const html = require('fs').readFileSync(require('path').join(__dirname, '../public/index.html'), 'utf8');
  assert.match(app, /deleteButtonHtml\('delete-quote', quote\.id\)/);
  assert.equal(app.includes('deleteQuote:'), false);
  assert.match(app, /if \(action === 'delete-quote'\)/);
  const quotesTable = html.slice(html.indexOf('id="quotes-table"'), html.indexOf('id="orders"'));
  assert.equal(quotesTable.includes('<th></th>'), false);
});
