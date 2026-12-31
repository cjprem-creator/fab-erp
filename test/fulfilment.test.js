const test = require('node:test');
const assert = require('node:assert/strict');
const fulfilment = require('../lib/fulfilment');

function sample() {
  return {
    customers: [{ id: 1, number: 'CN00486', name: 'Acme', address: '1 Mill St' }],
    parts: [{ id: 1, number: 'AP1', name: 'Plate', uom: 'pcs', bom_id: 1, routing_id: 1 }],
    boms: [{ id: 1, lines: [{ stock_id: 1, quantity: 2, fixed_quantity: 1, uom: 'kg' }] }],
    routings: [{ id: 1, lines: [{ description: 'Cut', setup_min: 15, cycle_min: 3 }] }],
    stock: [{ id: 1, sku: 'SHT', name: 'Sheet', unit: 'kg' }],
    orders: [{
      id: 5, order_number: 'SO03930', customer_id: 1, status: 'confirmed', due_date: '2026-12-31', customer_po: 'PO1',
      lines: [{ id: 9, part_id: 1, part_number: 'AP1', part_name: 'Plate', quantity: 10, unit_price: 100 }],
    }],
    works_orders: [],
    delivery_dockets: [],
    invoices: [],
  };
}

test('works orders copy the BOM and routing and block extra quantity until confirmed', () => {
  const data = sample();
  const order = data.orders[0];
  assert.equal(fulfilment.rollupOrder(data, order), 'confirmed');
  assert.throws(
    () => fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 11 }] }),
    err => err.status === 400 && err.confirm === true
  );
  order.lines[0].due_date = '2026-12-20';
  const [wo] = fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 10 }] });
  assert.equal(wo.due_date, '2026-12-20');
  order.lines[0].due_date = null;
  wo.number = 'WO00001';
  assert.equal(wo.materials[0].quantity, 21);
  assert.equal(wo.materials[0].unit, 'kg');
  assert.equal(wo.operations[0].setup_min, 15);
  assert.equal(wo.operations[0].cycle_min, 3);
  assert.equal(order.status, 'in_production');
  assert.throws(
    () => fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 1 }] }),
    err => err.confirm === true
  );
  const [extra] = fulfilment.planWorksOrders(data, order, { confirm: true, lines: [{ order_item_id: 9, quantity: 1 }] });
  extra.number = 'WO00002';
  fulfilment.finishWorksOrder(data, wo, { quantity: 10, finished_at: '2026-12-01' });
  assert.equal(order.status, 'in_production');
  fulfilment.setWorksStatus(data, extra, 'cancelled');
  assert.equal(order.status, 'ready');
});

test('delivery and invoicing roll the sales order status forward and refuse a second invoice', () => {
  const data = sample();
  const order = data.orders[0];
  const [wo] = fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 10 }] });
  fulfilment.setOperationDone(data, wo, wo.operations[0].id, true);
  assert.equal(wo.status, 'in_progress');
  fulfilment.finishWorksOrder(data, wo, { quantity: 10, finished_at: '2026-12-01' });
  assert.equal(order.status, 'ready');
  assert.throws(
    () => fulfilment.planDocket(data, order, { lines: [{ order_item_id: 9, quantity: 11 }] }),
    err => err.status === 400 && err.confirm === true
  );
  const first = fulfilment.planDocket(data, order, { lines: [{ order_item_id: 9, quantity: 4 }] });
  first.number = 'DEL03500';
  assert.equal(first.address, '1 Mill St');
  assert.equal(first.customer_po, 'PO1');
  assert.equal(order.status, 'part_delivered');
  const second = fulfilment.planDocket(data, order, { lines: [{ order_item_id: 9, quantity: 6 }] });
  second.number = 'DEL03501';
  assert.equal(order.status, 'delivered');
  const invoice = fulfilment.planInvoice(data, order, { docket_id: first.id, invoice_date: '2026-12-01' });
  invoice.invoice_number = 'INV03600';
  assert.equal(invoice.lines[0].quantity, 4);
  assert.equal(invoice.lines[0].unit_price, 100);
  assert.equal(invoice.subtotal, 400);
  assert.equal(invoice.gst, 40);
  assert.equal(invoice.total, 440);
  assert.equal(invoice.due_date, '2026-12-31');
  assert.equal(order.status, 'delivered');
  assert.throws(
    () => fulfilment.planInvoice(data, order, { docket_id: first.id }),
    err => err.status === 400 && /Nothing left/.test(err.message)
  );
  const rest = fulfilment.planInvoice(data, order, { invoice_date: '2026-12-02' });
  rest.invoice_number = 'INV03601';
  assert.equal(rest.lines[0].quantity, 6);
  assert.equal(rest.gst, 60);
  assert.equal(order.status, 'invoiced');
  assert.throws(
    () => fulfilment.planInvoice(data, order, {}),
    err => err.status === 400
  );
});

