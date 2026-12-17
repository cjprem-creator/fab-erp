const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = 'test-secret';
delete process.env.XERO_TOKEN_KEY;

const xero = require('../lib/xero');

function response(status, body, headers) {
  return {
    status,
    headers: { get: name => (headers && headers[String(name).toLowerCase()]) || null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function mockIo(handlers, now) {
  const calls = [];
  const io = xero.createIo({
    now: now || (() => Date.parse('2026-12-17T00:00:00Z')),
    sleep: async () => {},
    fetch: async (url, options) => {
      const call = {
        url: String(url),
        method: (options && options.method) || 'GET',
        body: options && options.body,
        headers: options && options.headers,
      };
      calls.push(call);
      const handler = handlers.find(item => call.url.includes(item.match) && (!item.method || item.method === call.method));
      if (!handler) return response(500, { Message: 'unexpected ' + call.method + ' ' + call.url });
      const body = typeof handler.body === 'function' ? handler.body(call) : handler.body;
      return response(handler.status || 200, body, handler.headers);
    },
  });
  return { io, calls };
}

function connected() {
  const settings = xero.blankSettings();
  settings.mode = 'custom';
  settings.client_id = 'client-id';
  settings.client_secret_enc = xero.encrypt('super-secret-value');
  settings.tenant_id = 'tenant-1';
  settings.tenant_name = 'Aston Precision';
  settings.sales_account = '200';
  settings.tax_type = 'OUTPUT';
  settings.auto_send = true;
  settings.access_token_enc = xero.encrypt('access-token-value');
  settings.access_expires_at = '2026-12-17T02:00:00.000Z';
  settings.refresh_token_enc = xero.encrypt('refresh-token-value');
  settings.refresh_expires_at = '2027-02-15T00:00:00.000Z';
  return settings;
}

const invoice = {
  id: 4,
  invoice_number: 'INV03600',
  customer_po: 'PO-77',
  invoice_date: '2026-12-17',
  due_date: '2027-01-16',
  discount_pct: 10,
  lines: [{ part_number: 'AP04655', part_name: 'Bracket', quantity: 2, unit_price: 175 }],
};

const customer = {
  number: 'CN00043',
  name: 'Acme',
  email: 'main@acme.test',
  accounts_email: 'accounts@acme.test',
  address: '12 Long Street\nHallam',
};

test('the Xero settings view never returns the secret or tokens', () => {
  const settings = connected();
  const kept = xero.applySettings(settings, { client_id: 'client-id', client_secret: '' });
  assert.equal(kept.client_secret_enc, settings.client_secret_enc);
  const replaced = xero.applySettings(settings, { client_secret: 'new-secret-value', sales_account: '200' });
  assert.equal(xero.decrypt(replaced.client_secret_enc), 'new-secret-value');
  const view = xero.publicView(replaced);
  const dumped = JSON.stringify(view);
  assert.equal(view.secret_set, true);
  assert.equal(view.client_id, 'client-id');
  assert.equal(view.redirect_uri, 'https://app.astonprecision.com/api/xero/callback');
  const previous = process.env.PUBLIC_BASE_URL;
  process.env.PUBLIC_BASE_URL = 'https://preview.example.com/';
  try {
    const overridden = xero.publicView(replaced);
    assert.equal(overridden.redirect_uri, 'https://preview.example.com/api/xero/callback');
    const url = xero.authorizeUrl({ client_id: 'client-id' }, 'state-1');
    assert.equal(new URL(url).searchParams.get('redirect_uri'), 'https://preview.example.com/api/xero/callback');
  } finally {
    if (previous == null) delete process.env.PUBLIC_BASE_URL;
    else process.env.PUBLIC_BASE_URL = previous;
  }
  assert.equal(dumped.includes('super-secret-value'), false);
  assert.equal(dumped.includes('new-secret-value'), false);
  assert.equal(dumped.includes('access-token-value'), false);
  assert.equal(dumped.includes('refresh-token-value'), false);
  assert.equal(Object.hasOwn(view, 'client_secret'), false);
  assert.equal(Object.hasOwn(view, 'client_secret_enc'), false);
  assert.equal(Object.hasOwn(view, 'access_token_enc'), false);
  assert.equal(Object.hasOwn(view, 'refresh_token_enc'), false);
  assert.equal(Object.hasOwn(view, 'oauth_state'), false);
});

test('a contact is matched by customer number, then exact name, then created', async () => {
  const byNumber = mockIo([
    { match: 'AccountNumber', body: { Contacts: [{ ContactID: 'c-number', Name: 'Different' }] } },
    { match: '/Invoices', method: 'POST', body: { Invoices: [{ InvoiceID: 'x1', Status: 'DRAFT' }] } },
  ]);
  const numbered = await xero.pushInvoice(byNumber.io, connected(), invoice, customer);
  assert.equal(numbered.xero_contact_id, 'c-number');
  assert.equal(byNumber.calls.some(call => call.url.includes('Name')), false);

  const byName = mockIo([
    { match: 'AccountNumber', body: { Contacts: [] } },
    { match: 'Name', body: { Contacts: [{ ContactID: 'c-other', Name: 'Acme Extra' }, { ContactID: 'c-name', Name: 'Acme' }] } },
    { match: '/Invoices', method: 'POST', body: { Invoices: [{ InvoiceID: 'x2', Status: 'DRAFT' }] } },
  ]);
  const named = await xero.pushInvoice(byName.io, connected(), invoice, customer);
  assert.equal(named.xero_contact_id, 'c-name');
  assert.equal(byName.calls.some(call => call.method === 'POST' && call.url.includes('/Contacts')), false);

  const created = mockIo([
    { match: 'AccountNumber', body: { Contacts: [] } },
    { match: 'Name', body: { Contacts: [] } },
    { match: '/Contacts', method: 'POST', body: { Contacts: [{ ContactID: 'c-new', Name: 'Acme' }] } },
    { match: '/Invoices', method: 'POST', body: { Invoices: [{ InvoiceID: 'x3', Status: 'DRAFT' }] } },
  ]);
  const made = await xero.pushInvoice(created.io, connected(), invoice, customer);
  assert.equal(made.xero_contact_id, 'c-new');
  const contactCall = created.calls.find(call => call.method === 'POST' && call.url.includes('/Contacts'));
  const contact = JSON.parse(contactCall.body).Contacts[0];
  assert.equal(contact.AccountNumber, 'CN00043');
  assert.equal(contact.Name, 'Acme');
  assert.equal(contact.EmailAddress, 'accounts@acme.test');
  assert.equal(contact.Addresses[0].AddressLine1, '12 Long Street');
});

test('a new invoice is posted as an AUD draft and a Xero draft is updated in place', async () => {
  const created = mockIo([
    { match: 'AccountNumber', body: { Contacts: [{ ContactID: 'c1', Name: 'Acme' }] } },
    { match: '/Invoices', method: 'POST', body: { Invoices: [{ InvoiceID: 'inv-1', Status: 'DRAFT' }] } },
  ]);
  const result = await xero.pushInvoice(created.io, connected(), invoice, customer);
  assert.equal(result.xero_status, 'DRAFT');
  assert.equal(result.xero_invoice_id, 'inv-1');
  const posted = JSON.parse(created.calls.find(call => call.method === 'POST').body).Invoices[0];
  assert.equal(posted.Type, 'ACCREC');
  assert.equal(posted.Status, 'DRAFT');
  assert.equal(posted.InvoiceNumber, 'INV03600');
  assert.equal(posted.Reference, 'PO-77');
  assert.equal(posted.CurrencyCode, 'AUD');
  assert.equal(posted.LineAmountTypes, 'Exclusive');
  assert.equal(posted.Date, '2026-12-17');
  assert.equal(posted.DueDate, '2027-01-16');
  assert.equal(posted.LineItems[0].Description, 'AP04655 - Bracket');
  assert.equal(posted.LineItems[0].Quantity, 2);
  assert.equal(posted.LineItems[0].UnitAmount, 175);
  assert.equal(posted.LineItems[0].AccountCode, '200');
  assert.equal(posted.LineItems[0].TaxType, 'OUTPUT');
  assert.equal(posted.LineItems[0].DiscountRate, 10);
  assert.equal(JSON.stringify(posted).includes('super-secret-value'), false);

  const updated = mockIo([
    { match: '/Invoices/inv-1', body: { Invoices: [{ InvoiceID: 'inv-1', Status: 'DRAFT' }] } },
    { match: '/Invoices', method: 'POST', body: { Invoices: [{ InvoiceID: 'inv-1', Status: 'DRAFT' }] } },
  ]);
  const again = Object.assign({}, invoice, { xero_invoice_id: 'inv-1' });
  const saved = await xero.pushInvoice(updated.io, connected(), again, Object.assign({ xero_contact_id: 'c1' }, customer));
  assert.equal(saved.blocked, false);
  const body = JSON.parse(updated.calls.find(call => call.method === 'POST').body).Invoices[0];
  assert.equal(body.InvoiceID, 'inv-1');
  assert.equal(body.Status, 'DRAFT');
  assert.equal(updated.calls.some(call => call.url.includes('/Contacts')), false);
});

test('an approved Xero invoice is not overwritten', async () => {
  const io = mockIo([
    { match: '/Invoices/inv-9', body: { Invoices: [{ InvoiceID: 'inv-9', Status: 'AUTHORISED' }] } },
    { match: '/Invoices', method: 'POST', body: { Invoices: [{ InvoiceID: 'should-not', Status: 'DRAFT' }] } },
  ]);
  const result = await xero.pushInvoice(io.io, connected(), Object.assign({}, invoice, { xero_invoice_id: 'inv-9' }), customer);
  assert.equal(result.blocked, true);
  assert.equal(result.xero_status, 'AUTHORISED');
  assert.equal(result.last_error, 'Approved in Xero - edits not sent');
  assert.equal(io.calls.some(call => call.method === 'POST'), false);
});

test('payment sync marks a Xero paid invoice paid and leaves drafts alone', async () => {
  const settings = connected();
  settings.last_payment_sync_at = '2026-12-01T00:00:00.000Z';
  const { io, calls } = mockIo([
    { match: '/Invoices?where=', body: { Invoices: [
      { InvoiceID: 'aaa', InvoiceNumber: 'INV03600', Status: 'PAID', FullyPaidOnDate: '/Date(1765929600000+0000)/' },
      { InvoiceID: 'bbb', InvoiceNumber: 'INV03601', Status: 'AUTHORISED' },
    ] } },
    { match: '/Payments?where=', body: { Payments: [
      { PaymentID: 'pay-1', Status: 'AUTHORISED', Date: '2026-12-17', Invoice: { InvoiceID: 'aaa' } },
    ] } },
  ]);
  const remote = await xero.syncPayments(io, settings);
  assert.equal(calls[0].url.includes('/Invoices'), true);
  assert.equal(calls[1].url.includes('/Payments'), true);
  assert.equal(calls.some(call => call.url.includes('BankTransactions')), false);
  assert.equal(calls[0].url.includes('Type'), true);
  assert.equal(calls[0].url.includes('UpdatedDateUTC'), true);
  assert.equal(settings.last_payment_sync_at, '2026-12-17T00:00:00.000Z');
  const invoices = [
    { id: 1, invoice_number: 'INV03600', xero_invoice_id: 'aaa', status: 'draft', xero_status: 'DRAFT', paid_at: '' },
    { id: 2, invoice_number: 'INV03601', xero_invoice_id: 'bbb', status: 'draft', xero_status: 'DRAFT', paid_at: '' },
    { id: 3, invoice_number: 'INV03602', xero_invoice_id: 'ccc', status: 'draft', xero_status: 'DRAFT', paid_at: '' },
  ];
  const paid = xero.applyRemoteInvoices(invoices, remote, () => Date.parse('2026-12-17T00:00:00Z'));
  assert.deepEqual(paid, [1]);
  assert.equal(invoices[0].status, 'paid');
  assert.equal(invoices[0].xero_status, 'PAID');
  assert.equal(invoices[0].paid_at, xero.parsePaidDate('/Date(1765929600000+0000)/'));
  assert.equal(invoices[1].status, 'draft');
  assert.equal(invoices[1].xero_status, 'AUTHORISED');
  assert.equal(invoices[2].status, 'draft');
  assert.equal(invoices[2].xero_status, 'DRAFT');
  const bills = [{ id: 9, supplier_invoice_number: 'SUP-44', xero_bill_id: 'bill-1', status: 'draft', total: 110, amount_paid: 0 }];
  const remoteBills = remote.concat([{ InvoiceID: 'bill-1', Type: 'ACCPAY', InvoiceNumber: 'SUP-44', Status: 'PAID', AmountPaid: 110, FullyPaidOnDate: '2026-12-17' }]);
  const paidBills = xero.applyRemoteBills(bills, remoteBills, () => Date.parse('2026-12-17T00:00:00Z'));
  assert.deepEqual(paidBills, [9]);
  assert.equal(bills[0].status, 'paid');
  assert.equal(bills[0].amount_paid, 110);
});

test('a supplier bill is an ACCPAY draft and the supplier invoice number is the Xero reference', async () => {
  const settings = connected();
  settings.accounts = [{ code: '310', name: 'MATERIAL COST', type: 'DIRECTCOSTS' }];
  settings.purchases_account = '';
  settings.purchases_tax_type = '';
  assert.equal(xero.defaultPurchasesAccount(settings.accounts), '310');
  assert.equal(xero.defaultPurchasesAccount([{ code: '300', name: 'Purchases' }]), '300');
  settings.purchases_account = '310';
  settings.purchases_tax_type = 'INPUT';
  const bill = {
    supplier_invoice_number: 'INV-8841',
    number: 'BIL00001',
    invoice_date: '2026-12-17',
    due_date: '2027-01-16',
    lines: [
      { sku: 'SHT-1', name: 'Zinc sheet', quantity: 2, unit_price: 40 },
      { sku: 'NEW-9', name: 'Custom bracket', quantity: 1, unit_price: 15 },
    ],
  };
  const supplier = { number: 'V00007', name: 'Steel Co', email: 'ap@steel.test', xero_contact_id: 'sup-1' };
  const sent = mockIo([
    { match: '/Items', body: { Items: [{ Code: 'SHT-1', Name: 'Zinc sheet' }] } },
    { match: '/Invoices', method: 'POST', body: { Invoices: [{ InvoiceID: 'bill-9', Status: 'DRAFT' }] } },
  ]);
  const result = await xero.pushBill(sent.io, settings, bill, supplier);
  assert.equal(result.xero_status, 'DRAFT');
  assert.equal(result.xero_bill_id, 'bill-9');
  assert.equal(result.xero_contact_id, 'sup-1');
  const posted = JSON.parse(sent.calls.find(call => call.method === 'POST').body).Invoices[0];
  assert.equal(posted.Type, 'ACCPAY');
  assert.equal(posted.Status, 'DRAFT');
  assert.equal(posted.InvoiceNumber, 'INV-8841');
  assert.equal(posted.Reference, undefined);
  assert.equal(posted.CurrencyCode, 'AUD');
  assert.equal(posted.LineAmountTypes, 'Exclusive');
  assert.equal(posted.LineItems[0].ItemCode, 'SHT-1');
  assert.equal(posted.LineItems[0].Description, 'SHT-1 Zinc sheet');
  assert.equal(posted.LineItems[0].Quantity, 2);
  assert.equal(posted.LineItems[0].UnitAmount, 40);
  assert.equal(posted.LineItems[0].AccountCode, '310');
  assert.equal(posted.LineItems[0].TaxType, 'INPUT');
  assert.equal(posted.LineItems[1].ItemCode, undefined);
  assert.equal(posted.LineItems[1].Description, 'NEW-9 Custom bracket');
  assert.equal(JSON.stringify(posted).includes('BIL00001'), false);
  await assert.rejects(() => xero.pushBill(sent.io, settings, { supplier_invoice_number: '  ', lines: [] }, supplier), /supplier invoice number/);
});

test('a 401 insufficient_scope asks to reconnect for the new permissions', async () => {
  const settings = connected();
  settings.access_expires_at = '2026-12-16T00:00:00.000Z';
  const io = xero.createIo({
    now: () => Date.parse('2026-12-17T00:00:00Z'),
    sleep: async () => {},
    fetch: async () => response(401, { error: 'insufficient_scope' }, { 'www-authenticate': 'Bearer error="insufficient_scope"' }),
  });
  await assert.rejects(() => xero.prepareAccess(io, settings), /Reconnect to Xero to update permissions/);
  assert.equal(settings.needs_reconnect, true);
  assert.equal(settings.last_error, 'Reconnect to Xero to update permissions');
  assert.equal(xero.SCOPES, 'offline_access accounting.invoices accounting.payments.read accounting.contacts accounting.settings.read');
  assert.equal(xero.SCOPES.includes('accounting.transactions'), false);
  assert.equal(xero.CUSTOM_SCOPES.includes('offline_access'), false);
  assert.equal(xero.CUSTOM_SCOPES.includes('accounting.invoices'), true);
  assert.equal(xero.CUSTOM_SCOPES.includes('accounting.payments.read'), true);
});

test('a refresh token older than 60 days asks for reconnect without calling Xero', async () => {
  const settings = connected();
  settings.mode = 'standard';
  settings.refresh_expires_at = '2026-12-16T00:00:00.000Z';
  let called = false;
  const io = xero.createIo({
    now: () => Date.parse('2026-12-17T00:00:00Z'),
    sleep: async () => {},
    fetch: async () => { called = true; return response(500, {}); },
  });
  await assert.rejects(() => xero.prepareAccess(io, settings), /Reconnect/);
  assert.equal(called, false);
  assert.equal(settings.needs_reconnect, true);
  const view = xero.publicView(settings);
  assert.equal(view.needs_reconnect, true);
  assert.equal(view.connected, false);
  assert.equal(JSON.stringify(view).includes('refresh-token-value'), false);
});

test('the first standard connection turns auto-send on and stores a 60 day refresh', async () => {
  const settings = xero.blankSettings();
  settings.mode = 'standard';
  settings.client_id = 'client-id';
  settings.client_secret_enc = xero.encrypt('super-secret-value');
  const { io } = mockIo([
    { match: 'connect/token', body: { access_token: 'access-token-value', refresh_token: 'refresh-token-value', expires_in: 1800 } },
    { match: 'api.xero.com/connections', body: [{ tenantId: 'tenant-1', tenantName: 'Aston Precision' }] },
    { match: '/Accounts', body: { Accounts: [{ Code: '200', Name: 'Sales', Status: 'ACTIVE', Type: 'REVENUE' }] } },
    { match: '/TaxRates', body: { TaxRates: [{ TaxType: 'OUTPUT', Name: 'GST on Income', Status: 'ACTIVE' }] } },
  ]);
  await xero.exchangeCode(io, settings, 'auth-code');
  assert.equal(settings.auto_send, true);
  assert.equal(settings.tenant_name, 'Aston Precision');
  assert.equal(settings.needs_reconnect, false);
  assert.equal(xero.decrypt(settings.refresh_token_enc), 'refresh-token-value');
  assert.equal(settings.refresh_expires_at, '2027-02-15T00:00:00.000Z');
  const view = xero.publicView(settings);
  assert.equal(JSON.stringify(view).includes('super-secret-value'), false);
  assert.equal(JSON.stringify(view).includes('refresh-token-value'), false);
});

test('auto-send queues a new invoice, edits resync a draft, and an approval is not sent', () => {
  const settings = connected();
  const fresh = { id: 8, xero_status: '', xero_invoice_id: '' };
  assert.equal(xero.markForSync(settings, fresh, false), 8);
  assert.equal(fresh.xero_status, 'PENDING');

  const draft = { id: 9, xero_status: 'DRAFT', xero_invoice_id: 'inv-1', last_error: '' };
  settings.auto_send = false;
  assert.equal(xero.markForSync(settings, draft, false), 9);
  assert.equal(draft.xero_status, 'PENDING');

  const approved = { id: 10, xero_status: 'AUTHORISED', xero_invoice_id: 'inv-2', last_error: '' };
  assert.equal(xero.markForSync(settings, approved, false), null);
  assert.equal(approved.last_error, 'Approved in Xero - edits not sent');
  assert.equal(approved.xero_status, 'AUTHORISED');

  const offline = xero.blankSettings();
  offline.auto_send = true;
  const waiting = { id: 11, xero_status: '', xero_invoice_id: '' };
  assert.equal(xero.markForSync(offline, waiting, false), null);
  assert.equal(waiting.last_error, 'Xero is not connected');
});

test('Xero rate limits retry and then wait for a free slot', async () => {
  let tries = 0;
  const io = xero.createIo({
    now: () => Date.parse('2026-12-17T00:00:00Z'),
    sleep: async () => {},
    fetch: async () => {
      tries += 1;
      if (tries === 1) return response(429, {}, { 'retry-after': '1' });
      return response(200, { access_token: 'access-token-value', expires_in: 1800 });
    },
  });
  const settings = connected();
  settings.access_expires_at = '2026-12-16T00:00:00.000Z';
  const token = await xero.prepareAccess(io, settings);
  assert.equal(token, 'access-token-value');
  assert.equal(tries, 2);

  let clock = 0;
  const waits = [];
  const limiter = xero.createLimiter(2, 1000, () => clock, async ms => { waits.push(ms); clock += ms; });
  await limiter.take();
  await limiter.take();
  await limiter.take();
  assert.ok(waits[0] >= 1000);
});
