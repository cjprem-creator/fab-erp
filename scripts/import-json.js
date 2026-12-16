// One-off import of a throwaway lowdb db.json into Postgres.
// Usage: DATABASE_URL=postgres://fab:fab@127.0.0.1:5432/fab node scripts/import-json.js [db.json]
const fs = require('fs');
const path = require('path');
const records = require('../lib/records');
const store = require('../lib/persist');

function mapFiles(part) {
  part.files = (part.files || []).map(file => ({
    id: file.id,
    name: file.name || '',
    drive_url: file.drive_url || '',
    created_at: file.created_at,
  }));
  return part;
}

async function main() {
  const file = path.resolve(process.argv[2] || path.join(__dirname, '..', 'db.json'));
  if (!process.env.DATABASE_URL) {
    console.error('Set DATABASE_URL to the Postgres database that should receive the import.');
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  records.ensureShape(raw);
  (raw.parts || []).forEach(mapFiles);
  (raw.customers || []).forEach(customer => {
    if (customer.contact == null) customer.contact = '';
  });
  await store.migrate();
  const existing = await store.loadState();
  if (existing.parts.length || existing.customers.length || existing.quotes.length) {
    console.error('Refusing to import into a database that already has parts, customers, or quotes.');
    process.exit(1);
  }
  await store.saveDirect(raw);
  await store.applyCustomersSuppliers();
  console.log('Imported ' + file);
  console.log('Parts: ' + (raw.parts || []).length + ', customers: ' + (raw.customers || []).length + ', quotes: ' + (raw.quotes || []).length);
  await store.getPool().end();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
