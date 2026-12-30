// Server-side roles. Admin sees everything. Office runs the commercial documents.
// Workshop sees the floor: parts, works orders and delivery dockets, without money.
const MONEY_KEYS = new Set([
  'unit_price', 'unit_cost', 'price', 'cost', 'total', 'line_total', 'subtotal', 'gst',
  'margin_pct', 'markup_pct', 'hourly_rate', 'net_cost', 'bom_cost', 'routing_cost',
  'fixed_cost', 'variable_cost', 'other_fixed_cost', 'other_variable_cost', 'piece_payment',
  'selling_prices', 'discount_pct', 'discount_amount', 'cost_breakdown', 'payment_details', 'payment_note',
  'material', 'labour', 'subcontract', 'setup', 'live', 'suppliers',
]);

const ROLE_LABELS = { admin: 'Admin', office: 'Office', workshop: 'Workshop' };

function roleLabel(role) {
  return ROLE_LABELS[role] || role || '';
}

function stripWorkshop(value) {
  if (Array.isArray(value)) return value.map(stripWorkshop);
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  const out = {};
  Object.keys(value).forEach(key => {
    if (MONEY_KEYS.has(key)) return;
    out[key] = stripWorkshop(value[key]);
  });
  return out;
}

function allowed(role, method, path) {
  if (role === 'admin') return true;
  const p = String(path || '').split('?')[0];
  if (p === '/api/me' || p === '/api/me/password' || p === '/api/login' || p === '/api/dashboard') return true;
  if (p === '/api/list-modes' || p.startsWith('/api/saved-views') || p === '/api/refs') return true;
  if (p === '/api/print/pdf') return true;
  if (p === '/api/delivery-terms') return method === 'GET';
  if (p === '/api/company') return method === 'GET';
  if (p.startsWith('/api/users') || p.startsWith('/api/company') || p.startsWith('/api/xero') || p.startsWith('/api/admin') || p.startsWith('/api/document-numbers') || p.startsWith('/api/google-drive') || p.startsWith('/api/pickup/devices')) return false;
  if (p.startsWith('/api/attendance') || p.startsWith('/api/employees')) return false;
  if (p.startsWith('/api/supplier-bills')) return role === 'office';
  if (p.startsWith('/api/settings/')) return false;
  if (p.startsWith('/api/rates')) return role === 'office' && method === 'GET';
  if (p.startsWith('/api/manufacturing-orders')) return role === 'office';
  if (p.startsWith('/api/workstation-groups') || p.startsWith('/api/product-groups')) {
    return method === 'GET' || role === 'office';
  }
  if (role === 'office') return true;
  if (method === 'GET' && (p.startsWith('/api/parts') || p.startsWith('/api/boms') || p.startsWith('/api/routings') || p.startsWith('/api/stock') || p.startsWith('/api/product-groups') || p.startsWith('/api/workstation-groups'))) return true;
  if (p.startsWith('/api/works-orders')) return method === 'GET' || method === 'PUT' || method === 'POST';
  if (p.startsWith('/api/delivery-dockets') && (method === 'GET' || method === 'POST')) return true;
  if (method === 'POST' && /^\/api\/orders\/\d+\/delivery-dockets$/.test(p)) return true;
  if (method === 'GET' && (p === '/api/orders' || p === '/api/orders/lines')) return true;
  if (method === 'GET' && (p === '/api/purchase-orders' || p === '/api/purchase-orders/lines')) return true;
  if (method === 'GET' && /^\/api\/purchase-orders\/\d+$/.test(p)) return true;
  if ((method === 'GET' || method === 'POST') && /^\/api\/purchase-orders\/\d+\/receipts$/.test(p)) return true;
  if (method === 'GET' && /^\/api\/goods-receipts\/\d+$/.test(p)) return true;
  if (method === 'GET' && /^\/api\/orders\/\d+$/.test(p)) return true;
  return false;
}

module.exports = { MONEY_KEYS, ROLE_LABELS, roleLabel, stripWorkshop, allowed };
