// Column sets for the quote, sales order and purchase order lists.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.DocumentLists = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function dateColumn(key, label, raw) {
    return { key, label, type: 'date', value: row => raw(row), sortValue: row => raw.sort ? raw.sort(row) : '' };
  }

  function money(key, label, amount) {
    return { key, label, type: 'number', value: row => amount.show(row), sortValue: row => Number(amount.sort(row)) || 0 };
  }

  function text(key, label, read) {
    return { key, label, value: row => read(row) || '' };
  }

  function customerText(key, label, field, h) {
    const column = text(key, label, row => row[field]);
    if (h && h.customerLink) column.html = row => h.customerLink(row, field);
    return column;
  }

  function quoteSets(h) {
    return {
      collated: [
        text('number', 'Quote', row => row.quote_number),
        { key: 'created', label: 'Created', type: 'date', value: row => h.date(row.created_at), sortValue: row => row.created_at || '' },
        { key: 'due', label: 'Due', type: 'date', value: row => h.date(row.valid_until), sortValue: row => row.valid_until || '' },
        customerText('customer_number', 'Customer number', 'customer_number', h),
        customerText('customer_name', 'Customer name', 'customer_name', h),
        { key: 'status', label: 'Status', type: 'status', value: row => row.status || '' },
        { key: 'order', label: 'Order', value: row => row.order_number || '', html: row => h.orderLink(row) },
        { key: 'lines', label: 'Lines', type: 'number', value: row => row.line_count || 0, sortValue: row => Number(row.line_count) || 0 },
        money('total', 'Total ex GST', { show: row => h.aud(row.total || 0), sort: row => row.total }),
        { key: 'actions', label: '', value: () => '', html: row => h.deleteQuote(row) },
      ],
      lines: [
        text('number', 'Quote', row => row.number),
        { key: 'line_no', label: 'Line #', type: 'number', value: row => row.line_no, sortValue: row => Number(row.line_no) || 0 },
        text('part_number', 'Part number', row => row.part_number),
        text('description', 'Description', row => row.description),
        { key: 'quantity', label: 'Qty', type: 'number', value: row => row.quantity, sortValue: row => Number(row.quantity) || 0 },
        text('unit', 'Unit', row => row.unit),
        money('unit_price', 'Unit price', { show: row => h.aud(row.unit_price || 0), sort: row => row.unit_price }),
        money('line_total', 'Line total ex GST', { show: row => h.aud(row.line_total || 0), sort: row => row.line_total }),
        { key: 'due', label: 'Due', type: 'date', value: row => h.date(row.due_date), sortValue: row => row.due_date || '' },
        { key: 'status', label: 'Status', type: 'status', value: row => row.status || '' },
        customerText('customer_number', 'Customer number', 'customer_number', h),
        customerText('customer_name', 'Customer name', 'customer_name', h),
        text('customer_po', 'Customer PO', row => row.customer_po),
        { key: 'created', label: 'Created', type: 'date', value: row => h.date(row.created_at), sortValue: row => row.created_at || '' },
      ],
    };
  }

  function orderSets(h) {
    return {
      collated: [
        text('number', 'Order', row => row.order_number),
        { key: 'created', label: 'Created', type: 'date', value: row => h.date(row.created_at), sortValue: row => row.created_at || '' },
        { key: 'due', label: 'Due', type: 'date', value: row => h.date(row.due_date), sortValue: row => row.due_date || '' },
        text('customer_po', 'Customer PO', row => row.customer_po),
        { key: 'po_attached', label: 'PO attached', type: 'status', value: row => (row.po_files && row.po_files.length) ? 'Yes' : 'No', html: row => h.poAttached(row) },
        customerText('customer_number', 'Customer number', 'customer_number', h),
        customerText('customer_name', 'Customer name', 'customer_name', h),
        { key: 'quote', label: 'Quote', value: row => row.quote_number || '', html: row => h.quoteLink(row) },
        { key: 'status', label: 'Status', type: 'status', value: row => h.status(row.status) },
        { key: 'lines', label: 'Lines', type: 'number', value: row => (row.lines || []).length, sortValue: row => (row.lines || []).length },
        money('total', 'Total ex GST', { show: row => h.aud(row.total || 0), sort: row => row.total }),
      ],
      lines: [
        text('number', 'Order', row => row.number),
        { key: 'line_no', label: 'Line #', type: 'number', value: row => row.line_no, sortValue: row => Number(row.line_no) || 0 },
        text('part_number', 'Part number', row => row.part_number),
        text('description', 'Description', row => row.description),
        { key: 'quantity', label: 'Qty', type: 'number', value: row => row.quantity, sortValue: row => Number(row.quantity) || 0 },
        text('unit', 'Unit', row => row.unit),
        money('unit_price', 'Unit price', { show: row => h.aud(row.unit_price || 0), sort: row => row.unit_price }),
        money('line_total', 'Line total ex GST', { show: row => h.aud(row.line_total || 0), sort: row => row.line_total }),
        { key: 'due', label: 'Due', type: 'date', value: row => h.date(row.due_date), sortValue: row => row.due_date || '' },
        { key: 'released', label: 'Released', type: 'number', value: row => row.released || 0, sortValue: row => Number(row.released) || 0 },
        { key: 'finished', label: 'Finished', type: 'number', value: row => row.finished || 0, sortValue: row => Number(row.finished) || 0 },
        { key: 'delivered', label: 'Delivered', type: 'number', value: row => row.delivered || 0, sortValue: row => Number(row.delivered) || 0 },
        { key: 'invoiced', label: 'Invoiced', type: 'number', value: row => row.invoiced || 0, sortValue: row => Number(row.invoiced) || 0 },
        { key: 'status', label: 'Status', type: 'status', value: row => h.status(row.status) },
        customerText('customer_number', 'Customer number', 'customer_number', h),
        customerText('customer_name', 'Customer name', 'customer_name', h),
        text('customer_po', 'Customer PO', row => row.customer_po),
        { key: 'created', label: 'Created', type: 'date', value: row => h.date(row.created_at), sortValue: row => row.created_at || '' },
      ],
    };
  }

  function purchaseSets(h) {
    return {
      collated: [
        text('number', 'PO', row => row.po_number),
        text('supplier_number', 'Supplier number', row => row.supplier_number),
        text('supplier_name', 'Supplier name', row => row.supplier),
        { key: 'status', label: 'Status', type: 'status', value: row => row.status || '' },
        { key: 'lines', label: 'Lines', type: 'number', value: row => (row.lines || []).length, sortValue: row => (row.lines || []).length },
        money('total', 'Total ex GST', { show: row => h.aud(row.total || 0), sort: row => row.total }),
        { key: 'due', label: 'Due', type: 'date', value: row => h.date(row.expected_date), sortValue: row => row.expected_date || '' },
        { key: 'created', label: 'Created', type: 'date', value: row => h.date(row.created_at), sortValue: row => row.created_at || '' },
      ],
      lines: [
        text('number', 'PO', row => row.number),
        { key: 'line_no', label: 'Line #', type: 'number', value: row => row.line_no, sortValue: row => Number(row.line_no) || 0 },
        text('part_number', 'Material code', row => row.part_number),
        text('description', 'Description', row => row.description),
        { key: 'quantity', label: 'Qty', type: 'number', value: row => row.quantity, sortValue: row => Number(row.quantity) || 0 },
        text('unit', 'Unit', row => row.unit),
        money('unit_price', 'Unit price', { show: row => h.aud(row.unit_price || 0), sort: row => row.unit_price }),
        money('line_total', 'Line total ex GST', { show: row => h.aud(row.line_total || 0), sort: row => row.line_total }),
        { key: 'due', label: 'Due', type: 'date', value: row => h.date(row.due_date), sortValue: row => row.due_date || '' },
        { key: 'status', label: 'Status', type: 'status', value: row => row.status || '' },
        text('supplier_number', 'Supplier number', row => row.supplier_number),
        text('supplier_name', 'Supplier name', row => row.supplier_name),
        { key: 'created', label: 'Created', type: 'date', value: row => h.date(row.created_at), sortValue: row => row.created_at || '' },
      ],
    };
  }

  return { quoteSets, orderSets, purchaseSets, dateColumn, when: dateColumn };
});