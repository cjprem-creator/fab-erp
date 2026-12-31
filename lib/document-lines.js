const records = require('./records');
const fulfilment = require('./fulfilment');

function customerOf(data, id) {
  return (data.customers || []).find(row => row.id === id) || null;
}

function supplierOf(data, id) {
  return (data.suppliers || []).find(row => row.id === id) || null;
}

function quoteLineRows(data) {
  const rows = [];
  (data.quotes || []).forEach(quote => {
    const customer = customerOf(data, quote.customer_id);
    const items = (data.quote_items || []).filter(row => row.quote_id === quote.id);
    items.forEach((item, index) => {
      const part = (data.parts || []).find(row => row.id === item.part_id);
      rows.push({
        id: quote.id,
        line_id: item.id,
        line_no: index + 1,
        number: quote.quote_number || '',
        part_id: item.part_id || null,
        part_number: part ? (part.number || '') : '',
        description: part ? (part.name || '') : '',
        quantity: item.quantity,
        unit: 'pcs',
        unit_price: item.unit_price,
        line_total: item.total,
        due_date: quote.valid_until || '',
        status: quote.status || '',
        customer_id: quote.customer_id || null,
        customer_number: customer ? (customer.number || '') : '',
        customer_name: customer ? (customer.name || '') : '',
        customer_po: quote.reference || '',
        created_at: quote.created_at || '',
      });
    });
  });
  return rows;
}

function orderLineRows(data) {
  const rows = [];
  (data.orders || []).forEach(order => {
    const presented = fulfilment.decorateOrder(data, records.presentOrder(data, order));
    (presented.lines || []).forEach((line, index) => {
      rows.push({
        id: order.id,
        line_id: line.id,
        line_no: index + 1,
        number: presented.order_number || '',
        part_id: line.part_id || null,
        part_number: line.part_number || '',
        description: (function () {
          const part = (data.parts || []).find(row => row.id === line.part_id);
          return part ? (part.name || '') : (line.part_name || '');
        })(),
        quantity: line.quantity,
        unit: 'pcs',
        unit_price: line.unit_price,
        line_total: line.line_total,
        due_date: line.due_date || presented.due_date || '',
        status: presented.status || '',
        production_status: line.production_status || presented.production_status || '',
        invoice_status: line.invoice_status || presented.invoice_status || '',
        yet_to_invoice: line.yet_to_invoice,
        customer_id: order.customer_id || null,
        customer_number: presented.customer_number || '',
        customer_name: presented.customer_name || '',
        customer_po: presented.customer_po || '',
        quote_id: presented.quote_id || order.quote_id || null,
        quote_number: presented.quote_number || '',
        po_files: presented.po_files || [],
        created_at: presented.created_at || '',
        released: line.released || 0,
        finished: line.finished || 0,
        delivered: line.delivered || 0,
        invoiced: line.invoiced || 0,
        works_orders: line.works_orders || [],
      });
    });
  });
  return rows;
}

function purchaseLineRows(data) {
  const rows = [];
  (data.purchase_orders || []).forEach(order => {
    const supplier = supplierOf(data, order.supplier_id);
    (order.lines || []).forEach((line, index) => {
      const stock = (data.stock || []).find(row => row.id === line.stock_id);
      rows.push({
        id: order.id,
        line_id: line.id,
        line_no: index + 1,
        number: order.po_number || '',
        stock_id: line.stock_id || null,
        supplier_id: order.supplier_id || null,
        part_number: line.sku || '',
        description: line.name || '',
        quantity: line.quantity,
        unit: stock ? (stock.unit || '') : '',
        unit_price: line.unit_price,
        line_total: line.line_total,
        due_date: line.expected_date || order.expected_date || '',
        status: order.status || '',
        supplier_number: supplier ? (supplier.number || '') : '',
        supplier_name: supplier ? (supplier.name || '') : (order.supplier || ''),
        created_at: order.created_at || '',
      });
    });
  });
  return rows;
}

const LIST_MODULES = ['quotes', 'orders', 'purchase-orders'];

function listModesOf(user) {
  const stored = user && user.list_modes && typeof user.list_modes === 'object' && !Array.isArray(user.list_modes) ? user.list_modes : {};
  const modes = {};
  LIST_MODULES.forEach(name => { modes[name] = stored[name] === 'lines' ? 'lines' : 'collated'; });
  return modes;
}

function applyListMode(user, moduleName, mode) {
  if (!LIST_MODULES.includes(moduleName)) {
    const error = new Error('Unknown list');
    error.status = 400;
    throw error;
  }
  if (mode !== 'lines' && mode !== 'collated') {
    const error = new Error('Choose Collated or By line item');
    error.status = 400;
    throw error;
  }
  const current = listModesOf(user);
  current[moduleName] = mode;
  user.list_modes = current;
  return current;
}

module.exports = {
  quoteLineRows,
  orderLineRows,
  purchaseLineRows,
  LIST_MODULES,
  listModesOf,
  applyListMode,
};
