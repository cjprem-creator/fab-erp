const GST = 0.1;

function round2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function receivedByLine(receipts) {
  const totals = new Map();
  (receipts || []).forEach(receipt => {
    (receipt.lines || []).forEach(line => {
      const id = Number(line.purchase_order_line_id);
      if (!id) return;
      totals.set(id, round2((totals.get(id) || 0) + (Number(line.quantity) || 0)));
    });
  });
  return totals;
}

function rollupPurchaseOrder(order, receipts) {
  const received = receivedByLine(receipts);
  let ordered = 0;
  let got = 0;
  (order.lines || []).forEach(line => {
    const qty = Number(line.quantity) || 0;
    const rec = received.get(Number(line.id)) || 0;
    line.received = rec;
    line.outstanding = round2(Math.max(0, qty - rec));
    ordered += qty;
    got += rec;
  });
  if (ordered > 0 && got + 1e-9 >= ordered) order.status = 'received';
  else if (got > 1e-9) order.status = 'partially_received';
  else if (order.status === 'received' || order.status === 'partially_received') order.status = 'draft';
  order.received_qty = round2(got);
  return order;
}

function billTotals(lines) {
  const subtotal = round2((lines || []).reduce((sum, line) => {
    const qty = Number(line.quantity) || 0;
    const price = Number(line.unit_price) || 0;
    line.line_total = round2(qty * price);
    return sum + line.line_total;
  }, 0));
  const gst = round2(subtotal * GST);
  return { subtotal, gst, total: round2(subtotal + gst) };
}

function dueDate(invoiceDate, termsDays) {
  const text = String(invoiceDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
  if (termsDays == null || termsDays === '') return text;
  const days = Number(termsDays);
  if (!Number.isFinite(days) || days < 0) return text;
  const date = new Date(text + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + Math.round(days));
  return date.toISOString().slice(0, 10);
}

module.exports = { GST, round2, receivedByLine, rollupPurchaseOrder, billTotals, dueDate };
