const COMPANY_DEFAULTS = {
  name: 'Aston Precision PTY LTD',
  trading_name: 'Aston Precision',
  address: '5/82-84 Melverton Drive, Hallam 3803',
  phone: '03 7050 9010',
  website: 'www.astonprecision.com',
  email: 'sales@astonprecision.com',
  abn: '96 650 608 834',
  payment_details: 'PLEASE NOTE THE NEW BANK ACCOUNT DETAILS\nAston Precision PTY LTD\nBSB 802919 Account 5868479',
  payment_note: 'Please remember to include the invoice number as the payment reference when making your payment. Once the payment is processed, kindly notify us via email so we can promptly confirm your order.',
  trading_terms: 'For the trading terms of Aston Precision PTY LTD visit www.astonprecision.com/trading-terms',
  footer_thanks: 'We genuinely appreciate your continued support! From Aston Team.',
  po_delivery_note: [
    'Note the due date, and if you cannot deliver on the specified date, please contact us asap.',
    '',
    'All deliveries to-',
    'Tubes and Sections - Factory 5.',
    'Plates and Sheets - Factory 2.',
    'Load on passenger side and reverse into the driveway.',
    'Please note we take deliveries, between 6:30AM and 2:30 PM Monday to Thursday and until 12:00 PM on Fridays.',
    '',
    'We genuinely thank you for your continued support!',
  ].join('\n'),
};

const COMPANY_KEYS = Object.keys(COMPANY_DEFAULTS);
const DEFAULT_LOGO = '/img/aston-logo.png';
const DEFAULT_LOGO_LIGHT = '/img/aston-logo-light.png';
const LOGO_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

let cachedCompany = null;
let cachedLogo = undefined;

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

function cloneCompany(company) {
  return Object.assign({}, company || COMPANY_DEFAULTS);
}

function rememberCompany(company) {
  cachedCompany = companyFromSettings(companyRows(company || COMPANY_DEFAULTS));
  return cloneCompany(cachedCompany);
}

function invalidateCompanyCache() {
  cachedCompany = null;
  cachedLogo = undefined;
}

function logoStamp(logo) {
  if (!logo || !logo.updated_at) return '';
  const date = logo.updated_at instanceof Date ? logo.updated_at : new Date(logo.updated_at);
  return Number.isNaN(date.getTime()) ? '' : String(date.getTime());
}

function logoUrls(logo) {
  const stamp = logoStamp(logo);
  if (logo && logo.bytes) {
    const suffix = stamp ? ('?v=' + stamp) : '';
    return {
      has_logo: true,
      logo_url: '/company-logo' + suffix,
      logo_light_url: '/company-logo' + suffix,
    };
  }
  return {
    has_logo: false,
    logo_url: DEFAULT_LOGO,
    logo_light_url: DEFAULT_LOGO_LIGHT,
  };
}

function withLogoUrls(company, logo) {
  return Object.assign(cloneCompany(company), logoUrls(logo));
}

function brandingView(company, logo) {
  const row = company || COMPANY_DEFAULTS;
  return Object.assign({
    name: row.name || COMPANY_DEFAULTS.name,
    trading_name: row.trading_name || COMPANY_DEFAULTS.trading_name,
  }, logoUrls(logo));
}

async function readCompany(query) {
  if (cachedCompany) return cloneCompany(cachedCompany);
  try {
    const found = await query('SELECT key, value FROM company_settings ORDER BY key');
    cachedCompany = companyFromSettings(found && found.rows);
  } catch (err) {
    cachedCompany = cloneCompany(COMPANY_DEFAULTS);
  }
  return cloneCompany(cachedCompany);
}

async function readLogo(query) {
  if (cachedLogo !== undefined) return cachedLogo;
  try {
    const found = await query("SELECT mime, bytes, updated_at FROM company_assets WHERE kind = 'logo'");
    cachedLogo = found && found.rows[0] ? found.rows[0] : null;
  } catch (err) {
    cachedLogo = null;
  }
  return cachedLogo;
}

function allowedLogoMime(mime) {
  return LOGO_MIMES.has(String(mime || '').toLowerCase());
}

async function saveLogo(query, file) {
  const mime = String((file && file.mimetype) || '').toLowerCase();
  const bytes = file && file.buffer;
  if (!bytes || !bytes.length) {
    const err = new Error('Choose a logo image to upload.');
    err.status = 400;
    throw err;
  }
  if (!allowedLogoMime(mime)) {
    const err = new Error('Logo must be a PNG, JPEG, WebP or GIF image.');
    err.status = 400;
    throw err;
  }
  await query(
    `INSERT INTO company_assets (kind, mime, bytes, updated_at)
     VALUES ('logo', $1, $2, now())
     ON CONFLICT (kind) DO UPDATE SET mime = EXCLUDED.mime, bytes = EXCLUDED.bytes, updated_at = now()`,
    [mime, bytes]
  );
  cachedLogo = undefined;
  return readLogo(query);
}

module.exports = {
  COMPANY_DEFAULTS,
  COMPANY_KEYS,
  DEFAULT_LOGO,
  DEFAULT_LOGO_LIGHT,
  companyFromSettings,
  companyRows,
  applyCompanyUpdate,
  rememberCompany,
  invalidateCompanyCache,
  logoUrls,
  withLogoUrls,
  brandingView,
  readCompany,
  readLogo,
  saveLogo,
  allowedLogoMime,
};
