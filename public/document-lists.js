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
        { key: 'number', label: 'Quote', value: row => row.quote_number || '', html: row => h.recordLink('quote', row.id, row.quote_number) },
        { key: 'created', label: 'Created', type: 'date', value: row => h.date(row.created_at), sortValue: row => row.created_at || '' },
        { key: 'due', label: 'Due', type: 'date', value: row => h.date(row.valid_until), sortValue: row => row.valid_until || '' },
        customerText('customer_number', 'Customer number', 'customer_number', h),
        customerText('customer_name', 'Customer name', 'customer_name', h),
        { key: 'status', label: 'Status', type: 'status', value: row => row.status || '' },
        { key: 'order', label: 'Order', value: row => row.order_number || '', html: row => h.orderLink(row) },
        { key: 'lines', label: 'Lines', type: 'number', value: row => row.line_count || 0, sortValue: row => Number(row.line_count) || 0 },
        money('total', 'Total ex GST', { show: row => h.aud(row.total || 0), sort: row => row.total }),
      ],
      lines: [
        { key: 'number', label: 'Quote', value: row => row.number || '', html: row => h.recordLink('quote', row.id, row.number) },
        { key: 'line_no', label: 'Line #', type: 'number', value: row => row.line_no, sortValue: row => Number(row.line_no) || 0 },
        { key: 'part_number', label: 'Part number', value: row => row.part_number || '', html: row => h.partLink(row, 'part_number') },
        { key: 'description', label: 'Description', value: row => row.description || '', html: row => h.partLink(row, 'description') },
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
        { key: 'number', label: 'Order', value: row => row.order_number || '', html: row => h.recordLink('order', row.id, row.order_number) },
        { key: 'created', label: 'Created', type: 'date', value: row => h.date(row.created_at), sortValue: row => row.created_at || '' },
        { key: 'due', label: 'Due', type: 'date', value: row => h.date(row.due_date), sortValue: row => row.due_date || '' },
        text('customer_po', 'Customer PO', row => row.customer_po),
        { key: 'po_attached', label: 'PO attached', type: 'status', value: row => (row.po_files && row.po_files.length) ? 'Yes' : 'No', html: row => h.poAttached(row) },
        customerText('customer_number', 'Customer number', 'customer_number', h),
        customerText('customer_name', 'Customer name', 'customer_name', h),
        { key: 'quote', label: 'Quote', value: row => row.quote_number || '', html: row => h.quoteLink(row) },
        { key: 'production_status', label: 'Production status', type: 'status', value: row => row.production_status || '' },
        { key: 'invoice_status', label: 'Invoice status', type: 'status', value: row => row.invoice_status || '' },
        { key: 'lines', label: 'Lines', type: 'number', value: row => (row.lines || []).length, sortValue: row => (row.lines || []).length },
        money('total', 'Total ex GST', { show: row => h.aud(row.total || 0), sort: row => row.total }),
        money('yet_to_invoice', 'Yet to invoice', { show: row => h.aud(row.yet_to_invoice || 0), sort: row => row.yet_to_invoice }),
      ],
      lines: [
        { key: 'number', label: 'Order', value: row => row.number || '', html: row => h.recordLink('order', row.id, row.number) },
        { key: 'line_no', label: 'Line #', type: 'number', value: row => row.line_no, sortValue: row => Number(row.line_no) || 0 },
        { key: 'part_number', label: 'Part number', value: row => row.part_number || '', html: row => h.partLink(row, 'part_number') },
        { key: 'description', label: 'Description', value: row => row.description || '', html: row => h.partLink(row, 'description') },
        { key: 'quantity', label: 'Qty', type: 'number', value: row => row.quantity, sortValue: row => Number(row.quantity) || 0 },
        text('unit', 'Unit', row => row.unit),
        money('unit_price', 'Unit price', { show: row => h.aud(row.unit_price || 0), sort: row => row.unit_price }),
        money('line_total', 'Line total ex GST', { show: row => h.aud(row.line_total || 0), sort: row => row.line_total }),
        { key: 'due', label: 'Due', type: 'date', value: row => h.date(row.due_date), sortValue: row => row.due_date || '' },
        { key: 'released', label: 'Released', type: 'number', value: row => row.released || 0, sortValue: row => Number(row.released) || 0 },
        {
          key: 'works_orders',
          label: 'Works orders',
          value: row => (row.works_orders || []).map(wo => (wo.number || '') + (wo.status ? ' (' + (h.status ? h.status(wo.status) : wo.status) + ')' : '')).join(', '),
          html: row => {
            const list = row.works_orders || [];
            if (!list.length) return '';
            return list.map(wo => {
              const label = (wo.number || '') + (wo.status ? ' (' + (h.status ? h.status(wo.status) : wo.status) + ')' : '');
              return h.recordLink('wo', wo.id, label);
            }).join(', ');
          },
        },
        { key: 'finished', label: 'Finished', type: 'number', value: row => row.finished || 0, sortValue: row => Number(row.finished) || 0 },
        { key: 'delivered', label: 'Delivered', type: 'number', value: row => row.delivered || 0, sortValue: row => Number(row.delivered) || 0 },
        { key: 'invoiced', label: 'Invoiced', type: 'number', value: row => row.invoiced || 0, sortValue: row => Number(row.invoiced) || 0 },
        money('yet_to_invoice', 'Yet to invoice', { show: row => h.aud(row.yet_to_invoice || 0), sort: row => row.yet_to_invoice }),
        { key: 'production_status', label: 'Production status', type: 'status', value: row => row.production_status || '' },
        { key: 'invoice_status', label: 'Invoice status', type: 'status', value: row => row.invoice_status || '' },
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
        { key: 'number', label: 'PO', value: row => row.po_number || '', html: row => h.recordLink('po', row.id, row.po_number) },
        { key: 'supplier_number', label: 'Supplier number', value: row => row.supplier_number || '', html: row => h.supplierLink(row, 'supplier_number') },
        { key: 'supplier_name', label: 'Supplier name', value: row => row.supplier || '', html: row => h.supplierLink({ supplier_id: row.supplier_id, supplier: row.supplier }, 'supplier') },
        { key: 'status', label: 'Status', type: 'status', value: row => row.status || '' },
        { key: 'lines', label: 'Lines', type: 'number', value: row => (row.lines || []).length, sortValue: row => (row.lines || []).length },
        money('total', 'Total ex GST', { show: row => h.aud(row.total || 0), sort: row => row.total }),
        { key: 'due', label: 'Due', type: 'date', value: row => h.date(row.expected_date), sortValue: row => row.expected_date || '' },
        { key: 'created', label: 'Created', type: 'date', value: row => h.date(row.created_at), sortValue: row => row.created_at || '' },
      ],
      lines: [
        { key: 'number', label: 'PO', value: row => row.number || '', html: row => h.recordLink('po', row.id, row.number) },
        { key: 'line_no', label: 'Line #', type: 'number', value: row => row.line_no, sortValue: row => Number(row.line_no) || 0 },
        { key: 'part_number', label: 'Material code', value: row => row.part_number || '', html: row => h.stockLink(row, 'part_number') },
        { key: 'description', label: 'Description', value: row => row.description || '', html: row => h.stockLink(row, 'description') },
        { key: 'quantity', label: 'Qty', type: 'number', value: row => row.quantity, sortValue: row => Number(row.quantity) || 0 },
        text('unit', 'Unit', row => row.unit),
        money('unit_price', 'Unit price', { show: row => h.aud(row.unit_price || 0), sort: row => row.unit_price }),
        money('line_total', 'Line total ex GST', { show: row => h.aud(row.line_total || 0), sort: row => row.line_total }),
        { key: 'due', label: 'Due', type: 'date', value: row => h.date(row.due_date), sortValue: row => row.due_date || '' },
        { key: 'status', label: 'Status', type: 'status', value: row => row.status || '' },
        { key: 'supplier_number', label: 'Supplier number', value: row => row.supplier_number || '', html: row => h.supplierLink(row, 'supplier_number') },
        { key: 'supplier_name', label: 'Supplier name', value: row => row.supplier_name || '', html: row => h.supplierLink(row, 'supplier_name') },
        { key: 'created', label: 'Created', type: 'date', value: row => h.date(row.created_at), sortValue: row => row.created_at || '' },
      ],
    };
  }

  return { quoteSets, orderSets, purchaseSets, dateColumn, when: dateColumn };
});