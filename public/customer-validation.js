// Shared by the CRM customer form, the quote "Add customer" modal, and POST /api/customers.
function normalizeCustomer(body) {
  const source = body && typeof body === 'object' ? body : {};
  const trim = (value) => String(value == null ? '' : value).trim();
  return {
    name: trim(source.name),
    contact: trim(source.contact),
    company: trim(source.company),
    email: trim(source.email),
    phone: trim(source.phone),
    address: trim(source.address),
    notes: trim(source.notes),
    drive_url: trim(source.drive_url),
    drive_path: trim(source.drive_path)
  };
}

function customerFieldErrors(data) {
  const fields = {};
  if (!data.name) fields.name = 'Name is required';
  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) {
    fields.email = 'Enter a valid email';
  }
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

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { normalizeCustomer, customerFieldErrors };
}
