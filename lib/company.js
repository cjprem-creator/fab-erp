const COMPANY_DEFAULTS = {
  name: 'Aston Precision PTY LTD',
  address: '5/82-84 Melverton Drive, Hallam 3803',
  phone: '03 7050 9010',
  website: 'www.astonprecision.com',
  email: 'sales@astonprecision.com',
  abn: '96 650 608 834',
  payment_details: 'PLEASE NOTE THE NEW BANK ACCOUNT DETAILS\nAston Precision PTY LTD\nBSB 802919 Account 5868479',
  payment_note: 'Please remember to include the invoice number as the payment reference when making your payment. Once the payment is processed, kindly notify us via email so we can promptly confirm your order.',
  trading_terms: 'For the trading terms of Aston Precision PTY LTD visit www.astonprecision.com/trading-terms',
  footer_thanks: 'We genuinely appreciate your continued support! From Aston Team.',
};

const COMPANY_KEYS = Object.keys(COMPANY_DEFAULTS);

function companyFromSettings(rows) {
  const stored = {};
  (rows || []).forEach(row => {
    if (!row || !row.key) return;
    stored[row.key] = row.value == null ? '' : String(row.value);
  });
  const company = {};
  COMPANY_KEYS.forEach(key => {
    company[key] = Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : COMPANY_DEFAULTS[key];
  });
  return company;
}

function companyRows(company) {
  const source = company || {};
  return COMPANY_KEYS.map(key => ({
    key,
    value: source[key] != null ? String(source[key]) : COMPANY_DEFAULTS[key],
  }));
}

function applyCompanyUpdate(company, body) {
  const next = companyFromSettings(COMPANY_KEYS.map(key => ({
    key,
    value: company && company[key] != null ? company[key] : undefined,
  })).filter(row => row.value !== undefined));
  const incoming = body || {};
  COMPANY_KEYS.forEach(key => {
    if (incoming[key] != null) next[key] = String(incoming[key]);
  });
  return next;
}

module.exports = {
  COMPANY_DEFAULTS,
  COMPANY_KEYS,
  companyFromSettings,
  companyRows,
  applyCompanyUpdate,
};
