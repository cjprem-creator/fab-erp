# Faber-X

Metal fabrication ERP. Weights are kilograms and lengths are millimetres. Quotes are built from parts and numbered GRQ190000, GRQ190001, and so on. The prefix and start are on the Rates page. Each part has a BOM and a routing, and the sell price rolls up from material, labour, subcontract and setup.

## Database

The app stores everything in PostgreSQL. Set:

```bash
DATABASE_URL=postgres://fab:fab@127.0.0.1:5432/fab
```

On Render, set `DATABASE_URL` to the Postgres **internal** connection string. SSL is turned on automatically when the host ends in `render.com`, when the URL contains `sslmode=require`, or when `PGSSL=require`. Internal Render hostnames do not use SSL. `JWT_SECRET` should be set in production; the server has a development default.

`npm start` (`node server.js`) creates the schema on startup and seeds the AP04655 example only when the database has no parts, customers, stock, quotes or orders. The admin user is `admin` / `admin123` until you change it. Build and start commands stay `npm install` and `node server.js`.

Create a Clock user and a Pickup user in Settings > Users. The shop-floor iPad signs in at `/clock` with the Clock user, then employees clock in and out with their PINs. The pickup iPad signs in at `/pickup` with the Pickup user. Those sessions stay on the device until Log out, a password change, or the user is deactivated.

### Local Postgres with Docker

```bash
docker compose up -d
export DATABASE_URL=postgres://fab:fab@127.0.0.1:5432/fab
npm install
npm start
```

That Compose file runs Postgres 17, the same major version as Render.

### Local Postgres without Docker

Install PostgreSQL 16 or 17, then:

```bash
sudo -u postgres psql -c "CREATE ROLE fab LOGIN PASSWORD 'fab' CREATEDB;"
sudo -u postgres psql -c "CREATE DATABASE fab OWNER fab;"
export DATABASE_URL=postgres://fab:fab@127.0.0.1:5432/fab
npm install
npm start
```

### Tests

Tests use a separate database and wipe it on startup:

```bash
export TEST_DATABASE_URL=postgres://fab:fab@127.0.0.1:5432/fab_test
createdb -h 127.0.0.1 -U fab fab_test   # once
npm test
```

If `TEST_DATABASE_URL` is unset, tests use `postgres://fab:fab@127.0.0.1:5432/fab_test`.

### Import an old db.json

Existing JSON on Render is throwaway. If you still have a file:

```bash
DATABASE_URL=postgres://fab:fab@127.0.0.1:5432/fab node scripts/import-json.js db.json
```

The import refuses to run when the database already has parts, customers or quotes.

### Restore a backup

An admin can download a consistent snapshot from `GET /api/admin/backup`. The file is gzipped JSON named `faberx-backup-YYYY-MM-DD-HHmm.json.gz` in Australia/Melbourne time. There is no restore button in the app.

Restore into a database that has already had the schema created (`node server.js` once, or the same migrations). A freshly migrated database still has seed rows (company settings, delivery terms, quote-number settings, and an empty Xero row). Pass `--force` to replace those. The command refuses to write when any other backed-up table already has rows, unless you pass `--force`. It does not change `schema_migrations`.

```bash
DATABASE_URL=postgres://fab:fab@127.0.0.1:5432/fab_restore node scripts/restore-backup.js aprp-backup-2026-12-17-1807.json.gz --confirm --force
```

`--confirm` is required. Without `--force`, the command only runs when the data tables are empty.

## Drawings

Drawings stay in Google Drive. A part stores the file name, a Drive URL, and the optional `G:\My Drive\...` location. Opening the link goes to Drive. There is no Drive API. DXF upload for an AP Laser estimate is parsed in memory and not stored.
