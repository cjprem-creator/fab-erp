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
  assert.match(invoice, /<h1>Tax Invoice INV03600<\/h1>/);
  assert.doesNotMatch(invoice, /<th[^>]*>#<\/th>/);
  assert.match(invoice, /1 \/ 1/);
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
  assert.match(Print.PAGE_CSS, /margin:\s*0/);
  assert.match(Print.PAGE_CSS, /font-size:\s*7pt/);
  assert.match(Print.PAGE_CSS, /font-size:\s*18pt/);
  assert.match(Print.PAGE_CSS, /font-weight:\s*400/);
  assert.match(Print.PAGE_CSS, /font-size:\s*8pt/);
  assert.match(Print.PAGE_CSS, /height:\s*40pt/);
  assert.match(Print.PAGE_CSS, /grid-template-columns:\s*30mm 1fr/);
  assert.match(Print.PAGE_CSS, /padding:\s*10mm/);
  const slices = Print.planSlices([10, 10, 10, 10], 25, 30, 15);
  assert.equal(slices[0].tail, false);
  assert.equal(slices[slices.length - 1].tail, true);
  assert.equal(slices[0].end - slices[0].start, 2);
  assert.doesNotMatch(Print.PAGE_CSS, /position:\s*fixed/);
  const page = Print.pageHtml({ title: 'Quotation GRQ190009', docNumber: 'GRQ190009', footerTerms: 'terms', footerThanks: 'thanks' });
  assert.match(page, /<title>GRQ190009<\/title>/);
  assert.doesNotMatch(page, /APRP/);
  assert.match(page, /class="doc-foot"/);
});

test('quote print rows can show part notes under the short description', () => {
  const quote = Print.documentHtml({
    title: 'Quotation GRQ190010',
    columns: [
      { key: 'part', label: 'Part #' },
      { key: 'description', label: 'Part description' },
      { key: 'qty', label: 'Quantity', align: 'right' },
    ],
    rows: [{ part: 'AP04625', description: '[PR001817] DRAINAGE METEDGE', notes: '1.6MM SS. Folded trough body.', qty: 1 }],
  });
  assert.match(quote, /\[PR001817\] DRAINAGE METEDGE/);
  assert.match(quote, /class="line-notes"/);
  assert.match(quote, /1\.6MM SS\. Folded trough body\./);
  const order = Print.documentHtml({
    title: 'Order confirmation SO03930',
    columns: [
      { key: 'part', label: 'Part #' },
      { key: 'description', label: 'Part description' },
      { key: 'qty', label: 'Quantity', align: 'right' },
    ],
    rows: [{ part: 'AP04625', description: '[PR001817] DRAINAGE METEDGE', qty: 1 }],
  });
  assert.doesNotMatch(order, /line-notes/);
  assert.doesNotMatch(order, /Folded trough/);
});

test('email uses the role address and a Gmail compose link', () => {
  const customer = {
    contact: 'Sam Buyer',
    email: 'sam@example.com',
    accounts_name: 'Ada Accounts',
    accounts_email: 'ada@example.com',
    purchasing_name: 'Pat Purchasing',
    purchasing_email: 'pat@example.com',
  };
  assert.equal(Print.recipient('quote', customer).email, 'sam@example.com');
  assert.equal(Print.recipient('order', customer).email, 'sam@example.com');
  assert.equal(Print.recipient('invoice', customer).email, 'ada@example.com');
  assert.equal(Print.recipient('docket', customer).email, 'pat@example.com');
  assert.equal(Print.recipient('invoice', Object.assign({}, customer, { accounts_email: '' })).email, 'sam@example.com');
  assert.equal(Print.recipient('po', { sales_name: 'Lee Sales', sales_email: 'lee@steel.example', email: 'office@steel.example' }).email, 'lee@steel.example');
  assert.equal(Print.recipient('po', { email: 'office@steel.example' }).email, 'office@steel.example');
  assert.equal(Print.recipient('quote', {}).email, '');
  const draft = Print.emailDraft({ kind: 'quote', number: 'GRQ190009', contactName: 'Sam Buyer', total: 'AUD 1,100.00', to: 'sam@example.com' });
  assert.equal(draft.subject, 'Quotation GRQ190009 - Aston Precision');
  assert.match(draft.body, /Hello Sam,/);
  assert.match(draft.body, /GRQ190009/);
  assert.match(draft.body, /AUD 1,100\.00/);
  assert.match(draft.body, /The PDF is attached\./);
  assert.doesNotMatch(draft.body, /Best regards/);
  assert.match(draft.url, /^https:\/\/mail\.google\.com\/mail\/\?/);
  const invoice = Print.emailDraft({ kind: 'invoice', number: 'INV03600', customerPo: 'PO-77', to: 'ada@example.com' });
  assert.equal(invoice.subject, 'Invoice INV03600 from Aston Precision PTY LTD');
  assert.equal(invoice.body, 'Aston Precision PTY LTD has sent you Invoice INV03600 (PO-77).\nWe genuinely thank you for your support!');
  const plain = Print.emailDraft({ kind: 'invoice', number: 'INV03600', customerPo: '  ', to: 'ada@example.com' });
  assert.equal(plain.body, 'Aston Precision PTY LTD has sent you Invoice INV03600.\nWe genuinely thank you for your support!');
  const docket = Print.emailDraft({
    kind: 'docket',
    number: 'DEL03500',
    contactName: 'Pat Purchasing',
    to: 'pat@example.com',
    cc: Print.docketCc('workshop', { email: 'sales@astonprecision.com' }),
  });
  assert.match(docket.url, /cc=sales%40astonprecision\.com/);
  assert.doesNotMatch(docket.body, /AUD/);
  const officeDocket = Print.emailDraft({
    kind: 'docket',
    number: 'DEL03500',
    to: 'pat@example.com',
    cc: Print.docketCc('office', { email: 'sales@astonprecision.com' }),
  });
  assert.equal(officeDocket.cc, '');
  assert.doesNotMatch(officeDocket.url, /(?:^|[?&])cc=/);
  assert.equal(Print.docketCc('admin', { email: 'sales@astonprecision.com' }), '');
  assert.equal(Print.recipient('docket', { email: 'main@yard.example', purchasing_email: '' }).email, 'main@yard.example');
  assert.equal(Print.fileName('SO03930'), 'SO03930.pdf');
  assert.equal(Print.fileName('PO-123'), 'PO-123.pdf');
});
