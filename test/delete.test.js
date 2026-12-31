const test = require('node:test');
const assert = require('node:assert/strict');
const deletes = require('../lib/deletes');

test('link checks name the documents that block a delete', () => {
  const data = {
    customers: [{ id: 1, number: 'CN00486', name: 'Acme' }],
    suppliers: [{ id: 2, number: 'V00001', name: 'Steel Co' }],
    parts: [{ id: 3, number: 'AP04655', name: 'Plate', customer_id: 1, bom_id: 30, routing_id: 40 }],
    boms: [{ id: 30, part_id: 3, number: 'BOM-AP04655', lines: [{ stock_id: 8 }] }],
    routings: [{ id: 40, part_id: 3 }],
    quotes: [{ id: 4, quote_number: 'Q00010', customer_id: 1 }],
    quote_items: [{ id: 5, quote_id: 4, part_id: 3 }],
    orders: [{ id: 6, order_number: 'SO03930', customer_id: 1, quote_id: 4, lines: [{ id: 7, part_id: 3 }] }],
    works_orders: [{ id: 9, number: 'WO00001', order_id: 6, order_item_id: 7, customer_id: 1, part_id: 3, materials: [{ stock_id: 8 }] }],
    delivery_dockets: [{ id: 10, number: 'DEL03500', order_id: 6, customer_id: 1, lines: [{ order_item_id: 7, part_id: 3 }] }],
    invoices: [{ id: 11, invoice_number: 'INV03600', order_id: 6, customer_id: 1, docket_ids: [10], lines: [{ docket_id: 10, order_item_id: 7, part_id: 3 }] }],
    purchase_orders: [{ id: 12, po_number: 'PO00001', supplier_id: 2, lines: [{ stock_id: 8 }] }],
    goods_receipts: [{ id: 13, number: 'GRN00001', purchase_order_id: 12, lines: [{ stock_id: 8 }] }],
    supplier_bills: [{ id: 14, number: 'BIL00001', purchase_order_id: 12, supplier_id: 2, lines: [{ stock_id: 8 }] }],
    stock: [{ id: 8, sku: 'SHT', name: 'Sheet', suppliers: [{ supplier_id: 2 }] }],
    manufacturing_orders: [{ id: 15, mo_number: 'MO-123456', part_id: 3, product: 'Plate' }],
  };
  const labels = (type, id) => deletes.linksFor(data, type, id).map(row => row.label);
  assert.deepEqual(labels('customer', 1), [
    'Part AP04655 (Plate)',
    'Quote Q00010',
    'Sales order SO03930',
    'Works order WO00001',
    'Delivery docket DEL03500',
    'Invoice INV03600',
  ]);
  assert.deepEqual(labels('supplier', 2), [
    'Purchase order PO00001',
    'Supplier bill BIL00001',
    'Material SHT (Sheet)',
  ]);
  assert.ok(labels('part', 3).includes('Quote Q00010'));
  assert.ok(labels('part', 3).includes('Manufacturing order MO-123456 (Plate)'));
  assert.deepEqual(labels('quote', 4), ['Sales order SO03930 (Acme)']);
  assert.deepEqual(labels('order', 6), ['Works order WO00001', 'Delivery docket DEL03500', 'Invoice INV03600']);
  assert.deepEqual(labels('delivery_docket', 10), ['Invoice INV03600']);
  assert.deepEqual(labels('purchase_order', 12), ['Goods receipt GRN00001', 'Supplier bill BIL00001']);
  assert.ok(labels('stock', 8).includes('Part AP04655 (Plate)'));
  assert.throws(() => deletes.remove(data, 'order', 6), err => err.status === 409 && /WO00001/.test(err.message) && data.orders.length === 1);
  assert.equal(data.works_orders.length, 1);
});

