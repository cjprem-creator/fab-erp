const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DATABASE_URL = process.env.DELETE_DATABASE_URL || 'postgres://fab:fab@127.0.0.1:5432/fab_delete';
process.env.JWT_SECRET = 'delete-test-secret';
process.env.NODE_ENV = 'test';
process.env.RESET_DB = '1';

const { app, ready } = require('../server');

let base;
let server;
let adminToken;

async function call(method, urlPath, body, token) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

async function login(username, password) {
  const result = await call('POST', '/api/login', { username, password });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  return result.data.token;
}

test.before(async () => {
  await ready;
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  adminToken = await login('admin', 'admin123');
});

test.after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  const { store } = require('../server');
  await store.getPool().end();
});

test('deletes stay blocked while linked, then succeed without reusing numbers', async () => {
  const customer = await call('POST', '/api/customers', { number: 'CN00921', name: 'Acme Delete', email: 'acme-delete@example.com' }, adminToken);
  assert.equal(customer.status, 200, JSON.stringify(customer.data));
  const part = await call('POST', '/api/parts', { name: 'Delete plate', customer_id: customer.data.id }, adminToken);
  assert.equal(part.status, 200, JSON.stringify(part.data));
  const quote = await call('POST', '/api/quotes', {
    customer_id: customer.data.id,
    lines: [{ part_id: part.data.id, quantity: 1, pricing_mode: 'markup', markup_pct: 0 }],
  }, adminToken);
  assert.equal(quote.status, 200, JSON.stringify(quote.data));

  const blockedCustomer = await call('DELETE', '/api/customers/' + customer.data.id, null, adminToken);
  assert.equal(blockedCustomer.status, 409, JSON.stringify(blockedCustomer.data));
  assert.match(blockedCustomer.data.error, new RegExp(part.data.number));
  assert.match(blockedCustomer.data.error, new RegExp(quote.data.quote_number));
  assert.ok(blockedCustomer.data.linked.some(row => row.number === quote.data.quote_number));

  const blockedPart = await call('DELETE', '/api/parts/' + part.data.id, null, adminToken);
  assert.equal(blockedPart.status, 409, JSON.stringify(blockedPart.data));
  assert.match(blockedPart.data.error, new RegExp(quote.data.quote_number));

  const converted = await call('POST', '/api/quotes/' + quote.data.id + '/convert', {
    lines: [{ quote_item_id: quote.data.items[0].id, part_id: part.data.id, quantity: 1, unit_price: quote.data.items[0].unit_price, include: true }],
  }, adminToken);
  assert.equal(converted.status, 200, JSON.stringify(converted.data));

  const blockedQuote = await call('DELETE', '/api/quotes/' + quote.data.id, null, adminToken);
  assert.equal(blockedQuote.status, 409, JSON.stringify(blockedQuote.data));
  assert.match(blockedQuote.data.error, new RegExp(converted.data.order_number));
  const stillQuote = await call('GET', '/api/quotes/' + quote.data.id, null, adminToken);
  assert.equal(stillQuote.status, 200);
  const stillOrder = await call('GET', '/api/orders/' + converted.data.id, null, adminToken);
  assert.equal(stillOrder.status, 200);
  assert.equal(stillOrder.data.quote_id, quote.data.id);

  const works = await call('POST', '/api/orders/' + converted.data.id + '/works-orders', {
    lines: [{ order_item_id: converted.data.lines[0].id, quantity: 1 }],
  }, adminToken);
  assert.equal(works.status, 200, JSON.stringify(works.data));
  const blockedOrder = await call('DELETE', '/api/orders/' + converted.data.id, null, adminToken);
  assert.equal(blockedOrder.status, 409, JSON.stringify(blockedOrder.data));
  assert.match(blockedOrder.data.error, new RegExp(works.data[0].number));

  const finished = await call('POST', '/api/works-orders/' + works.data[0].id + '/finish', { quantity: 1, finished_at: '2026-12-01' }, adminToken);
  assert.equal(finished.status, 200, JSON.stringify(finished.data));
  const docket = await call('POST', '/api/orders/' + converted.data.id + '/delivery-dockets', {
    lines: [{ order_item_id: converted.data.lines[0].id, quantity: 1 }],
  }, adminToken);
  assert.equal(docket.status, 200, JSON.stringify(docket.data));
  const invoice = await call('POST', '/api/delivery-dockets/' + docket.data.id + '/invoice', {}, adminToken);
  assert.equal(invoice.status, 200, JSON.stringify(invoice.data));

  const blockedDocket = await call('DELETE', '/api/delivery-dockets/' + docket.data.id, null, adminToken);
  assert.equal(blockedDocket.status, 409, JSON.stringify(blockedDocket.data));
  assert.match(blockedDocket.data.error, new RegExp(invoice.data.invoice_number));

  const removedInvoice = await call('DELETE', '/api/invoices/' + invoice.data.id, null, adminToken);
  assert.equal(removedInvoice.status, 200, JSON.stringify(removedInvoice.data));
  const removedDocket = await call('DELETE', '/api/delivery-dockets/' + docket.data.id, null, adminToken);
  assert.equal(removedDocket.status, 200, JSON.stringify(removedDocket.data));
  const removedWorks = await call('DELETE', '/api/works-orders/' + works.data[0].id, null, adminToken);
  assert.equal(removedWorks.status, 200, JSON.stringify(removedWorks.data));
  const removedOrder = await call('DELETE', '/api/orders/' + converted.data.id, null, adminToken);
  assert.equal(removedOrder.status, 200, JSON.stringify(removedOrder.data));
  const removedQuote = await call('DELETE', '/api/quotes/' + quote.data.id, null, adminToken);
  assert.equal(removedQuote.status, 200, JSON.stringify(removedQuote.data));

  const quoteNumber = quote.data.quote_number;
  const orderNumber = converted.data.order_number;
  const nextQuote = await call('POST', '/api/quotes', {
    customer_id: customer.data.id,
    lines: [{ part_id: part.data.id, quantity: 1, pricing_mode: 'markup', markup_pct: 0 }],
  }, adminToken);
  assert.equal(nextQuote.status, 200, JSON.stringify(nextQuote.data));
  assert.notEqual(nextQuote.data.quote_number, quoteNumber);
  assert.ok(Number(String(nextQuote.data.quote_number).replace(/\D/g, '')) > Number(String(quoteNumber).replace(/\D/g, '')));

  const nextOrder = await call('POST', '/api/orders', {
    customer_id: customer.data.id,
    lines: [{ part_id: part.data.id, quantity: 1, unit_price: 10 }],
  }, adminToken);
  assert.equal(nextOrder.status, 200, JSON.stringify(nextOrder.data));
  assert.notEqual(nextOrder.data.order_number, orderNumber);
  assert.ok(Number(nextOrder.data.order_number.slice(2)) > Number(orderNumber.slice(2)));

  const spare = await call('POST', '/api/quotes', {
    customer_id: customer.data.id,
    lines: [{ part_id: part.data.id, quantity: 1, pricing_mode: 'markup', markup_pct: 0 }],
  }, adminToken);
  assert.equal(spare.status, 200, JSON.stringify(spare.data));
  const keptCustomer = await call('GET', '/api/customers', null, adminToken);
  assert.ok(keptCustomer.data.some(row => row.id === customer.data.id));
  const removedSpare = await call('DELETE', '/api/quotes/' + spare.data.id, null, adminToken);
  assert.equal(removedSpare.status, 200);
  const removedNext = await call('DELETE', '/api/quotes/' + nextQuote.data.id, null, adminToken);
  assert.equal(removedNext.status, 200, JSON.stringify(removedNext.data));
  const removedNextOrder = await call('DELETE', '/api/orders/' + nextOrder.data.id, null, adminToken);
  assert.equal(removedNextOrder.status, 200, JSON.stringify(removedNextOrder.data));
  const removedPart = await call('DELETE', '/api/parts/' + part.data.id, null, adminToken);
  assert.equal(removedPart.status, 200, JSON.stringify(removedPart.data));
  const gonePart = await call('GET', '/api/parts/' + part.data.id, null, adminToken);
  assert.equal(gonePart.status, 404);
  const removedCustomer = await call('DELETE', '/api/customers/' + customer.data.id, null, adminToken);
  assert.equal(removedCustomer.status, 200, JSON.stringify(removedCustomer.data));
});

