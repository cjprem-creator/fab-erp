const records = require('./records');

const GST_RATE = 0.1;

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function round2(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function plusDays(iso, days) {
  const date = new Date(iso + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function worksFor(data, orderId) {
  return (data.works_orders || []).filter(row => row.order_id === orderId);
}

function docketsFor(data, orderId) {
  return (data.delivery_dockets || []).filter(row => row.order_id === orderId);
}

function invoicesFor(data, orderId) {
  return (data.invoices || []).filter(row => row.order_id === orderId);
}

function invoiceCounts(invoice) {
  const status = String(invoice && invoice.status || '').trim().toLowerCase();
  return status !== 'cancelled' && status !== 'voided' && status !== 'void';
}

function countedInvoicesFor(data, orderId) {
  const rows = orderId == null ? (data.invoices || []) : invoicesFor(data, orderId);
  return rows.filter(invoiceCounts);
}

function invoiceLineAmount(line) {
  if (line && line.line_total != null && line.line_total !== '') return num(line.line_total);
  return round2(num(line && line.quantity) * num(line && line.unit_price));
}

function orderLineAmount(item) {
  if (item && item.line_total != null && item.line_total !== '') return num(item.line_total);
  return round2(num(item && item.quantity) * num(item && item.unit_price));
}

function invoicedAmountForLine(data, orderItemId) {
  let total = 0;
  (data.invoices || []).forEach(invoice => {
    if (!invoiceCounts(invoice)) return;
    (invoice.lines || []).forEach(line => {
      if (line.order_item_id === orderItemId) total += invoiceLineAmount(line);
    });
  });
  return round2(total);
}

function invoicedAmountForOrder(data, order) {
  let total = 0;
  countedInvoicesFor(data, order.id).forEach(invoice => {
    if (invoice.lines && invoice.lines.length) {
      invoice.lines.forEach(line => { total += invoiceLineAmount(line); });
      return;
    }
    if (invoice.subtotal != null && invoice.subtotal !== '') total += num(invoice.subtotal);
    else total += round2(num(invoice.total) / (1 + GST_RATE));
  });
  return round2(total);
}

function yetToInvoice(ordered, invoiced) {
  return Math.max(0, round2(num(ordered) - num(invoiced)));
}

function invoiceStatusLabel(ordered, invoiced) {
  const billed = num(invoiced);
  const due = num(ordered);
  if (!(billed > 1e-9)) return 'Not invoiced';
  if (due > 1e-9 && billed + 1e-9 >= due) return 'Fully invoiced';
  if (!(due > 1e-9) && billed > 1e-9) return 'Fully invoiced';
  return 'Part invoiced';
}

function productionStatusForLine(data, order, item) {
  if (String(order && order.status || '') === 'cancelled') return 'Cancelled';
  const stats = lineStats(data, item);
  if (stats.ordered > 1e-9 && stats.delivered + 1e-9 >= stats.ordered) return 'Delivered';
  if (stats.ordered > 1e-9 && stats.finished + 1e-9 >= stats.ordered) return 'Completed';
  if (stats.released > 1e-9 || stats.finished > 1e-9 || stats.delivered > 1e-9) return 'In production';
  return 'Not started';
}

function productionStatusForOrder(data, order) {
  if (String(order && order.status || '') === 'cancelled') return 'Cancelled';
  const lines = order.lines || [];
  let ordered = 0;
  let delivered = 0;
  let finished = 0;
  lines.forEach(item => {
    const stats = lineStats(data, item);
    ordered += stats.ordered;
    delivered += stats.delivered;
    finished += stats.finished;
  });
  const wos = worksFor(data, order.id).filter(row => row.status !== 'cancelled');
  const openWork = wos.some(row => row.status !== 'finished');
  if (ordered > 1e-9 && delivered + 1e-9 >= ordered) return 'Delivered';
  if (ordered > 1e-9 && finished + 1e-9 >= ordered && !openWork) return 'Completed';
  if (wos.length || finished > 1e-9 || delivered > 1e-9) return 'In production';
  if (order.status === 'delivered' || order.status === 'invoiced') {
    if (delivered + 1e-9 >= ordered && ordered > 1e-9) return 'Delivered';
  }
  if (order.status === 'ready') return 'Completed';
  if (order.status === 'in_production' || order.status === 'part_delivered') return 'In production';
  return 'Not started';
}

function activeWorks(data, orderItemId) {
  return (data.works_orders || []).filter(row => row.order_item_id === orderItemId && row.status !== 'cancelled');
}

function releasedQty(data, orderItemId) {
  return activeWorks(data, orderItemId).reduce((sum, row) => sum + num(row.quantity), 0);
}

function finishedQty(data, orderItemId) {
  return activeWorks(data, orderItemId).reduce((sum, row) => sum + num(row.finished_qty), 0);
}

function deliveredQty(data, orderItemId, excludeDocketId) {
  let total = 0;
  (data.delivery_dockets || []).forEach(docket => {
    if (excludeDocketId && docket.id === excludeDocketId) return;
    (docket.lines || []).forEach(line => {
      if (line.order_item_id === orderItemId) total += num(line.quantity);
    });
  });
  return total;
}

function worksForLine(data, orderItemId) {
  return (data.works_orders || [])
    .filter(row => row.order_item_id === orderItemId)
    .slice()
    .sort((a, b) => Number(a.id) - Number(b.id));
}

function unfinishedWorksForLine(data, orderItemId) {
  return activeWorks(data, orderItemId)
    .filter(row => num(row.finished_qty) + 1e-9 < num(row.quantity))
    .slice()
    .sort((a, b) => Number(a.id) - Number(b.id))
    .map(row => ({
      id: row.id,
      number: row.number || '',
      status: row.status || '',
      quantity: num(row.quantity),
      finished_qty: num(row.finished_qty),
    }));
}

function docketAllowance(data, item, excludeDocketId) {
  const finished = finishedQty(data, item.id);
  const delivered = deliveredQty(data, item.id, excludeDocketId);
  return Math.max(0, round2(finished - delivered));
}

function readyQty(data, item, excludeDocketId) {
  const ordered = num(item.quantity);
  const delivered = deliveredQty(data, item.id, excludeDocketId);
  const left = Math.max(0, round2(ordered - delivered));
  return Math.min(docketAllowance(data, item, excludeDocketId), left);
}

function docketBlockError(data, item, quantity, excludeDocketId) {
  const label = item.part_number || item.part_name || 'This line';
  const works = activeWorks(data, item.id);
  if (!works.length) {
    const err = records.httpError(400, label + ' has not been released to production, so it cannot go on a delivery docket.');
    err.needs_finish = false;
    err.unfinished = [];
    return err;
  }
  const allowed = docketAllowance(data, item, excludeDocketId);
  const unfinished = unfinishedWorksForLine(data, item.id);
  const names = unfinished.map(row => {
    const wo = row.number || ('works order ' + row.id);
    return wo + ' has ' + row.finished_qty + ' finished of ' + row.quantity;
  });
  const detail = names.length ? ' ' + names.join('. ') + '.' : '';
  const err = records.httpError(
    400,
    'Cannot deliver ' + quantity + ' of ' + label + '. Finished quantity not yet delivered is ' + allowed + '.' + detail
  );
  err.needs_finish = unfinished.length > 0;
  err.unfinished = unfinished;
  err.order_item_id = item.id;
  err.allowed = allowed;
  return err;
}

function combineDocketLines(data, order, requested) {
  const combined = new Map();
  requested.forEach(line => {
    const id = Number(line.order_item_id);
    const item = (order.lines || []).find(row => row.id === id);
    if (!item) throw records.httpError(400, 'Order line not found');
    const qty = num(line.quantity);
    if (!(qty > 0)) return;
    if (combined.has(id)) combined.get(id).quantity = round2(combined.get(id).quantity + qty);
    else combined.set(id, { order_item_id: id, quantity: qty });
  });
  return [...combined.values()];
}

function assertDocketLines(data, order, lines, excludeDocketId) {
  const requested = combineDocketLines(data, order, lines);
  requested.forEach(line => {
    const item = (order.lines || []).find(row => row.id === Number(line.order_item_id));
    if (!item) throw records.httpError(400, 'Order line not found');
    const qty = num(line.quantity);
    if (!(qty > 0)) return;
    if (qty > docketAllowance(data, item, excludeDocketId) + 1e-9) {
      throw docketBlockError(data, item, qty, excludeDocketId);
    }
  });
}

function invoicedQty(data, orderItemId, docketId) {
  let total = 0;
  (data.invoices || []).forEach(invoice => {
    if (!invoiceCounts(invoice)) return;
    (invoice.lines || []).forEach(line => {
      if (line.order_item_id !== orderItemId) return;
      if (docketId && line.docket_id !== docketId) return;
      total += num(line.quantity);
    });
  });
  return total;
}

function lineStats(data, item) {
  const ordered = num(item.quantity);
  const released = releasedQty(data, item.id);
  const finished = finishedQty(data, item.id);
  const delivered = deliveredQty(data, item.id);
  const invoiced = invoicedQty(data, item.id);
  return {
    ordered,
    released,
    outstanding: Math.max(0, round2(ordered - released)),
    finished,
    delivered,
    ready: readyQty(data, item),
    to_deliver: Math.max(0, round2(finished - delivered)),
    invoiced,
    to_invoice: Math.max(0, round2(delivered - invoiced)),
    invoiceable: Math.max(0, round2(ordered - invoiced)),
  };
}

function defaultInvoiceQty(stats) {
  if (stats.delivered > 1e-9) return stats.to_invoice;
  return stats.invoiceable;
}

function rollupOrder(data, order) {
  const lines = order.lines || [];
  const wos = worksFor(data, order.id).filter(row => row.status !== 'cancelled');
  let ordered = 0;
  let delivered = 0;
  let invoiced = 0;
  let finished = 0;
  lines.forEach(item => {
    const stats = lineStats(data, item);
    ordered += stats.ordered;
    delivered += stats.delivered;
    invoiced += stats.invoiced;
    finished += stats.finished;
  });
  const openWork = wos.some(row => row.status !== 'finished');
  let status = 'confirmed';
  if (ordered > 0 && invoiced + 1e-9 >= ordered) status = 'invoiced';
  else if (ordered > 0 && delivered + 1e-9 >= ordered) status = 'delivered';
  else if (delivered > 1e-9) status = 'part_delivered';
  else if (finished > 1e-9 && !openWork) status = 'ready';
  else if (wos.length) status = 'in_production';
  order.status = status;
  return status;
}

function snapshotWorks(data, order, item, quantity, dueDate) {
  const part = (data.parts || []).find(row => row.id === item.part_id) || null;
  const bom = part ? (data.boms || []).find(row => row.id === part.bom_id) : null;
  const routing = part ? (data.routings || []).find(row => row.id === part.routing_id) : null;
  let materialId = records.nextId((data.works_orders || []).flatMap(row => row.materials || []));
  let operationId = records.nextId((data.works_orders || []).flatMap(row => row.operations || []));
  const materials = ((bom && bom.lines) || []).map(line => {
    const stock = (data.stock || []).find(row => row.id === line.stock_id);
    const per = num(line.quantity);
    const fixed = num(line.fixed_quantity);
    return {
      id: materialId++,
      stock_id: line.stock_id || null,
      sku: stock ? (stock.sku || '') : '',
      name: stock ? (stock.name || '') : '',
      quantity: round2(per * quantity + fixed),
      unit: line.uom || (stock ? stock.unit : '') || '',
    };
  });
  const operations = ((routing && routing.lines) || []).map(line => ({
    id: operationId++,
    description: line.description || '',
    setup_min: num(line.setup_min),
    cycle_min: num(line.cycle_min),
    done: false,
  }));
  return {
    id: records.nextId(data.works_orders),
    number: '',
    order_id: order.id,
    order_item_id: item.id,
    customer_id: order.customer_id || null,
    part_id: item.part_id || null,
    part_number: item.part_number || (part ? part.number : ''),
    part_name: item.part_name || (part ? part.name : ''),
    quantity,
    due_date: dueDate || order.due_date || '',
    status: 'not_started',
    finished_qty: 0,
    finished_at: '',
    bom_id: bom ? bom.id : null,
    routing_id: routing ? routing.id : null,
    notes: '',
    materials,
    operations,
    created_at: new Date().toISOString(),
  };
}

function planWorksOrders(data, order, body) {
  data.works_orders = data.works_orders || [];
  const requested = (body.lines || []).filter(line => line && line.include !== false && num(line.quantity) > 0);
  if (!requested.length) throw records.httpError(400, 'Tick at least one line to release');
  const created = requested.map(line => {
    const item = (order.lines || []).find(row => row.id === Number(line.order_item_id));
    if (!item) throw records.httpError(400, 'Order line not found');
    const outstanding = lineStats(data, item).outstanding || 0;
    const qty = num(line.quantity);
    if (qty > outstanding + 1e-9) {
      const label = item.part_number || item.part_name || 'This line';
      throw records.httpError(400, 'Cannot release more than the remaining quantity. ' + label + ' has ' + outstanding + ' left to release.');
    }
    const planned = snapshotWorks(data, order, item, qty, line.due_date || body.due_date || item.due_date || order.due_date);
    data.works_orders.push(planned);
    return planned;
  });
  rollupOrder(data, order);
  return created;
}

function setOperationDone(data, wo, operationId, done) {
  const op = (wo.operations || []).find(row => row.id === Number(operationId));
  if (!op) throw records.httpError(404, 'Operation not found');
  op.done = !!done;
  if (wo.status !== 'finished' && wo.status !== 'cancelled') {
    wo.status = (wo.operations || []).some(row => row.done) ? 'in_progress' : 'not_started';
  }
  const order = (data.orders || []).find(row => row.id === wo.order_id);
  if (order) rollupOrder(data, order);
  return wo;
}

function setWorksStatus(data, wo, status) {
  const allowed = ['not_started', 'in_progress', 'cancelled'];
  if (status === 'finished') throw records.httpError(400, 'Use mark finished to record a finished quantity');
  if (!allowed.includes(status)) throw records.httpError(400, 'Unknown works order status');
  if (wo.status === 'finished' && status !== 'cancelled') {
    throw records.httpError(400, 'Only an admin can put a finished works order back into production');
  }
  wo.status = status;
  const order = (data.orders || []).find(row => row.id === wo.order_id);
  if (order) rollupOrder(data, order);
  return wo;
}

function lineFinishedAfter(data, wo, nextQty) {
  return round2(finishedQty(data, wo.order_item_id) - num(wo.finished_qty) + num(nextQty));
}

function assertFinishedQtyBounds(data, wo, qty) {
  if (wo.status === 'cancelled') throw records.httpError(400, 'Cancelled works orders cannot change finished quantity');
  if (!Number.isFinite(qty) || qty < 0) throw records.httpError(400, 'Finished quantity must be zero or more');
  const quantity = num(wo.quantity);
  if (qty > quantity + 1e-9) {
    throw records.httpError(400, 'Finished quantity cannot be more than the works order quantity of ' + quantity + '.');
  }
  const delivered = deliveredQty(data, wo.order_item_id);
  const nextFinished = lineFinishedAfter(data, wo, qty);
  if (nextFinished + 1e-9 < delivered) {
    throw records.httpError(
      400,
      'Finished quantity cannot be less than the quantity already delivered. This line has ' + delivered + ' delivered.'
    );
  }
}

function applyFinishedQty(data, wo, qty, finishedAt) {
  const next = round2(qty);
  assertFinishedQtyBounds(data, wo, next);
  wo.finished_qty = next;
  if (next + 1e-9 >= num(wo.quantity) && next > 1e-9) {
    wo.status = 'finished';
    wo.finished_at = finishedAt || wo.finished_at || today();
  } else {
    if (wo.status === 'finished' || next > 1e-9) wo.status = 'in_progress';
    else if (wo.status !== 'in_progress') wo.status = wo.status || 'not_started';
    wo.finished_at = '';
  }
  records.bumpVersion(wo);
  const order = (data.orders || []).find(row => row.id === wo.order_id);
  if (order) rollupOrder(data, order);
  return wo;
}

function finishWorksOrder(data, wo, body) {
  const qty = num(body.quantity);
  if (!(qty > 0)) throw records.httpError(400, 'Finished quantity is required');
  return applyFinishedQty(data, wo, qty, body.finished_at || today());
}

function setWorksFinishedQty(data, wo, body) {
  const payload = body || {};
  records.assertFresh(wo, payload, 'works order');
  if (payload.finished_qty == null || payload.finished_qty === '') {
    throw records.httpError(400, 'Finished quantity is required');
  }
  return applyFinishedQty(data, wo, num(payload.finished_qty), payload.finished_at);
}

function assertWorksQtyChangeAllowed(wo, qty, user) {
  if (user && user.role === 'admin') return;
  const next = round2(qty);
  if (next + 1e-9 < num(wo.finished_qty)) {
    throw records.httpError(403, 'Only an admin can reduce the finished quantity on a works order');
  }
  if (wo.status === 'finished' && Math.abs(next - num(wo.finished_qty)) > 1e-9) {
    throw records.httpError(403, 'Only an admin can change the finished quantity on a completed works order');
  }
}

function saveWorksFinishedQty(data, body, user) {
  const rows = Array.isArray(body && body.works_orders) ? body.works_orders : [];
  if (!rows.length) throw records.httpError(400, 'Enter a finished quantity');
  const updated = [];
  rows.forEach(entry => {
    const wo = (data.works_orders || []).find(row => row.id === Number(entry && entry.id));
    if (!wo) throw records.httpError(404, 'Works order not found');
    if (entry.finished_qty == null || entry.finished_qty === '' || !Number.isFinite(Number(entry.finished_qty))) {
      throw records.httpError(400, 'Enter a valid finished quantity');
    }
    if (user) assertWorksQtyChangeAllowed(wo, Number(entry.finished_qty), user);
    records.assertFresh(wo, entry, 'works order');
    if (round2(Number(entry.finished_qty)) !== num(wo.finished_qty)) {
      setWorksFinishedQty(data, wo, entry);
    }
    updated.push(wo);
  });
  return updated;
}

function reopenWorksOrder(data, wo, body) {
  records.assertFresh(wo, body || {}, 'works order');
  if (wo.status !== 'finished') throw records.httpError(400, 'Only a finished works order can be put back into production');
  wo.status = 'in_progress';
  wo.finished_at = '';
  records.bumpVersion(wo);
  const order = (data.orders || []).find(row => row.id === wo.order_id);
  if (order) rollupOrder(data, order);
  return wo;
}

function returnFinishedForDocket(data, docket) {
  const updated = [];
  (docket && docket.lines || []).forEach(line => {
    let remaining = round2(num(line.quantity));
    if (!(remaining > 1e-9) || !line.order_item_id) return;
    const works = activeWorks(data, line.order_item_id).slice().sort((a, b) => Number(a.id) - Number(b.id));
    works.forEach(wo => {
      if (!(remaining > 1e-9)) return;
      const have = Math.max(0, num(wo.finished_qty));
      if (!(have > 0)) return;
      const take = Math.min(have, remaining);
      const next = Math.max(0, round2(have - take));
      wo.finished_qty = next;
      remaining = round2(remaining - take);
      if (next + 1e-9 < num(wo.quantity)) {
        if (wo.status === 'finished') wo.status = 'in_progress';
        wo.finished_at = '';
      }
      records.bumpVersion(wo);
      updated.push(wo);
    });
  });
  return updated;
}

function clearDeliveryDatesFromDocket(data, docket) {
  if (!docket) return;
  const date = String(docket.docket_date || '');
  (data.invoices || []).forEach(invoice => {
    if (docket.order_id && invoice.order_id !== docket.order_id) return;
    let changed = false;
    (invoice.lines || []).forEach(line => {
      const linked = Number(line.docket_id) === Number(docket.id);
      const onDocket = (docket.lines || []).some(row => Number(row.order_item_id) === Number(line.order_item_id));
      if (!linked && !onDocket) return;
      const current = String(line.delivery_date || '');
      if (!linked && current !== date) return;
      if (!current && !linked) return;
      const next = deliveryDateFor(data, line.order_item_id, linked ? null : line.docket_id);
      if (String(next || '') !== current) {
        line.delivery_date = next;
        changed = true;
      }
    });
    if (changed) records.bumpVersion(invoice);
  });
}

function coverFinishedForDocket(data, order, body) {
  const requested = (body.lines || []).filter(line => line && line.include !== false && num(line.quantity) > 0);
  if (!requested.length) throw records.httpError(400, 'Enter a quantity to deliver');
  const excludeDocketId = body.docket_id ? Number(body.docket_id) : null;
  const updated = [];
  combineDocketLines(data, order, requested).forEach(line => {
    const item = (order.lines || []).find(row => row.id === Number(line.order_item_id));
    if (!item) throw records.httpError(400, 'Order line not found');
    const works = activeWorks(data, item.id).slice().sort((a, b) => Number(a.id) - Number(b.id));
    if (!works.length) {
      const label = item.part_number || item.part_name || 'This line';
      throw records.httpError(400, label + ' has not been released to production, so it cannot go on a delivery docket.');
    }
    const delivered = deliveredQty(data, item.id, excludeDocketId);
    const need = round2(delivered + num(line.quantity));
    let short = round2(need - finishedQty(data, item.id));
    if (!(short > 1e-9)) return;
    works.forEach(wo => {
      if (!(short > 1e-9)) return;
      const room = Math.max(0, round2(num(wo.quantity) - num(wo.finished_qty)));
      if (!(room > 0)) return;
      const add = Math.min(room, short);
      wo.finished_qty = round2(num(wo.finished_qty) + add);
      short = round2(short - add);
      if (num(wo.finished_qty) + 1e-9 >= num(wo.quantity)) {
        wo.status = 'finished';
        if (!String(wo.finished_at || '').trim()) wo.finished_at = today();
      } else if (wo.status === 'not_started' || wo.status === 'finished') {
        wo.status = 'in_progress';
        wo.finished_at = '';
      }
      records.bumpVersion(wo);
      updated.push(wo);
    });
    if (short > 1e-9) {
      const label = item.part_number || item.part_name || 'This line';
      throw records.httpError(400, 'Works orders for ' + label + ' do not have enough quantity left to finish ' + num(line.quantity) + '.');
    }
  });
  rollupOrder(data, order);
  return updated;
}

function planDocket(data, order, body) {
  const requested = (body.lines || []).filter(line => line && line.include !== false && num(line.quantity) > 0);
  if (!requested.length) throw records.httpError(400, 'Enter a quantity to deliver');
  assertDocketLines(data, order, requested);
  const customer = (data.customers || []).find(row => row.id === order.customer_id);
  const id = records.nextId(data.delivery_dockets);
  let lineId = records.nextId((data.delivery_dockets || []).flatMap(row => row.lines || []));
  const docket = {
    id,
    number: '',
    order_id: order.id,
    customer_id: order.customer_id || null,
    address: body.address != null ? String(body.address) : (customer ? (customer.address || '') : ''),
    customer_po: body.customer_po != null ? String(body.customer_po) : (order.customer_po || ''),
    docket_date: body.docket_date || today(),
    status: 'draft',
    notes: body.notes || '',
    packages: Math.max(0, Math.round(num(body.packages))),
    delivered_by: body.delivered_by || '',
    delivery_terms: body.delivery_terms != null ? String(body.delivery_terms) : (order.delivery_terms || ''),
    created_at: new Date().toISOString(),
    lines: requested.map((line, index) => {
      const item = (order.lines || []).find(row => row.id === Number(line.order_item_id));
      if (!item) throw records.httpError(400, 'Order line not found');
      const part = (data.parts || []).find(row => row.id === item.part_id);
      return {
        id: lineId++,
        order_item_id: item.id,
        part_id: item.part_id || null,
        part_number: item.part_number || '',
        part_name: item.part_name || '',
        quantity: num(line.quantity),
        unit: (part && part.uom) || 'pcs',
        line_no: index,
      };
    }),
  };
  data.delivery_dockets = data.delivery_dockets || [];
  data.delivery_dockets.push(docket);
  rollupOrder(data, order);
  refreshInvoiceDeliveryDates(data, order.id);
  return docket;
}

function applyDocketLines(data, docket, payload) {
  const order = (data.orders || []).find(row => row.id === docket.order_id);
  if (!order) throw records.httpError(400, 'Sales order not found');
  const requested = payload.lines.filter(line => line && num(line.quantity) > 0);
  if (!requested.length) throw records.httpError(400, 'Enter a quantity to deliver');
  assertDocketLines(data, order, requested, docket.id);
  const previous = docket.lines || [];
  docket.lines = requested.map((line, index) => {
    const existing = previous.find(row => row.id === Number(line.id))
      || previous.find(row => row.order_item_id === Number(line.order_item_id));
    if (!existing) throw records.httpError(400, 'Delivery docket line not found');
    return Object.assign({}, existing, {
      quantity: num(line.quantity),
      line_no: index,
    });
  });
}

function editDocket(data, docket, body) {
  const payload = body || {};
  records.assertFresh(docket, payload, 'delivery docket');
  if (docket.signed_at) throw records.httpError(409, 'Signed delivery dockets cannot be edited');
  ['address', 'customer_po', 'docket_date', 'notes', 'delivered_by', 'delivery_terms'].forEach(key => {
    if (payload[key] != null) docket[key] = String(payload[key]);
  });
  if (payload.packages != null) docket.packages = Math.max(0, Math.round(num(payload.packages)));
  if (payload.status) {
    if (!['draft', 'dispatched', 'delivered'].includes(payload.status)) throw records.httpError(400, 'Unknown delivery docket status');
    docket.status = payload.status;
  }
  if (Array.isArray(payload.lines)) applyDocketLines(data, docket, payload);
  if (payload.docket_date != null || Array.isArray(payload.lines)) {
    refreshInvoiceDeliveryDates(data, docket.order_id);
  }
  const order = (data.orders || []).find(row => row.id === docket.order_id);
  if (order) rollupOrder(data, order);
  records.bumpVersion(docket);
  return docket;
}

function deliveryDateFor(data, orderItemId, linkedDocketId) {
  if (linkedDocketId) {
    const linked = (data.delivery_dockets || []).find(row => row.id === linkedDocketId);
    const onLinked = linked && (linked.lines || []).some(line => line.order_item_id === orderItemId);
    if (onLinked) return linked.docket_date || '';
  }
  const dates = [];
  (data.delivery_dockets || []).forEach(docket => {
    const hit = (docket.lines || []).some(line => line.order_item_id === orderItemId);
    if (hit && docket.docket_date) dates.push(docket.docket_date);
  });
  dates.sort();
  return dates[0] || '';
}

function refreshInvoiceDeliveryDates(data, orderId) {
  (data.invoices || []).forEach(invoice => {
    if (orderId && invoice.order_id !== orderId) return;
    (invoice.lines || []).forEach(line => {
      line.delivery_date = deliveryDateFor(data, line.order_item_id, line.docket_id);
    });
  });
}

function invoiceSources(data, order, body, docket) {
  if (Array.isArray(body.lines)) {
    const requested = body.lines.filter(line => line && line.include !== false && num(line.quantity) > 0);
    if (!requested.length) throw records.httpError(400, 'Tick at least one line to invoice');
    return requested.map(line => {
      const item = (order.lines || []).find(row => row.id === Number(line.order_item_id));
      if (!item) throw records.httpError(400, 'Order line not found');
      const stats = lineStats(data, item);
      const qty = num(line.quantity);
      if (qty > stats.invoiceable + 1e-9) {
        const label = item.part_number || 'This line';
        throw records.httpError(400, 'Invoiced quantity cannot be more than the ordered quantity. ' + label + ' has ' + stats.invoiceable + ' left to invoice.');
      }
      return { item, quantity: round2(qty) };
    });
  }
  const sourceLines = [];
  (order.lines || []).forEach(item => {
    const stats = lineStats(data, item);
    let qty = defaultInvoiceQty(stats);
    if (docket) {
      const onDocket = (docket.lines || []).filter(line => line.order_item_id === item.id).reduce((sum, line) => sum + num(line.quantity), 0);
      const already = invoicedQty(data, item.id, docket.id);
      qty = Math.min(stats.invoiceable, Math.max(0, onDocket - already));
    }
    if (qty > 1e-9) sourceLines.push({ item, quantity: round2(qty) });
  });
  if (!sourceLines.length) throw records.httpError(400, 'Nothing left to invoice');
  return sourceLines;
}

function invoiceIsLocked(invoice) {
  return invoice.status === 'paid' || !!(invoice.paid_at && String(invoice.paid_at).trim());
}

function invoiceHasXeroMarker(invoice) {
  if (!invoice) return false;
  return !!(invoice.xero_invoice_id || String(invoice.xero_status || '').trim() || String(invoice.last_synced_at || '').trim());
}

function overrideInvoiceLineQtyPrice(invoice, lines) {
  if (!Array.isArray(lines) || !lines.length) throw records.httpError(400, 'An invoice needs at least one line');
  const previous = invoice.lines || [];
  if (lines.length !== previous.length) throw records.httpError(400, 'Paid invoice lines cannot be added or removed');
  invoice.lines = previous.map(existing => {
    const match = lines.find(row => Number(row.id) === Number(existing.id));
    if (!match) throw records.httpError(400, 'Invoice line not found');
    const qty = num(match.quantity);
    if (!(qty > 0)) throw records.httpError(400, 'Quantity must be greater than zero');
    const price = num(match.unit_price);
    return Object.assign({}, existing, {
      quantity: qty,
      unit_price: price,
      line_total: round2(qty * price),
    });
  });
}

function replaceInvoiceLines(data, invoice, lines) {
  if (!Array.isArray(lines) || !lines.length) throw records.httpError(400, 'An invoice needs at least one line');
  const previous = invoice.lines || [];
  let nextId = records.nextId((data.invoices || []).flatMap(row => row.lines || []));
  invoice.lines = lines.map((line, index) => {
    const partNumber = String(line.part_number || '').trim();
    const description = String(line.part_name != null ? line.part_name : (line.description || '')).trim();
    if (!partNumber && !description) throw records.httpError(400, 'Each line needs a part number or a description');
    const qty = num(line.quantity);
    if (!(qty > 0)) throw records.httpError(400, 'Quantity must be greater than zero');
    const price = num(line.unit_price);
    const existing = previous.find(row => row.id === Number(line.id));
    return {
      id: existing ? existing.id : nextId++,
      line_no: index,
      order_item_id: existing ? (existing.order_item_id || null) : null,
      docket_id: existing ? (existing.docket_id || null) : null,
      part_id: existing ? (existing.part_id || null) : null,
      part_number: partNumber,
      part_name: description,
      quantity: qty,
      unit: String(line.unit || (existing && existing.unit) || 'pcs'),
      unit_price: price,
      line_total: round2(qty * price),
      delivery_date: existing ? (existing.delivery_date || '') : '',
    };
  });
  refreshInvoiceDeliveryDates(data, invoice.order_id);
}

function editInvoice(data, invoice, body, options) {
  const payload = body || {};
  const adminOverride = !!(options && options.adminOverride);
  records.assertFresh(invoice, payload, 'invoice');
  const wasLocked = invoiceIsLocked(invoice);
  const contentKeys = ['notes', 'due_date', 'invoice_date', 'discount_pct', 'billing_address', 'shipping_address', 'delivery_terms', 'reference', 'customer_po', 'phone', 'lines'];
  if (wasLocked && contentKeys.some(key => payload[key] != null)) {
    if (!adminOverride) {
      throw records.httpError(400, 'This invoice is paid and cannot be edited. Clear the paid status first.');
    }
    const otherKeys = contentKeys.filter(key => key !== 'lines');
    if (otherKeys.some(key => payload[key] != null)) {
      throw records.httpError(400, 'This invoice is paid and cannot be edited. Clear the paid status first.');
    }
    if (Array.isArray(payload.lines)) {
      overrideInvoiceLineQtyPrice(invoice, payload.lines);
      applyInvoiceTotals(invoice);
    }
  }
  if (!wasLocked) {
    if (payload.notes != null) invoice.notes = String(payload.notes);
    if (payload.due_date != null) invoice.due_date = String(payload.due_date);
    if (payload.invoice_date != null) invoice.invoice_date = String(payload.invoice_date);
    if (payload.discount_pct != null) invoice.discount_pct = Number(payload.discount_pct) || 0;
    ['billing_address', 'shipping_address', 'delivery_terms', 'reference', 'customer_po', 'phone'].forEach(key => {
      if (payload[key] != null) invoice[key] = String(payload[key]);
    });
    if (Array.isArray(payload.lines)) replaceInvoiceLines(data, invoice, payload.lines);
    applyInvoiceTotals(invoice);
  }
  if (payload.status) {
    const allowed = invoice.order_id ? ['draft', 'sent', 'paid'] : ['draft', 'sent', 'paid', 'unpaid'];
    if (!allowed.includes(payload.status)) throw records.httpError(400, 'Unknown invoice status');
    invoice.status = payload.status;
  }
  if (payload.paid_at != null) invoice.paid_at = String(payload.paid_at);
  if (payload.status && payload.status !== 'paid') invoice.paid_at = '';
  if (String(invoice.paid_at || '').trim()) invoice.status = 'paid';
  if (invoice.status === 'paid' && !String(invoice.paid_at || '').trim()) invoice.paid_at = today();
  const order = invoice.order_id ? (data.orders || []).find(row => row.id === invoice.order_id) : null;
  if (order) rollupOrder(data, order);
  records.bumpVersion(invoice);
  return invoice;
}

function applyInvoiceTotals(invoice) {
  if (invoice.lines && invoice.lines.length) {
    invoice.subtotal = round2(invoice.lines.reduce((sum, line) => sum + num(line.line_total), 0));
  }
  const discount = round2(num(invoice.subtotal) * num(invoice.discount_pct) / 100);
  const net = round2(num(invoice.subtotal) - discount);
  if (invoice.lines && invoice.lines.length) {
    invoice.gst = round2(net * GST_RATE);
    invoice.total = round2(net + invoice.gst);
  }
  invoice.discount_amount = discount;
  return invoice;
}

function planInvoice(data, order, body) {
  const docketId = body.docket_id ? Number(body.docket_id) : null;
  const docket = docketId ? (data.delivery_dockets || []).find(row => row.id === docketId && row.order_id === order.id) : null;
  if (docketId && !docket) throw records.httpError(404, 'Delivery docket not found');
  const sourceLines = invoiceSources(data, order, body, docket);
  const customer = (data.customers || []).find(row => row.id === order.customer_id);
  const invoiceDate = body.invoice_date || today();
  const id = records.nextId(data.invoices);
  let lineId = records.nextId((data.invoices || []).flatMap(row => row.lines || []));
  const lines = sourceLines.map((source, index) => {
    const price = num(source.item.unit_price);
    const docketId = docket ? docket.id : null;
    return {
      id: lineId++,
      line_no: index,
      order_item_id: source.item.id,
      docket_id: docketId,
      part_id: source.item.part_id || null,
      part_number: source.item.part_number || '',
      part_name: source.item.part_name || '',
      quantity: source.quantity,
      unit: 'pcs',
      unit_price: price,
      line_total: round2(source.quantity * price),
      delivery_date: deliveryDateFor(data, source.item.id, docketId),
    };
  });
  const subtotal = round2(lines.reduce((sum, line) => sum + line.line_total, 0));
  const address = customer ? (customer.address || '') : '';
  const invoice = {
    id,
    invoice_number: '',
    customer_id: order.customer_id || null,
    order_id: order.id,
    status: 'draft',
    subtotal,
    gst: 0,
    total: subtotal,
    notes: body.notes || '',
    due_date: body.due_date || plusDays(invoiceDate, 30),
    paid_at: '',
    billing_address: body.billing_address != null ? String(body.billing_address) : address,
    shipping_address: body.shipping_address != null ? String(body.shipping_address) : address,
    delivery_terms: body.delivery_terms != null ? String(body.delivery_terms) : (order.delivery_terms || 'CUSTOMER PICKUP'),
    reference: body.reference != null ? String(body.reference) : (order.customer_po || ''),
    discount_pct: num(body.discount_pct),
    phone: customer ? (customer.phone || '') : '',
    customer_po: order.customer_po || '',
    invoice_date: invoiceDate,
    created_at: new Date().toISOString(),
    lines,
    docket_ids: docket ? [docket.id] : [],
  };
  data.invoices = data.invoices || [];
  applyInvoiceTotals(invoice);
  data.invoices.push(invoice);
  rollupOrder(data, order);
  return invoice;
}

function invoiceForDocket(data, docketId) {
  return countedInvoicesFor(data, null).find(invoice => {
    if ((invoice.docket_ids || []).some(id => Number(id) === Number(docketId))) return true;
    return (invoice.lines || []).some(line => Number(line.docket_id) === Number(docketId));
  }) || null;
}

function docketInvoiceSummary(data, docket) {
  const invoice = invoiceForDocket(data, docket.id);
  return {
    id: docket.id,
    number: docket.number,
    status: docket.status,
    docket_date: docket.docket_date,
    invoiced: !!invoice,
    invoice_id: invoice ? invoice.id : null,
    invoice_number: invoice ? (invoice.invoice_number || '') : '',
    invoice_status: invoice ? 'Invoiced' : 'Not invoiced',
  };
}

function decorateOrder(data, order) {
  const cancelled = String(order.status || '') === 'cancelled';
  rollupOrder(data, order);
  const customer = (data.customers || []).find(row => row.id === order.customer_id);
  const statusOrder = cancelled ? Object.assign({}, order, { status: 'cancelled' }) : order;
  const lines = (order.lines || []).map(item => {
    const stats = lineStats(data, item);
    const orderedAmount = orderLineAmount(item);
    const invoicedAmount = invoicedAmountForLine(data, item.id);
    return Object.assign({}, item, stats, {
      yet_to_invoice: yetToInvoice(orderedAmount, invoicedAmount),
      production_status: productionStatusForLine(data, statusOrder, item),
      invoice_status: invoiceStatusLabel(stats.ordered, stats.invoiced),
      works_orders: worksForLine(data, item.id).map(row => ({
        id: row.id,
        number: row.number,
        status: row.status,
        quantity: row.quantity,
        finished_qty: row.finished_qty,
        row_version: row.row_version,
        order_item_id: row.order_item_id,
      })),
    });
  });
  const orderTotal = order.total != null && order.total !== ''
    ? num(order.total)
    : round2(lines.reduce((sum, line) => sum + orderLineAmount(line), 0));
  const invoicedAmount = invoicedAmountForOrder(data, order);
  let orderedQty = 0;
  let invoicedQtyTotal = 0;
  lines.forEach(line => {
    orderedQty += num(line.ordered);
    invoicedQtyTotal += num(line.invoiced);
  });
  const invoiceStatus = orderTotal > 1e-9
    ? invoiceStatusLabel(orderTotal, invoicedAmount)
    : invoiceStatusLabel(orderedQty, invoicedQtyTotal);
  return Object.assign({}, order, {
    customer_number: customer ? (customer.number || '') : (order.customer_number || ''),
    customer_name: customer ? customer.name : (order.customer_name || ''),
    customer_address: customer ? (customer.address || '') : '',
    customer_phone: customer ? (customer.phone || '') : '',
    lines,
    yet_to_invoice: yetToInvoice(orderTotal, invoicedAmount),
    production_status: productionStatusForOrder(data, statusOrder),
    invoice_status: invoiceStatus,
    works_orders: worksFor(data, order.id).map(row => ({
      id: row.id, number: row.number, status: row.status, quantity: row.quantity,
      part_number: row.part_number, part_name: row.part_name, finished_qty: row.finished_qty,
      order_item_id: row.order_item_id,
    })),
    delivery_dockets: docketsFor(data, order.id).map(row => docketInvoiceSummary(data, row)),
    invoices: invoicesFor(data, order.id).map(row => ({
      id: row.id,
      invoice_number: row.invoice_number,
      invoice_date: row.invoice_date || String(row.created_at || '').slice(0, 10),
      status: row.status,
      total: row.total,
    })),
  });
}

module.exports = {
  GST_RATE,
  rollupOrder,
  planWorksOrders,
  setOperationDone,
  setWorksStatus,
  finishWorksOrder,
  setWorksFinishedQty,
  saveWorksFinishedQty,
  assertWorksQtyChangeAllowed,
  reopenWorksOrder,
  coverFinishedForDocket,
  returnFinishedForDocket,
  clearDeliveryDatesFromDocket,
  planDocket,
  editDocket,
  planInvoice,
  docketAllowance,
  readyQty,
  unfinishedWorksForLine,
  applyInvoiceTotals,
  editInvoice,
  invoiceIsLocked,
  invoiceHasXeroMarker,
  refreshInvoiceDeliveryDates,
  decorateOrder,
  lineStats,
  invoiceCounts,
  yetToInvoice,
  invoiceStatusLabel,
  productionStatusForOrder,
  productionStatusForLine,
  invoicedAmountForOrder,
  invoicedAmountForLine,
};