test('an invoiced docket delete asks to delete or credit the invoice first', () => {
  const data = {
    customers: [{ id: 1, number: 'CN00486', name: 'Acme' }],
    orders: [{ id: 6, order_number: 'SO03930', customer_id: 1, status: 'delivered', lines: [{ id: 7, part_id: 3, quantity: 1 }] }],
    works_orders: [{ id: 9, number: 'WO00001', order_id: 6, order_item_id: 7, quantity: 1, finished_qty: 1, status: 'finished' }],
    delivery_dockets: [{ id: 10, number: 'DEL03500', order_id: 6, customer_id: 1, signed_at: '2026-12-02T00:00:00.000Z', lines: [{ order_item_id: 7, part_id: 3, quantity: 1 }] }],
    invoices: [{ id: 11, invoice_number: 'INV03600', order_id: 6, customer_id: 1, docket_ids: [10], lines: [{ docket_id: 10, order_item_id: 7, part_id: 3, quantity: 1 }] }],
  };
  assert.throws(
    () => deletes.remove(data, 'delivery_docket', 10, { allowSigned: true }),
    err => err.status === 409 && /INV03600/.test(err.message) && /Delete or credit the invoice first/.test(err.message) && data.delivery_dockets.length === 1
  );
});

test('an admin signed docket delete returns finished qty and reopens the works order', () => {
  const data = {
    customers: [{ id: 1, number: 'CN00486', name: 'Acme' }],
    orders: [{ id: 6, order_number: 'SO03930', customer_id: 1, status: 'delivered', lines: [{ id: 7, part_id: 3, quantity: 4 }] }],
    works_orders: [
      { id: 9, number: 'WO00001', order_id: 6, order_item_id: 7, quantity: 2, finished_qty: 2, finished_at: '2026-12-01', status: 'finished', row_version: 1 },
      { id: 10, number: 'WO00002', order_id: 6, order_item_id: 7, quantity: 2, finished_qty: 2, finished_at: '2026-12-01', status: 'finished', row_version: 1 },
    ],
    delivery_dockets: [{
      id: 12, number: 'DEL03500', order_id: 6, customer_id: 1, docket_date: '2026-12-02',
      signed_at: '2026-12-02T00:00:00.000Z',
      lines: [{ order_item_id: 7, part_id: 3, quantity: 3 }],
    }],
    invoices: [{
      id: 11, invoice_number: 'INV03600', order_id: 6, customer_id: 1, docket_ids: [],
      lines: [{ docket_id: null, order_item_id: 7, quantity: 4, unit_price: 10, line_total: 40, delivery_date: '2026-12-02' }],
    }],
  };
  assert.throws(() => deletes.remove(data, 'delivery_docket', 12), err => err.status === 409 && /Signed delivery dockets cannot be deleted/.test(err.message));
  deletes.remove(data, 'delivery_docket', 12, { allowSigned: true });
  assert.equal(data.delivery_dockets.length, 0);
  assert.equal(data.works_orders[0].finished_qty, 0);
  assert.equal(data.works_orders[0].status, 'in_progress');
  assert.equal(data.works_orders[0].finished_at, '');
  assert.equal(data.works_orders[1].finished_qty, 1);
  assert.equal(data.works_orders[1].status, 'in_progress');
  assert.equal(data.works_orders[1].finished_at, '');
  assert.equal(data.orders[0].status, 'invoiced');
  assert.equal(data.invoices[0].lines[0].delivery_date, '');
  assert.equal(data.invoices[0].lines[0].quantity, 4);
  assert.equal(data.invoices[0].lines[0].line_total, 40);
});

test('an unlinked quote delete removes its lines and leaves the customer', () => {
  const data = {
    customers: [{ id: 1, number: 'CN00486', name: 'Acme' }],
    quotes: [{ id: 4, quote_number: 'Q00010', customer_id: 1 }],
    quote_items: [{ id: 5, quote_id: 4, part_id: 3 }, { id: 6, quote_id: 9, part_id: 3 }],
    orders: [],
  };
  deletes.remove(data, 'quote', 4);
  assert.equal(data.quotes.length, 0);
  assert.deepEqual(data.quote_items.map(row => row.id), [6]);
  assert.equal(data.customers.length, 1);
});
