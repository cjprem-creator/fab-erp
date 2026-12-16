let token = localStorage.getItem('token');
const CUSTOMER_FIELDS = ['name', 'contact', 'company', 'email', 'phone', 'address'];

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function customerOptionLabel(customer) {
  const name = customer.name || 'Unnamed';
  if (customer.company && customer.company !== name) return name + ' (' + customer.company + ')';
  return name;
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  const res = await fetch('/api' + path, { ...options, headers });
  let data = {};
  try { data = await res.json(); } catch { data = {}; }
  if (res.status === 401) { logout(); throw new Error(data.error || 'Unauthorized'); }
  if (!res.ok) {
    const err = new Error(data.error || 'Request failed');
    err.fields = data.fields || {};
    err.status = res.status;
    throw err;
  }
  return data;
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
async function loadCustomers() {
  const rows = await api('/customers');
  document.querySelector('#customers-table tbody').innerHTML = rows.map(c => `<tr><td>${esc(c.name)}</td><td>${esc(c.contact)}</td><td>${esc(c.company)}</td><td>${esc(c.email)}</td><td>${esc(c.phone)}</td><td>${esc(c.address)}</td></tr>`).join('') || '<tr><td colspan="6">None</td></tr>';
}
function showAddCustomer() {
  const form = document.getElementById('add-customer-form');
  const wasHidden = form.classList.contains('hidden');
  form.classList.remove('hidden');
  if (wasHidden) applyCustomerErrors('c', {}, '');
  document.getElementById('c-name').focus();
}
async function addCustomer() {
  const button = document.querySelector('#add-customer-form button');
  if (button) button.disabled = true;
  try {
    const created = await submitNewCustomer('c');
    if (!created) return;
    clearCustomerForm('c');
    document.getElementById('add-customer-form').classList.add('hidden');
    await loadCustomers();
  } finally {
    if (button) button.disabled = false;
  }
}
async function loadQuotes() { const rows = await api('/quotes'); document.querySelector('#quotes-table tbody').innerHTML = rows.map(q => `<tr><td>${esc(q.quote_number)}</td><td>${esc(q.customer_name||'-')}</td><td>${esc(q.status)}</td><td>$${(q.total||0).toFixed(2)}</td></tr>`).join('') || '<tr><td colspan="4">None</td></tr>'; }
async function loadRates() { const rows = await api('/rates'); document.querySelector('#rates-table tbody').innerHTML = rows.map(r => `<tr><td>${r.name}</td><td><input type="number" value="${r.value}" id="rate-${r.id}" style="width:80px"></td><td>${r.unit}</td><td><button onclick="updateRate(${r.id})">Save</button></td></tr>`).join(''); }
async function updateRate(id) { await api('/rates/' + id, { method: 'PUT', body: JSON.stringify({ value: parseFloat(document.getElementById('rate-' + id).value) }) }); alert('Updated'); }
let quoteLines = [];
function showNewQuote() { document.getElementById('new-quote-form').classList.remove('hidden'); document.getElementById('q-notes').value = ''; quoteLines = []; document.getElementById('quote-lines').innerHTML = ''; loadCustomerSelect('q-customer'); addQuoteLine(); }
function addQuoteLine() { const i = quoteLines.length; quoteLines.push({ description: '', qty: 1, unit_price: 0, total: 0 }); const d = document.createElement('div'); d.innerHTML = `<input placeholder="Desc" onchange="quoteLines[${i}].description=this.value"><input type="number" placeholder="Qty" value="1" style="width:60px" onchange="quoteLines[${i}].qty=+this.value"><input type="number" placeholder="Price" step="0.01" style="width:80px" onchange="quoteLines[${i}].unit_price=+this.value; quoteLines[${i}].total=quoteLines[${i}].qty*quoteLines[${i}].unit_price">`; document.getElementById('quote-lines').appendChild(d); }
function syncQuoteLinesFromDom() {
  document.querySelectorAll('#quote-lines > div').forEach((row, i) => {
    if (!quoteLines[i]) return;
    const inputs = row.querySelectorAll('input');
    quoteLines[i].description = inputs[0] ? inputs[0].value : '';
    quoteLines[i].qty = inputs[1] ? +inputs[1].value : 0;
    quoteLines[i].unit_price = inputs[2] ? +inputs[2].value : 0;
    quoteLines[i].total = quoteLines[i].qty * quoteLines[i].unit_price;
  });
}
async function saveQuote() {
  syncQuoteLinesFromDom();
  const items = quoteLines.filter(l => l.description);
  const total = items.reduce((s, l) => s + (l.total || 0), 0);
  await api('/quotes', { method: 'POST', body: JSON.stringify({ customer_id: +document.getElementById('q-customer').value, notes: document.getElementById('q-notes').value, items, total }) });
  document.getElementById('new-quote-form').classList.add('hidden');
  loadQuotes();
}
const customerSelectRequests = {};
async function loadCustomerSelect(id, selectedId) {
  const requestId = (customerSelectRequests[id] || 0) + 1;
  customerSelectRequests[id] = requestId;
  const customers = await api('/customers');
  if (customerSelectRequests[id] !== requestId) return customers;
  const select = document.getElementById(id);
  if (!select) return customers;
  select.innerHTML = customers.map(c => `<option value="${esc(c.id)}">${esc(customerOptionLabel(c))}</option>`).join('');
  if (selectedId != null && [...select.options].some(option => option.value === String(selectedId))) {
    select.value = String(selectedId);
  }
  return customers;
}

function readCustomerFields(prefix) {
  const data = {};
  CUSTOMER_FIELDS.forEach((key) => {
    const input = document.getElementById(prefix + '-' + key);
    data[key] = input ? input.value : '';
  });
  return normalizeCustomer(data);
}

function applyCustomerErrors(prefix, fields, formMessage) {
  CUSTOMER_FIELDS.forEach((key) => {
    const message = fields[key] || '';
    const err = document.getElementById(prefix + '-' + key + '-error');
    if (err) err.textContent = message;
    const input = document.getElementById(prefix + '-' + key);
    if (input) input.classList.toggle('invalid', !!message);
  });
  const formErr = document.getElementById(prefix + '-form-error');
  if (formErr) formErr.textContent = formMessage || '';
}

function clearCustomerForm(prefix) {
  CUSTOMER_FIELDS.forEach((key) => {
    const input = document.getElementById(prefix + '-' + key);
    if (input) input.value = '';
  });
  applyCustomerErrors(prefix, {}, '');
}

async function submitNewCustomer(prefix) {
  const data = readCustomerFields(prefix);
  const fields = customerFieldErrors(data);
  if (Object.keys(fields).length) {
    applyCustomerErrors(prefix, fields, 'Please fix the highlighted fields.');
    return null;
  }
  applyCustomerErrors(prefix, {}, '');
  try {
    return await api('/customers', { method: 'POST', body: JSON.stringify(data) });
  } catch (err) {
    const fieldErrors = err.fields || {};
    const summary = Object.keys(fieldErrors).length ? 'Please fix the highlighted fields.' : (err.message || 'Could not save customer');
    applyCustomerErrors(prefix, fieldErrors, summary);
    return null;
  }
}

let customerModalSelectId = 'q-customer';

function openAddCustomerModal(selectId) {
  customerModalSelectId = selectId || 'q-customer';
  clearCustomerForm('qc');
  document.getElementById('customer-modal').classList.remove('hidden');
  document.getElementById('qc-name').focus();
}

function closeCustomerModal() {
  document.getElementById('customer-modal').classList.add('hidden');
}

let customerModalSaving = false;
async function saveCustomerFromModal() {
  if (customerModalSaving) return;
  customerModalSaving = true;
  const button = document.getElementById('qc-save');
  if (button) button.disabled = true;
  try {
    const created = await submitNewCustomer('qc');
    if (!created) return;
    const select = document.getElementById(customerModalSelectId);
    try {
      await loadCustomerSelect(customerModalSelectId, created.id);
    } catch {
      if (select) select.add(new Option(customerOptionLabel(created), String(created.id), true, true));
    }
    closeCustomerModal();
  } finally {
    customerModalSaving = false;
    if (button) button.disabled = false;
  }
}

document.addEventListener('keydown', (event) => {
  const modal = document.getElementById('customer-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  if (event.key === 'Escape') closeCustomerModal();
  if (event.key === 'Enter' && event.target.closest && event.target.closest('#customer-modal') && event.target.tagName === 'INPUT') {
    event.preventDefault();
    saveCustomerFromModal();
  }
});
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
