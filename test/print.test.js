const test = require('node:test');
const assert = require('node:assert/strict');
const Print = require('../public/print.js');
const { companyFromSettings, applyCompanyUpdate, COMPANY_DEFAULTS } = require('../lib/company');

test('company settings keep seeded vendor details unless a field is edited', () => {
  const seeded = companyFromSettings([
    { key: 'name', value: 'Aston Precision PTY LTD' },
    { key: 'abn', value: '' },
  ]);
  assert.equal(seeded.name, 'Aston Precision PTY LTD');
  assert.equal(seeded.abn, '');
  assert.match(seeded.address, /Melverton Drive/);
  assert.match(seeded.payment_details, /BSB 802919/);
  assert.match(seeded.footer_thanks, /Aston Team/);
  const edited = applyCompanyUpdate(seeded, { phone: '03 1111 2222' });
  assert.equal(edited.phone, '03 1111 2222');
  assert.equal(edited.address, seeded.address);
  assert.equal(COMPANY_DEFAULTS.email, 'sales@astonprecision.com');
});

test('the shared print uses the quotation layout for every document', () => {
  const invoice = Print.documentHtml({
    title: 'Tax Invoice INV03600',
    logo: '/img/aston-logo.png',
    left: [{ label: 'Customer', value: 'Acme' }, { label: 'Order', value: 'SO03930' }],
    right: [{ label: 'Vendor', value: 'Aston Precision PTY LTD' }, { label: 'Payment details', value: 'BSB 802919 Account 5868479' }],
    columns: [
      { key: 'part', label: 'Part #' },
      { key: 'description', label: 'Part description' },
      { key: 'delivery', label: 'Delivery date' },
      { key: 'qty', label: 'Quantity', align: 'right' },
      { key: 'price', label: 'Price per UoM', align: 'right', money: true },
      { key: 'total', label: 'Subtotal', align: 'right', money: true },
    ],
    rows: [
      { heading: 'Prototype order' },
      { part: 'AP04655', description: 'Line one\nsecond line', delivery: '17/12/2026', qty: 1, price: 2630, total: 2630 },
    ],
    totals: [{ label: 'Total including tax', amount: 'AUD 2,893.00', bold: true }],
    footerTerms: 'visit www.astonprecision.com/trading-terms',
    footerThanks: 'From Aston Team.',
  });
  assert.match(invoice, /Tax Invoice INV03600/);
  assert.match(invoice, /src="\/img\/aston-logo.png"/);
  assert.match(invoice, /Part #/);
  assert.match(invoice, /Part description/);
  assert.match(invoice, /AUD 2,630\.00/);
  assert.match(invoice, /Prototype order/);
  assert.match(invoice, /BSB 802919/);
  assert.match(invoice, /From Aston Team/);
  assert.doesNotMatch(invoice, /ASTONPRECISION/);

  const docket = Print.documentHtml({
    title: 'Delivery docket DEL03500',
    columns: [
      { key: 'part', label: 'Part #' },
      { key: 'description', label: 'Part description' },
      { key: 'ordered', label: 'Ordered' },
      { key: 'delivered', label: 'Delivered' },
      { key: 'unit', label: 'Unit' },
    ],
    rows: [{ part: 'AP04655', description: 'Plate', ordered: 2, delivered: 2, unit: 'pcs' }],
    signatures: true,
  });
  assert.match(docket, /Delivery docket DEL03500/);
  assert.match(docket, /Received by \(name\)/);
  assert.doesNotMatch(docket, /Price per UoM/);
  assert.match(Print.money(1750), /^AUD 1,750\.00$/);
});
