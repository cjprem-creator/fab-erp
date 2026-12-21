// Shared by the CRM customer form, the quote "Add customer" modal, and POST /api/customers.
const CUSTOMER_TEXT_FIELDS = [
  'status', 'abn', 'contact_started', 'next_contact', 'account_manager', 'web', 'shipping_address', 'b2b_portal',
  'billing_first_name', 'billing_last_name', 'billing_company', 'billing_line1', 'billing_line2',
  'billing_city', 'billing_state', 'billing_postal_code', 'billing_country', 'billing_phone',
  'shipping_first_name', 'shipping_last_name', 'shipping_company', 'shipping_line1', 'shipping_line2',
  'shipping_city', 'shipping_state', 'shipping_postal_code', 'shipping_country', 'shipping_phone',
];
const CUSTOMER_NUMBER_FIELDS = ['trade_credit_limit', 'available_credit', 'tax_rate', 'default_discount', 'unallocated_prepayments'];

function normalizeCustomer(body) {
  const source = body && typeof body === 'object' ? body : {};
  const trim = (value) => String(value == null ? '' : value).trim();
  const data = {
    number: trim(source.number),
    name: trim(source.name),
    contact: trim(source.contact),
    company: trim(source.company),
    email: trim(source.email),
    phone: trim(source.phone),
    address: trim(source.address),
    notes: trim(source.notes),
    accounts_name: trim(source.accounts_name),
    accounts_email: trim(source.accounts_email),
    purchasing_name: trim(source.purchasing_name),
    purchasing_email: trim(source.purchasing_email),
    sales_name: trim(source.sales_name),
    sales_email: trim(source.sales_email),
    drive_url: trim(source.drive_url),
    drive_path: trim(source.drive_path)
  };
  CUSTOMER_TEXT_FIELDS.forEach(key => { data[key] = trim(source[key]); });
  CUSTOMER_NUMBER_FIELDS.forEach(key => {
    const raw = trim(source[key]);
    data[key] = raw === '' ? '' : raw;
  });
  return data;
}

function customerNumberError(number, existingNumber) {
  const value = String(number == null ? '' : number).trim();
  if (!value) return 'Customer number is required';
  const unchanged = existingNumber && value.toLowerCase() === String(existingNumber).trim().toLowerCase();
  if (!unchanged && !/^CN\d{5}$/i.test(value)) return 'Customer number must be CN followed by 5 digits';
  return '';
}

function storedCustomerNumber(number) {
  const value = String(number == null ? '' : number).trim();
  return /^CN\d{5}$/i.test(value) ? value.toUpperCase() : value;
}

function customerFieldErrors(data) {
  const fields = {};
  if (!data.name) fields.name = 'Name is required';
  ['email', 'accounts_email', 'purchasing_email', 'sales_email'].forEach(key => {
    if (data[key] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data[key])) fields[key] = 'Enter a valid email';
  });
  if (data.phone) {
    const digits = data.phone.replace(/\D/g, '');
    if (digits.length < 6 || digits.length > 15 || /[a-z]/i.test(data.phone)) {
      fields.phone = 'Enter a valid phone number';
    }
  }
  if (data.drive_url && !/^https?:\/\//i.test(data.drive_url)) {
    fields.drive_url = 'Enter a Google Drive link starting with http:// or https://';
  }
  return fields;
}

function googleDriveDocError(url) {
  const value = String(url == null ? '' : url).trim();
  if (!value) return 'A Google Drive link is required';
  let parsed;
  try { parsed = new URL(value); } catch (err) { return 'Enter an https link to Google Drive or Google Docs'; }
  if (parsed.protocol !== 'https:') return 'Enter an https link to Google Drive or Google Docs';
  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  if (host !== 'drive.google.com' && host !== 'docs.google.com') {
    return 'Enter an https link to Google Drive or Google Docs';
  }
  return '';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { normalizeCustomer, customerFieldErrors, customerNumberError, storedCustomerNumber, googleDriveDocError, CUSTOMER_TEXT_FIELDS, CUSTOMER_NUMBER_FIELDS };
}