test('an order can be invoiced before delivery and cannot be invoiced past the ordered quantity', () => {
  const data = sample();
  const order = data.orders[0];
  assert.equal(fulfilment.rollupOrder(data, order), 'confirmed');
  assert.throws(
    () => fulfilment.planInvoice(data, order, { lines: [{ order_item_id: 9, quantity: 11 }] }),
    err => err.status === 400 && /cannot be more than the ordered quantity/.test(err.message) && /10 left to invoice/.test(err.message)
  );
  const partial = fulfilment.planInvoice(data, order, { lines: [{ order_item_id: 9, quantity: 4 }], invoice_date: '2026-12-01' });
  assert.equal(partial.lines[0].quantity, 4);
  assert.equal(partial.lines[0].docket_id, null);
  assert.deepEqual(partial.docket_ids, []);
  assert.equal(order.status, 'confirmed');
  const invoice = fulfilment.planInvoice(data, order, { lines: [{ order_item_id: 9, quantity: 6 }] });
  assert.equal(invoice.subtotal, 600);
  assert.equal(invoice.gst, 60);
  assert.equal(order.status, 'invoiced');
  assert.throws(
    () => fulfilment.planInvoice(data, order, { lines: [{ order_item_id: 9, quantity: 1 }] }),
    err => err.status === 400 && /0 left to invoice/.test(err.message)
  );
  const [wo] = fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 10 }] });
  fulfilment.finishWorksOrder(data, wo, { quantity: 10, finished_at: '2026-12-02' });
  const docket = fulfilment.planDocket(data, order, { lines: [{ order_item_id: 9, quantity: 10 }] });
  docket.number = 'DEL03500';
  assert.equal(order.status, 'invoiced');
  assert.throws(
    () => fulfilment.planInvoice(data, order, { docket_id: docket.id }),
    err => err.status === 400 && /Nothing left to invoice/.test(err.message)
  );
});

test('yet to invoice and invoice status ignore cancelled invoices and use ex GST amounts', () => {
  const data = sample();
  const order = data.orders[0];
  order.total = 1000;
  order.lines[0].line_total = 1000;
  const half = fulfilment.planInvoice(data, order, { lines: [{ order_item_id: 9, quantity: 5 }], invoice_date: '2026-12-01' });
  half.invoice_number = 'INV03601';
  half.status = 'paid';
  const presented = fulfilment.decorateOrder(data, order);
  assert.equal(presented.yet_to_invoice, 500);
  assert.equal(presented.invoice_status, 'Part invoiced');
  assert.equal(presented.production_status, 'Not started');
  assert.equal(presented.lines[0].yet_to_invoice, 500);
  assert.equal(presented.lines[0].invoice_status, 'Part invoiced');
  assert.equal(presented.invoices[0].invoice_number, 'INV03601');
  assert.equal(presented.invoices[0].invoice_date, '2026-12-01');
  assert.equal(presented.invoices[0].total, 550);
  half.status = 'cancelled';
  const ignored = fulfilment.decorateOrder(data, order);
  assert.equal(ignored.yet_to_invoice, 1000);
  assert.equal(ignored.invoice_status, 'Not invoiced');
  half.status = 'voided';
  assert.equal(fulfilment.decorateOrder(data, order).yet_to_invoice, 1000);
});

test('production status follows works orders, completion and delivery', () => {
  const data = sample();
  const order = data.orders[0];
  assert.equal(fulfilment.decorateOrder(data, order).production_status, 'Not started');
  const [wo] = fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 10 }] });
  assert.equal(fulfilment.decorateOrder(data, order).production_status, 'In production');
  fulfilment.finishWorksOrder(data, wo, { quantity: 10, finished_at: '2026-12-01' });
  assert.equal(fulfilment.decorateOrder(data, order).production_status, 'Completed');
  fulfilment.planDocket(data, order, { lines: [{ order_item_id: 9, quantity: 10 }] });
  const delivered = fulfilment.decorateOrder(data, order);
  assert.equal(delivered.production_status, 'Delivered');
  assert.equal(delivered.lines[0].production_status, 'Delivered');
  order.status = 'cancelled';
  assert.equal(fulfilment.decorateOrder(data, order).production_status, 'Cancelled');
});

test('with a delivery, the sales order invoice defaults to the delivered quantity that is not yet invoiced', () => {
  const data = sample();
  const order = data.orders[0];
  const [wo] = fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 10 }] });
  fulfilment.finishWorksOrder(data, wo, { quantity: 4, finished_at: '2026-12-01' });
  fulfilment.planDocket(data, order, { lines: [{ order_item_id: 9, quantity: 4 }] });
  const invoice = fulfilment.planInvoice(data, order, { invoice_date: '2026-12-03' });
  assert.equal(invoice.lines.length, 1);
  assert.equal(invoice.lines[0].quantity, 4);
  assert.equal(invoice.docket_ids.length, 0);
  assert.equal(order.status, 'part_delivered');
});
