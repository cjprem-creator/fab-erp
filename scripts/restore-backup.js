// Restore a Faber-X backup into a database that has already been migrated.
// Usage: DATABASE_URL=... node scripts/restore-backup.js <file.json.gz> --confirm [--force]
const fs = require('fs');
const backup = require('../lib/backup');

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function main() {
  const args = process.argv.slice(2);
  const confirm = args.includes('--confirm');
  const force = args.includes('--force');
  const file = args.find(arg => !arg.startsWith('--'));
  if (!file || !confirm) {
    fail('Usage: DATABASE_URL=... node scripts/restore-backup.js <file> --confirm [--force]');
  }
  if (!process.env.DATABASE_URL) fail('DATABASE_URL is required');
  const raw = fs.readFileSync(file);
  const snapshot = backup.gunzipSnapshot(raw);
  const pool = backup.poolFor(process.env.DATABASE_URL);
  try {
    const result = await backup.restoreSnapshot(pool, snapshot, { force });
    console.log('Restored ' + result.tables + ' tables from ' + file);
  } catch (err) {
    fail(err.message || String(err));
  } finally {
    await pool.end();
  }
}

main();
