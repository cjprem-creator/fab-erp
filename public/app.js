let token = localStorage.getItem('token');
async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const res = await fetch('/api' + path, { ...options, headers });
  if (res.status === 401) { logout(); throw new Error('Unauthorized'); }
  return res.json();
}
async function login() {
  try {
    const data = await api('/login', { method: 'POST', body: JSON.stringify({ username: document.getElementById('username').value, password: document.getElementById('password').value }) });
    token = data.token; localStorage.setItem('token', token);
    document.getElementById('login-screen').classList.add('hidden');
    document.getElementById('app').classList.remove('hidden');
    loadDashboard();
  } catch { document.getElementById('login-error').textContent = 'Login failed'; }
}
function logout() { token = null; localStorage.removeItem('token'); document.getElementById('app').classList.add('hidden'); document.getElementById('login-screen').classList.remove('hidden'); }
function showSection(id) {
  document.querySelectorAll('.section').forEach(s => s.classList.add('hidden'));
  document.getElementById(id).classList.remove('hidden');
  if (id === 'customers') loadCustomers();
  if (id === 'quotes') loadQuotes();
  if (id === 'rates') loadRates();
  if (id === 'dashboard') loadDashboard();
  if (id === 'orders') loadOrders();
  if (id === 'invoices') loadInvoices();
  if (id === 'stock') loadStock();
  if (id === 'procurement') loadPOs();
  if (id === 'production') loadMOs();
}
async function loadDashboard() { try { const q = await api('/quotes'); const c = await api('/customers'); document.getElementById('open-quotes').textContent = q.length; document.getElementById('customer-count').textContent = c.length; } catch {} }
async function loadCustomers() { const rows = await api('/customers'); document.querySelector('#customers-table tbody').innerHTML = rows.map(c => `<tr><td>${c.name}</td><td>${c.company||''}</td><td>${c.email||''}</td><td>${c.phone||''}</td></tr>`).join('') || '<tr><td colspan="4">None</td></tr>'; }
function showAddCustomer() { document.getElementById('add-customer-form').classList.remove('hidden'); }
async function addCustomer() { await api('/customers', { method: 'POST', body: JSON.stringify({ name: document.getElementById('c-name').value, company: document.getElementById('c-company').value, email: document.getElementById('c-email').value, phone: document.getElementById('c-phone').value }) }); document.getElementById('add-customer-form').classList.add('hidden'); loadCustomers(); }
async function loadQuotes() { const rows = await api('/quotes'); document.querySelector('#quotes-table tbody').innerHTML = rows.map(q => `<tr><td>${q.quote_number}</td><td>${q.customer_name||'-'}</td><td>${q.status}</td><td>$${(q.total||0).toFixed(2)}</td></tr>`).join('') || '<tr><td colspan="4">None</td></tr>'; }
async function loadRates() { const rows = await api('/rates'); document.querySelector('#rates-table tbody').innerHTML = rows.map(r => `<tr><td>${r.name}</td><td><input type="number" value="${r.value}" id="rate-${r.id}" style="width:80px"></td><td>${r.unit}</td><td><button onclick="updateRate(${r.id})">Save</button></td></tr>`).join(''); }
async function updateRate(id) { await api('/rates/' + id, { method: 'PUT', body: JSON.stringify({ value: parseFloat(document.getElementById('rate-' + id).value) }) }); alert('Updated'); }
let quoteLines = [];
function showNewQuote() { document.getElementById('new-quote-form').classList.remove('hidden'); quoteLines = []; document.getElementById('quote-lines').innerHTML = ''; loadCustomerSelect('q-customer'); addQuoteLine(); }
function addQuoteLine() { const i = quoteLines.length; quoteLines.push({ description: '', qty: 1, unit_price: 0, total: 0 }); const d = document.createElement('div'); d.innerHTML = `<input placeholder="Desc" onchange="quoteLines[${i}].description=this.value"><input type="number" placeholder="Qty" value="1" style="width:60px" onchange="quoteLines[${i}].qty=+this.value"><input type="number" placeholder="Price" step="0.01" style="width:80px" onchange="quoteLines[${i}].unit_price=+this.value; quoteLines[${i}].total=quoteLines[${i}].qty*quoteLines[${i}].unit_price">`; document.getElementById('quote-lines').appendChild(d); }
async function saveQuote() { const items = quoteLines.filter(l => l.description); const total = items.reduce((s, l) => s + (l.total||0), 0); await api('/quotes', { method: 'POST', body: JSON.stringify({ customer_id: +document.getElementById('q-customer').value, notes: document.getElementById('q-notes').value, items, total }) }); document.getElementById('new-quote-form').classList.add('hidden'); loadQuotes(); }
async function loadCustomerSelect(id) { const c = await api('/customers'); document.getElementById(id).innerHTML = c.map(x => `<option value="${x.id}">${x.name}</option>`).join(''); }
async function loadOrders() { const rows = await api('/orders'); document.querySelector('#orders-table tbody').innerHTML = rows.map(o => `<tr><td>${o.order_number}</td><td>${o.customer_name}</td><td>${o.status}</td><td>$${(o.total||0).toFixed(2)}</td></tr>`).join('') || '<tr><td colspan="4">None</td></tr>'; }
function showAddOrder() { document.getElementById('add-order-form').classList.remove('hidden'); loadCustomerSelect('o-customer'); }
async function addOrder() { await api('/orders', { method: 'POST', body: JSON.stringify({ customer_id: +document.getElementById('o-customer').value, total: +document.getElementById('o-total').value||0, due_date: document.getElementById('o-due').value }) }); document.getElementById('add-order-form').classList.add('hidden'); loadOrders(); }
async function loadInvoices() { const rows = await api('/invoices'); document.querySelector('#invoices-table tbody').innerHTML = rows.map(i => `<tr><td>${i.invoice_number}</td><td>${i.customer_name}</td><td>${i.status}</td><td>$${(i.total||0).toFixed(2)}</td></tr>`).join('') || '<tr><td colspan="4">None</td></tr>'; }
function showAddInvoice() { document.getElementById('add-invoice-form').classList.remove('hidden'); loadCustomerSelect('i-customer'); }
async function addInvoice() { await api('/invoices', { method: 'POST', body: JSON.stringify({ customer_id: +document.getElementById('i-customer').value, total: +document.getElementById('i-total').value||0 }) }); document.getElementById('add-invoice-form').classList.add('hidden'); loadInvoices(); }
async function loadStock() { const rows = await api('/stock'); document.querySelector('#stock-table tbody').innerHTML = rows.map(s => `<tr><td>${s.name}</td><td>${s.sku||''}</td><td>${s.on_hand}</td><td>${s.location}</td></tr>`).join('') || '<tr><td colspan="4">None</td></tr>'; }
function showAddStock() { document.getElementById('add-stock-form').classList.remove('hidden'); }
async function addStock() { await api('/stock', { method: 'POST', body: JSON.stringify({ name: document.getElementById('s-name').value, sku: document.getElementById('s-sku').value, on_hand: +document.getElementById('s-qty').value||0 }) }); document.getElementById('add-stock-form').classList.add('hidden'); loadStock(); }
async function loadPOs() { const rows = await api('/purchase-orders'); document.querySelector('#po-table tbody').innerHTML = rows.map(p => `<tr><td>${p.po_number}</td><td>${p.supplier}</td><td>${p.status}</td><td>$${(p.total||0).toFixed(2)}</td></tr>`).join('') || '<tr><td colspan="4">None</td></tr>'; }
function showAddPO() { document.getElementById('add-po-form').classList.remove('hidden'); }
async function addPO() { await api('/purchase-orders', { method: 'POST', body: JSON.stringify({ supplier: document.getElementById('po-supplier').value, total: +document.getElementById('po-total').value||0 }) }); document.getElementById('add-po-form').classList.add('hidden'); loadPOs(); }
async function loadMOs() { const rows = await api('/manufacturing-orders'); document.querySelector('#mo-table tbody').innerHTML = rows.map(m => `<tr><td>${m.mo_number}</td><td>${m.product}</td><td>${m.quantity}</td><td>${m.status}</td></tr>`).join('') || '<tr><td colspan="4">None</td></tr>'; }
function showAddMO() { document.getElementById('add-mo-form').classList.remove('hidden'); }
async function addMO() { await api('/manufacturing-orders', { method: 'POST', body: JSON.stringify({ product: document.getElementById('mo-product').value, quantity: +document.getElementById('mo-qty').value||1 }) }); document.getElementById('add-mo-form').classList.add('hidden'); loadMOs(); }
if (token) { document.getElementById('login-screen').classList.add('hidden'); document.getElementById('app').classList.remove('hidden'); loadDashboard(); }
