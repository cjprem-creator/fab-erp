// Delete a business record only when nothing else depends on it.
// Own lines and file-link rows go with the record. Linked documents are left alone.
const { httpError } = require('./records');
const fulfilment = require('./fulfilment');
const receiving = require('./receiving');

function same(a, b) {
  return a != null && b != null && Number(a) === Number(b);
}

function find(list, id) {
  return (list || []).find(row => same(row.id, id)) || null;
}

function link(type, label, row, number, name, hash) {
  return {
    type,
    id: row.id,
    number: number || '',
    name: name || '',
    label: label + (number ? ' ' + number : '') + (name ? ' (' + name + ')' : ''),
    hash: hash || '',
  };
}

function unique(links) {
  const seen = new Set();
  return links.filter(item => {
    const key = item.type + ':' + item.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function customerName(data, id) {
  const row = find(data.customers, id);
  return row ? row.name || '' : '';
}

function supplierName(data, id) {
  const row = find(data.suppliers, id);
  return row ? row.name || '' : '';
}

function partLabel(part) {
  return part ? (part.number || '') : '';
}

function refuse(title, links) {
  const linked = unique(links);
  if (!linked.length) return;
  const err = httpError(409, 'Cannot delete ' + title + ' because it is linked to ' + linked.map(item => item.label).join(', ') + '. Delete those first.');
  err.linked = linked;
  throw err;
}

function refuseDocketInvoices(title, links) {
  const linked = unique(links);
  if (!linked.length) return;
  const names = linked.map(item => item.label).join(', ');
  const hint = linked.length === 1 ? 'Delete or credit the invoice first.' : 'Delete or credit those invoices first.';
  const err = httpError(409, 'Cannot delete ' + title + ' because it is on ' + names + '. ' + hint);
  err.linked = linked;
  throw err;
}

function titleOf(kind, number, name) {
  const head = [kind, number].filter(Boolean).join(' ');
  return name ? head + ' (' + name + ')' : head;
}

function linksFor(data, type, id) {
  const n = Number(id);
  if (type === 'customer') {
    const links = [];
    (data.parts || []).forEach(row => {
      if (same(row.customer_id, n)) links.push(link('part', 'Part', row, row.number, row.name, '#part/' + row.id));
    });
    (data.quotes || []).forEach(row => {
      if (same(row.customer_id, n)) links.push(link('quote', 'Quote', row, row.quote_number, '', '#quote/' + row.id));
    });
    (data.orders || []).forEach(row => {
      if (same(row.customer_id, n)) links.push(link('order', 'Sales order', row, row.order_number, '', '#order/' + row.id));
    });
    (data.works_orders || []).forEach(row => {
      if (same(row.customer_id, n)) links.push(link('works_order', 'Works order', row, row.number, '', '#wo/' + row.id));
    });
    (data.delivery_dockets || []).forEach(row => {
      if (same(row.customer_id, n)) links.push(link('delivery_docket', 'Delivery docket', row, row.number, '', '#docket/' + row.id));
    });
    (data.invoices || []).forEach(row => {
      if (same(row.customer_id, n)) links.push(link('invoice', 'Invoice', row, row.invoice_number, '', '#invoice/' + row.id));
    });
    return links;
  }
  if (type === 'supplier') {
    const links = [];
    (data.purchase_orders || []).forEach(row => {
      if (same(row.supplier_id, n)) links.push(link('purchase_order', 'Purchase order', row, row.po_number, '', '#po/' + row.id));
    });
    (data.supplier_bills || []).forEach(row => {
      if (same(row.supplier_id, n)) links.push(link('supplier_bill', 'Supplier bill', row, row.number, row.supplier_invoice_number, '#bill/' + row.id));
    });
    (data.stock || []).forEach(row => {
      if ((row.suppliers || []).some(item => same(item.supplier_id, n))) {
        links.push(link('stock', 'Material', row, row.sku, row.name, '#stock/' + row.id));
      }
    });
    return links;
  }
  if (type === 'part') {
    const links = [];
    (data.quotes || []).forEach(quote => {
      const used = (data.quote_items || []).some(item => same(item.quote_id, quote.id) && same(item.part_id, n));
      if (used) links.push(link('quote', 'Quote', quote, quote.quote_number, '', '#quote/' + quote.id));
    });
    (data.orders || []).forEach(order => {
      const used = same(order.part_id, n) || (order.lines || []).some(line => same(line.part_id, n));
      if (used) links.push(link('order', 'Sales order', order, order.order_number, '', '#order/' + order.id));
    });
    (data.works_orders || []).forEach(row => {
      if (same(row.part_id, n)) links.push(link('works_order', 'Works order', row, row.number, '', '#wo/' + row.id));
    });
    (data.delivery_dockets || []).forEach(docket => {
      if ((docket.lines || []).some(line => same(line.part_id, n))) {
        links.push(link('delivery_docket', 'Delivery docket', docket, docket.number, '', '#docket/' + docket.id));
      }
    });
    (data.invoices || []).forEach(invoice => {
      if ((invoice.lines || []).some(line => same(line.part_id, n))) {
        links.push(link('invoice', 'Invoice', invoice, invoice.invoice_number, '', '#invoice/' + invoice.id));
      }
    });
    (data.manufacturing_orders || []).forEach(row => {
      if (same(row.part_id, n)) links.push(link('manufacturing_order', 'Manufacturing order', row, row.mo_number, row.product, '#mo/' + row.id));
    });
    return links;
  }
  if (type === 'quote') {
    return (data.orders || [])
      .filter(row => same(row.quote_id, n))
      .map(row => link('order', 'Sales order', row, row.order_number, customerName(data, row.customer_id), '#order/' + row.id));
  }
  if (type === 'order') {
    const links = [];
    (data.works_orders || []).forEach(row => {
      if (same(row.order_id, n)) links.push(link('works_order', 'Works order', row, row.number, '', '#wo/' + row.id));
    });
    (data.delivery_dockets || []).forEach(row => {
      if (same(row.order_id, n)) links.push(link('delivery_docket', 'Delivery docket', row, row.number, '', '#docket/' + row.id));
    });
    (data.invoices || []).forEach(row => {
      if (same(row.order_id, n)) links.push(link('invoice', 'Invoice', row, row.invoice_number, '', '#invoice/' + row.id));
    });
    return links;
  }
  if (type === 'works_order') {
    const wo = find(data.works_orders, n);
    if (!wo) return [];
    const links = [];
    (data.delivery_dockets || []).forEach(docket => {
      if (!same(docket.order_id, wo.order_id)) return;
      const hit = (docket.lines || []).some(line => same(line.order_item_id, wo.order_item_id) || (!wo.order_item_id && same(line.part_id, wo.part_id)));
      if (hit) links.push(link('delivery_docket', 'Delivery docket', docket, docket.number, '', '#docket/' + docket.id));
    });
    (data.invoices || []).forEach(invoice => {
      if (!same(invoice.order_id, wo.order_id)) return;
      const hit = (invoice.lines || []).some(line => same(line.order_item_id, wo.order_item_id) || (!wo.order_item_id && same(line.part_id, wo.part_id)));
      if (hit) links.push(link('invoice', 'Invoice', invoice, invoice.invoice_number, '', '#invoice/' + invoice.id));
    });
    return links;
  }
  if (type === 'delivery_docket') {
    const links = [];
    (data.invoices || []).forEach(invoice => {
      const hit = (invoice.docket_ids || []).some(docketId => same(docketId, n))
        || (invoice.lines || []).some(line => same(line.docket_id, n));
      if (hit) links.push(link('invoice', 'Invoice', invoice, invoice.invoice_number, '', '#invoice/' + invoice.id));
    });
    return links;
  }
  if (type === 'invoice') {
    const invoice = find(data.invoices, n);
    if (invoice && invoice.xero_invoice_id) {
      return [link('xero', 'Xero invoice', { id: invoice.id }, invoice.invoice_number, invoice.xero_status || 'sent', '')];
    }
    return [];
  }
  if (type === 'purchase_order') {
    const links = [];
    (data.goods_receipts || []).forEach(row => {
      if (same(row.purchase_order_id, n)) links.push(link('goods_receipt', 'Goods receipt', row, row.number, '', '#po/' + n));
    });
    (data.supplier_bills || []).forEach(row => {
      if (same(row.purchase_order_id, n)) links.push(link('supplier_bill', 'Supplier bill', row, row.number, row.supplier_invoice_number, '#bill/' + row.id));
    });
    return links;
  }
  if (type === 'supplier_bill') {
    const bill = find(data.supplier_bills, n);
    if (bill && bill.xero_bill_id) {
      return [link('xero', 'Xero bill', { id: bill.id }, bill.number, bill.xero_status || 'sent', '')];
    }
    return [];
  }
  if (type === 'stock') {
    const links = [];
    (data.boms || []).forEach(bom => {
      if (!(bom.lines || []).some(line => same(line.stock_id, n))) return;
      const part = find(data.parts, bom.part_id) || (data.parts || []).find(row => same(row.bom_id, bom.id));
      if (part) links.push(link('part', 'Part', part, part.number, part.name, '#part/' + part.id));
      else links.push(link('bom', 'BOM', bom, bom.number, bom.name, ''));
    });
    (data.purchase_orders || []).forEach(order => {
      if ((order.lines || []).some(line => same(line.stock_id, n))) {
        links.push(link('purchase_order', 'Purchase order', order, order.po_number, '', '#po/' + order.id));
      }
    });
    (data.goods_receipts || []).forEach(receipt => {
      if ((receipt.lines || []).some(line => same(line.stock_id, n))) {
        links.push(link('goods_receipt', 'Goods receipt', receipt, receipt.number, '', receipt.purchase_order_id ? '#po/' + receipt.purchase_order_id : ''));
      }
    });
    (data.supplier_bills || []).forEach(bill => {
      if ((bill.lines || []).some(line => same(line.stock_id, n))) {
        links.push(link('supplier_bill', 'Supplier bill', bill, bill.number, '', '#bill/' + bill.id));
      }
    });
    (data.works_orders || []).forEach(wo => {
      if ((wo.materials || []).some(line => same(line.stock_id, n))) {
        links.push(link('works_order', 'Works order', wo, wo.number, '', '#wo/' + wo.id));
      }
    });
    return links;
  }
  return [];
}

function describe(data, type, id, options) {
  const n = Number(id);
  if (type === 'customer') {
    const row = find(data.customers, n);
    return row ? { row, title: titleOf('customer', row.number, row.name) } : null;
  }
  if (type === 'supplier') {
    const row = find(data.suppliers, n);
    return row ? { row, title: titleOf('supplier', row.number, row.name) } : null;
  }
  if (type === 'part') {
    const row = find(data.parts, n);
    return row ? { row, title: titleOf('part', row.number, row.name) } : null;
  }
  if (type === 'quote') {
    const row = find(data.quotes, n);
    return row ? { row, title: titleOf('quote', row.quote_number, customerName(data, row.customer_id)) } : null;
  }
  if (type === 'order') {
    const row = find(data.orders, n);
    return row ? { row, title: titleOf('sales order', row.order_number, customerName(data, row.customer_id)) } : null;
  }
  if (type === 'works_order') {
    const row = find(data.works_orders, n);
    return row ? { row, title: titleOf('works order', row.number, row.part_number || row.part_name) } : null;
  }
  if (type === 'delivery_docket') {
    const row = find(data.delivery_dockets, n);
    const allowSigned = !!(options && options.allowSigned);
    if (row && row.signed_at && !allowSigned) throw httpError(409, 'Signed delivery dockets cannot be deleted');
    return row ? { row, title: titleOf('delivery docket', row.number, customerName(data, row.customer_id)) } : null;
  }
  if (type === 'invoice') {
    const row = find(data.invoices, n);
    return row ? { row, title: titleOf('invoice', row.invoice_number, customerName(data, row.customer_id)) } : null;
  }
  if (type === 'purchase_order') {
    const row = find(data.purchase_orders, n);
    return row ? { row, title: titleOf('purchase order', row.po_number, supplierName(data, row.supplier_id) || row.supplier) } : null;
  }
  if (type === 'goods_receipt') {
    const row = find(data.goods_receipts, n);
    const po = row ? find(data.purchase_orders, row.purchase_order_id) : null;
    return row ? { row, title: titleOf('goods receipt', row.number, po ? po.po_number : '') } : null;
  }
  if (type === 'supplier_bill') {
    const row = find(data.supplier_bills, n);
    return row ? { row, title: titleOf('supplier bill', row.number, row.supplier_invoice_number || supplierName(data, row.supplier_id)) } : null;
  }
  if (type === 'stock') {
    const row = find(data.stock, n);
    return row ? { row, title: titleOf('material', row.sku, row.name) } : null;
  }
  if (type === 'manufacturing_order') {
    const row = find(data.manufacturing_orders, n);
    return row ? { row, title: titleOf('manufacturing order', row.mo_number, row.product) } : null;
  }
  return null;
}

function drop(list, id) {
  const index = (list || []).findIndex(row => same(row.id, id));
  if (index < 0) return null;
  return list.splice(index, 1)[0];
}

function rollupOrder(data, orderId) {
  const order = find(data.orders, orderId);
  if (order) fulfilment.rollupOrder(data, order);
}

function refreshPurchase(data, orderId) {
  const order = find(data.purchase_orders, orderId);
  if (!order) return;
  const receipts = (data.goods_receipts || []).filter(row => same(row.purchase_order_id, order.id));
  const view = { status: order.status, lines: (order.lines || []).map(line => ({ id: line.id, quantity: line.quantity })) };
  receiving.rollupPurchaseOrder(view, receipts);
  order.status = view.status;
}

function remove(data, type, id, options) {
  const found = describe(data, type, id, options);
  if (!found) throw httpError(404, 'Record not found');
  if (type === 'delivery_docket') refuseDocketInvoices(found.title, linksFor(data, type, id));
  else refuse(found.title, linksFor(data, type, id));
  const row = found.row;
  if (type === 'customer') drop(data.customers, row.id);
  else if (type === 'supplier') drop(data.suppliers, row.id);
  else if (type === 'part') {
    drop(data.parts, row.id);
    data.boms = (data.boms || []).filter(bom => !same(bom.id, row.bom_id) && !same(bom.part_id, row.id));
    data.routings = (data.routings || []).filter(routing => !same(routing.id, row.routing_id) && !same(routing.part_id, row.id));
  } else if (type === 'quote') {
    drop(data.quotes, row.id);
    data.quote_items = (data.quote_items || []).filter(item => !same(item.quote_id, row.id));
  } else if (type === 'order') drop(data.orders, row.id);
  else if (type === 'works_order') {
    drop(data.works_orders, row.id);
    rollupOrder(data, row.order_id);
  } else if (type === 'delivery_docket') {
    if (row.signed_at) fulfilment.returnFinishedForDocket(data, row);
    drop(data.delivery_dockets, row.id);
    if (row.signed_at) fulfilment.clearDeliveryDatesFromDocket(data, row);
    rollupOrder(data, row.order_id);
  } else if (type === 'invoice') {
    drop(data.invoices, row.id);
    rollupOrder(data, row.order_id);
  } else if (type === 'purchase_order') drop(data.purchase_orders, row.id);
  else if (type === 'goods_receipt') {
    drop(data.goods_receipts, row.id);
    refreshPurchase(data, row.purchase_order_id);
  } else if (type === 'supplier_bill') drop(data.supplier_bills, row.id);
  else if (type === 'stock') drop(data.stock, row.id);
  else if (type === 'manufacturing_order') drop(data.manufacturing_orders, row.id);
  else throw httpError(400, 'That record cannot be deleted');
  return found;
}

module.exports = { linksFor, describe, remove, titleOf };
