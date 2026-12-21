const test = require('node:test');
const assert = require('node:assert/strict');
const lines = require('../lib/document-lines');
const DocumentLists = require('../public/document-lists');

const helpers = {
  aud: value => String(value),
  date: value => value || '',
  status: value => value || '',
  orderLink: () => '',
  quoteLink: () => '',
  deleteQuote: () => '',
  poAttached: () => '',
};

test('collated columns have no part number and line columns keep number and description apart', () => {
  const orders = DocumentLists.orderSets(helpers);
  assert.equal(orders.collated.some(column => column.key === 'part_number'), false);
  assert.equal(orders.collated.some(column => column.key === 'description'), false);
  assert.equal(orders.lines.some(column => column.key === 'part_number'), true);
  assert.equal(orders.lines.some(column => column.key === 'description'), true);
  assert.equal(orders.lines.some(column => column.key === 'released'), true);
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
});

test('an order line carries progress quantities and a purchase line uses the material code', () => {
  const orders = lines.orderLineRows({
    orders: [{
      id: 3, order_number: 'SO03930', customer_id: 2, status: 'confirmed', due_date: '2026-12-18', customer_po: 'PO-9', created_at: '2026-12-01',
      lines: [{ id: 8, part_id: 5, part_number: 'AP1', part_name: 'Plate', quantity: 4, unit_price: 10, line_total: 40 }],
    }],
    customers: [{ id: 2, number: 'CN1', name: 'Acme' }],
    works_orders: [], delivery_dockets: [], invoices: [], quotes: [],
  });
  assert.equal(orders.length, 1);
  assert.equal(orders[0].id, 3);
  assert.equal(orders[0].part_number, 'AP1');
  assert.equal(orders[0].description, 'Plate');
  assert.equal(orders[0].released, 0);
  assert.equal(orders[0].invoiced, 0);
  assert.equal(orders[0].customer_id, 2);
  assert.equal(orders[0].customer_number, 'CN1');
  assert.equal(orders[0].customer_name, 'Acme');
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
});