test('purchase records and workshop deletes follow the same rules', async () => {
  const supplier = await call('POST', '/api/suppliers', { name: 'Delete Steel' }, adminToken);
  assert.equal(supplier.status, 200, JSON.stringify(supplier.data));
  const stock = await call('POST', '/api/stock', {
    name: 'Delete sheet', sku: 'DEL-SHT', unit: 'pcs', on_hand: 1, procured: true,
    suppliers: [{ supplier_id: supplier.data.id, price: 4 }],
  }, adminToken);
  assert.equal(stock.status, 200, JSON.stringify(stock.data));
  const blockedSupplier = await call('DELETE', '/api/suppliers/' + supplier.data.id, null, adminToken);
  assert.equal(blockedSupplier.status, 409, JSON.stringify(blockedSupplier.data));
  assert.match(blockedSupplier.data.error, /DEL-SHT/);

  const po = await call('POST', '/api/purchase-orders', {
    supplier_id: supplier.data.id,
    lines: [{ stock_id: stock.data.id, quantity: 2, unit_price: 4 }],
  }, adminToken);
  assert.equal(po.status, 200, JSON.stringify(po.data));
  const blockedStock = await call('DELETE', '/api/stock/' + stock.data.id, null, adminToken);
  assert.equal(blockedStock.status, 409, JSON.stringify(blockedStock.data));
  assert.match(blockedStock.data.error, new RegExp(po.data.po_number));

  const receipt = await call('POST', '/api/purchase-orders/' + po.data.id + '/receipts', {
    lines: [{ purchase_order_line_id: po.data.lines[0].id, quantity: 2 }],
  }, adminToken);
  assert.equal(receipt.status, 200, JSON.stringify(receipt.data));
  const bill = await call('POST', '/api/purchase-orders/' + po.data.id + '/bills', {
    supplier_invoice_number: 'SUP-9',
    lines: [{ purchase_order_line_id: po.data.lines[0].id, quantity: 2, unit_price: 4 }],
  }, adminToken);
  assert.equal(bill.status, 200, JSON.stringify(bill.data));
  const blockedPo = await call('DELETE', '/api/purchase-orders/' + po.data.id, null, adminToken);
  assert.equal(blockedPo.status, 409, JSON.stringify(blockedPo.data));
  assert.match(blockedPo.data.error, new RegExp(receipt.data.number));
  assert.match(blockedPo.data.error, new RegExp(bill.data.number));

  const { store } = require('../server');
  await store.query('UPDATE supplier_bills SET xero_bill_id = $1, xero_status = $2 WHERE id = $3', ['xero-bill', 'DRAFT', bill.data.id]);
  const blockedBill = await call('DELETE', '/api/supplier-bills/' + bill.data.id, null, adminToken);
  assert.equal(blockedBill.status, 409, JSON.stringify(blockedBill.data));
  assert.match(blockedBill.data.error, /Xero/);
  await store.query('UPDATE supplier_bills SET xero_bill_id = $1 WHERE id = $2', ['', bill.data.id]);

  assert.equal((await call('DELETE', '/api/supplier-bills/' + bill.data.id, null, adminToken)).status, 200);
  assert.equal((await call('DELETE', '/api/goods-receipts/' + receipt.data.id, null, adminToken)).status, 200);
  const poAfter = await call('GET', '/api/purchase-orders/' + po.data.id, null, adminToken);
  assert.equal(poAfter.status, 200);
  assert.equal(poAfter.data.lines[0].received, 0);
  assert.equal((await call('DELETE', '/api/purchase-orders/' + po.data.id, null, adminToken)).status, 200);
  assert.equal((await call('DELETE', '/api/stock/' + stock.data.id, null, adminToken)).status, 200);
  assert.equal((await call('DELETE', '/api/suppliers/' + supplier.data.id, null, adminToken)).status, 200);

  const office = await call('POST', '/api/users', {
    username: 'office.delete', full_name: 'Office Delete', role: 'office', password: 'office-delete-1',
  }, adminToken);
  assert.equal(office.status, 200, JSON.stringify(office.data));
  const workshop = await call('POST', '/api/users', {
    username: 'floor.delete', full_name: 'Floor Delete', role: 'workshop', password: 'floor-delete-1',
  }, adminToken);
  assert.equal(workshop.status, 200, JSON.stringify(workshop.data));
  const officeToken = await login('office.delete', 'office-delete-1');
  const workshopToken = await login('floor.delete', 'floor-delete-1');
  const customer = await call('POST', '/api/customers', { number: 'CN00922', name: 'Office Customer' }, officeToken);
  assert.equal(customer.status, 200, JSON.stringify(customer.data));
  const officePart = await call('POST', '/api/parts', { name: 'Office plate' }, officeToken);
  assert.equal(officePart.status, 200, JSON.stringify(officePart.data));
  const quote = await call('POST', '/api/quotes', {
    customer_id: customer.data.id,
    lines: [{ part_id: officePart.data.id, quantity: 1, pricing_mode: 'markup', markup_pct: 0 }],
  }, officeToken);
  assert.equal(quote.status, 200, JSON.stringify(quote.data));
  const denied = await call('DELETE', '/api/quotes/' + quote.data.id, null, workshopToken);
  assert.equal(denied.status, 403);
  const still = await call('GET', '/api/quotes/' + quote.data.id, null, adminToken);
  assert.equal(still.status, 200);
  const removed = await call('DELETE', '/api/quotes/' + quote.data.id, null, officeToken);
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  const deniedCustomer = await call('DELETE', '/api/customers/' + customer.data.id, null, workshopToken);
  assert.equal(deniedCustomer.status, 403);
  assert.equal((await call('DELETE', '/api/parts/' + officePart.data.id, null, officeToken)).status, 200);
  assert.equal((await call('DELETE', '/api/customers/' + customer.data.id, null, officeToken)).status, 200);
});
