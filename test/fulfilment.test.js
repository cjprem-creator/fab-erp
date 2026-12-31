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

test('works orders copy the BOM and routing and reject quantity above the remainder', () => {
  const data = sample();
  const order = data.orders[0];
  assert.equal(fulfilment.rollupOrder(data, order), 'confirmed');
  assert.throws(
    () => fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 11 }] }),
    err => err.status === 400 && /remaining quantity/.test(err.message)
  );
  order.lines[0].due_date = '2026-12-20';
  const [wo] = fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 4 }] });
  assert.equal(wo.due_date, '2026-12-20');
  order.lines[0].due_date = null;
  wo.number = 'WO00001';
  assert.equal(wo.materials[0].quantity, 9);
  assert.equal(wo.materials[0].unit, 'kg');
  assert.equal(wo.operations[0].setup_min, 15);
  assert.equal(wo.operations[0].cycle_min, 3);
  assert.equal(order.status, 'in_production');
  assert.throws(
    () => fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 7 }] }),
    err => err.status === 400 && /6 left to release/.test(err.message)
  );
  const [rest] = fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 6 }] });
  rest.number = 'WO00002';
  fulfilment.finishWorksOrder(data, wo, { quantity: 4, finished_at: '2026-12-01' });
  assert.equal(order.status, 'in_production');
  fulfilment.finishWorksOrder(data, rest, { quantity: 6, finished_at: '2026-12-01' });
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
    err => err.status === 400 && /Finished quantity not yet delivered is 10/.test(err.message)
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

test('a docket cannot exceed finished quantity, and mark finished covers the shortfall in works order order', () => {
  const data = sample();
  const order = data.orders[0];
  assert.throws(
    () => fulfilment.planDocket(data, order, { lines: [{ order_item_id: 9, quantity: 1 }] }),
    err => err.status === 400 && /has not been released/.test(err.message)
  );
  const [first] = fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 4 }] });
  first.number = 'WO00001';
  const [second] = fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 6 }] });
  second.number = 'WO00002';
  assert.throws(
    () => fulfilment.planDocket(data, order, { lines: [{ order_item_id: 9, quantity: 3 }] }),
    err => err.status === 400 && err.needs_finish === true && /WO00001 has 0 finished of 4/.test(err.message)
  );
  fulfilment.coverFinishedForDocket(data, order, { lines: [{ order_item_id: 9, quantity: 5 }] });
  assert.equal(first.finished_qty, 4);
  assert.equal(first.status, 'finished');
  assert.equal(second.finished_qty, 1);
  assert.equal(second.status, 'in_progress');
  const docket = fulfilment.planDocket(data, order, { lines: [{ order_item_id: 9, quantity: 5 }] });
  assert.equal(docket.lines[0].quantity, 5);
  assert.throws(
    () => fulfilment.editDocket(data, docket, { lines: [{ id: docket.lines[0].id, order_item_id: 9, quantity: 6 }] }),
    err => err.status === 400 && err.needs_finish === true
  );
  fulfilment.coverFinishedForDocket(data, order, { docket_id: docket.id, lines: [{ order_item_id: 9, quantity: 6 }] });
  fulfilment.editDocket(data, docket, { lines: [{ id: docket.lines[0].id, order_item_id: 9, quantity: 6 }] });
  assert.equal(docket.lines[0].quantity, 6);
  const presented = fulfilment.decorateOrder(data, order);
  assert.equal(presented.lines[0].works_orders.length, 2);
  assert.equal(presented.lines[0].ready, 0);
});

test('decorateOrder lists delivery dockets with invoice status and no prices', () => {
  const data = sample();
  const order = data.orders[0];
  const [wo] = fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 10 }] });
  fulfilment.finishWorksOrder(data, wo, { quantity: 4, finished_at: '2026-12-01' });
  const docket = fulfilment.planDocket(data, order, { lines: [{ order_item_id: 9, quantity: 4 }], docket_date: '2026-12-02' });
  docket.number = 'DEL03500';
  const open = fulfilment.decorateOrder(data, order);
  assert.equal(open.delivery_dockets[0].number, 'DEL03500');
  assert.equal(open.delivery_dockets[0].docket_date, '2026-12-02');
  assert.equal(open.delivery_dockets[0].invoice_status, 'Not invoiced');
  assert.equal(open.delivery_dockets[0].invoiced, false);
  assert.equal(open.delivery_dockets[0].total, undefined);
  const invoice = fulfilment.planInvoice(data, order, { docket_id: docket.id, invoice_date: '2026-12-03' });
  invoice.invoice_number = 'INV03600';
  const billed = fulfilment.decorateOrder(data, order);
  assert.equal(billed.delivery_dockets[0].invoiced, true);
  assert.equal(billed.delivery_dockets[0].invoice_number, 'INV03600');
  assert.equal(billed.delivery_dockets[0].invoice_id, invoice.id);
  assert.equal(billed.delivery_dockets[0].invoice_status, 'Invoiced');
});

test('admin can change paid invoice line qty and price without rewriting the order line', () => {
  const data = sample();
  const order = data.orders[0];
  const invoice = fulfilment.planInvoice(data, order, { lines: [{ order_item_id: 9, quantity: 4 }], invoice_date: '2026-12-01' });
  invoice.status = 'paid';
  invoice.paid_at = '2026-12-02';
  fulfilment.editInvoice(data, invoice, {
    lines: [{ id: invoice.lines[0].id, quantity: 5, unit_price: 80 }],
  }, { adminOverride: true });
  assert.equal(invoice.lines[0].quantity, 5);
  assert.equal(invoice.lines[0].unit_price, 80);
  assert.equal(invoice.subtotal, 400);
  assert.equal(invoice.gst, 40);
  assert.equal(invoice.total, 440);
  assert.equal(order.lines[0].quantity, 10);
  assert.equal(order.lines[0].unit_price, 100);
  const presented = fulfilment.decorateOrder(data, order);
  assert.equal(presented.yet_to_invoice, 600);
  assert.equal(presented.invoice_status, 'Part invoiced');
});

test('admin can reopen a finished works order and finished qty stays inside quantity and delivered bounds', () => {
  const data = sample();
  const order = data.orders[0];
  const [wo] = fulfilment.planWorksOrders(data, order, { lines: [{ order_item_id: 9, quantity: 10 }] });
  wo.number = 'WO00001';
  fulfilment.finishWorksOrder(data, wo, { quantity: 10, finished_at: '2026-12-01' });
  assert.equal(wo.status, 'finished');
  assert.equal(wo.finished_at, '2026-12-01');
  const finishedVersion = Number(wo.row_version) || 1;
  fulfilment.reopenWorksOrder(data, wo, {});
  assert.equal(wo.status, 'in_progress');
  assert.equal(wo.finished_at, '');
  assert.equal(wo.finished_qty, 10);
  assert.equal(wo.row_version, finishedVersion + 1);
  assert.equal(order.status, 'in_production');
  fulfilment.setWorksFinishedQty(data, wo, { finished_qty: 6 });
  assert.equal(wo.finished_qty, 6);
  assert.equal(wo.status, 'in_progress');
  assert.equal(wo.finished_at, '');
  fulfilment.setWorksFinishedQty(data, wo, { finished_qty: 10 });
  assert.equal(wo.status, 'finished');
  fulfilment.planDocket(data, order, { lines: [{ order_item_id: 9, quantity: 4 }] });
  assert.throws(
    () => fulfilment.setWorksFinishedQty(data, wo, { finished_qty: 3 }),
    err => err.status === 400 && /already delivered/.test(err.message)
  );
  assert.throws(
    () => fulfilment.setWorksFinishedQty(data, wo, { finished_qty: 11 }),
    err => err.status === 400 && /works order quantity/.test(err.message)
  );
  fulfilment.setWorksFinishedQty(data, wo, { finished_qty: 4 });
  assert.equal(wo.finished_qty, 4);
  assert.equal(wo.status, 'in_progress');
  assert.equal(wo.finished_at, '');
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
