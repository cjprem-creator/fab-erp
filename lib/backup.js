// Consistent JSON snapshot of every public table, and the restore helpers.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Pool } = require('pg');
const { poolConfig } = require('./persist');

function quoteIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function melbourneStamp(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Melbourne',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = type => parts.find(part => part.type === type).value;
  return get('year') + '-' + get('month') + '-' + get('day') + '-' + get('hour') + get('minute');
}

function filename(date) {
  return 'faberx-backup-' + melbourneStamp(date || new Date()) + '.json.gz';
}

function encodeValue(value) {
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return { $bytea: value.toString('base64') };
  return value === undefined ? null : value;
}

function decodeValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 && value.$bytea) {
    return Buffer.from(value.$bytea, 'base64');
  }
  return value;
}

async function listTables(client) {
  const found = await client.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `);
  return found.rows.map(row => row.table_name);
}

async function columnInfo(client, table) {
  const found = await client.query(`
    SELECT column_name, udt_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = $1
    ORDER BY ordinal_position
  `, [table]);
  return found.rows;
}

function bindValue(value, udt) {
  const decoded = decodeValue(value);
  if ((udt === 'json' || udt === 'jsonb') && decoded !== null && typeof decoded === 'object') return JSON.stringify(decoded);
  return decoded;
}

async function foreignKeys(client) {
  const found = await client.query(`
    SELECT src.relname AS table_name, att.attname AS column_name,
           dst.relname AS foreign_table, NOT att.attnotnull AS nullable
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_class dst ON dst.oid = con.confrelid
    JOIN pg_namespace nsp ON nsp.oid = src.relnamespace
    JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS cols(attnum, ord) ON true
    JOIN pg_attribute att ON att.attrelid = src.oid AND att.attnum = cols.attnum
    WHERE con.contype = 'f' AND nsp.nspname = 'public'
  `);
  return found.rows.map(row => ({
    table: row.table_name,
    column: row.column_name,
    refTable: row.foreign_table,
    nullable: row.nullable,
  }));
}

async function primaryKeys(client) {
  const found = await client.query(`
    SELECT src.relname AS table_name, att.attname AS column_name, cols.ord
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = src.relnamespace
    JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS cols(attnum, ord) ON true
    JOIN pg_attribute att ON att.attrelid = src.oid AND att.attnum = cols.attnum
    WHERE con.contype = 'p' AND nsp.nspname = 'public'
    ORDER BY src.relname, cols.ord
  `);
  const keys = new Map();
  found.rows.forEach(row => {
    if (!keys.has(row.table_name)) keys.set(row.table_name, []);
    keys.get(row.table_name).push(row.column_name);
  });
  return keys;
}

function insertOrder(tableNames, foreignKeys) {
  const names = new Set(tableNames.filter(name => name !== 'schema_migrations'));
  const deps = new Map();
  names.forEach(name => deps.set(name, new Set()));
  const deferred = [];
  foreignKeys.forEach(fk => {
    if (!names.has(fk.table) || !names.has(fk.refTable)) return;
    if (fk.table === fk.refTable || fk.nullable) {
      deferred.push(fk);
      return;
    }
    deps.get(fk.table).add(fk.refTable);
  });
  const ordered = [];
  const pending = new Set(names);
  while (pending.size) {
    const ready = [...pending].filter(name => [...deps.get(name)].every(dep => !pending.has(dep)));
    if (!ready.length) {
      const name = [...pending][0];
      const dep = [...deps.get(name)].find(item => pending.has(item));
      deps.get(name).delete(dep);
      const fk = foreignKeys.find(item => item.table === name && item.refTable === dep && !item.nullable);
      if (fk) deferred.push(fk);
      continue;
    }
    ready.sort();
    ready.forEach(name => {
      ordered.push(name);
      pending.delete(name);
    });
  }
  return { ordered, deferred };
}

async function readSnapshot(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const tables = await listTables(client);
    const version = await client.query(`
      SELECT version FROM schema_migrations
      ORDER BY applied_at DESC, version DESC
      LIMIT 1
    `);
    const snapshot = {
      format: 'aprp-backup',
      format_version: 1,
      created_at: new Date().toISOString(),
      schema_version: version.rows[0] ? version.rows[0].version : '',
      tables: {},
      counts: {},
    };
    for (const name of tables) {
      const columns = (await columnInfo(client, name)).map(column => column.column_name);
      const selected = columns.map(quoteIdent).join(', ');
      const data = await client.query('SELECT ' + selected + ' FROM ' + quoteIdent(name));
      const rows = data.rows.map(row => columns.map(column => encodeValue(row[column])));
      snapshot.tables[name] = { columns, rows };
      snapshot.counts[name] = rows.length;
    }
    await client.query('COMMIT');
    return snapshot;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (rollbackErr) { /* already closed */ }
    throw err;
  } finally {
    client.release();
  }
}

function gzipSnapshot(snapshot) {
  return zlib.gzipSync(Buffer.from(JSON.stringify(snapshot)));
}

function gunzipSnapshot(buffer) {
  const json = zlib.gunzipSync(buffer).toString('utf8');
  const snapshot = JSON.parse(json);
  if (!snapshot || snapshot.format !== 'aprp-backup' || snapshot.format_version !== 1) {
    throw new Error('This file is not a Faber-X backup');
  }
  return snapshot;
}

async function tablesWithRows(client, names) {
  const filled = [];
  for (const name of names) {
    if (name === 'schema_migrations') continue;
    const count = await client.query('SELECT count(*)::int AS n FROM ' + quoteIdent(name));
    if (count.rows[0].n > 0) filled.push(name);
  }
  return filled;
}

async function resetSequences(client) {
  const found = await client.query(`
    SELECT nsp.nspname AS schema, tbl.relname AS table_name, att.attname AS column_name, seq.relname AS sequence_name
    FROM pg_class seq
    JOIN pg_depend dep ON dep.objid = seq.oid AND dep.deptype IN ('a', 'i')
    JOIN pg_class tbl ON tbl.oid = dep.refobjid
    JOIN pg_namespace nsp ON nsp.oid = tbl.relnamespace
    JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = dep.refobjsubid
    WHERE seq.relkind = 'S' AND nsp.nspname = 'public'
  `);
  for (const row of found.rows) {
    const max = await client.query('SELECT MAX(' + quoteIdent(row.column_name) + ') AS max FROM ' + quoteIdent(row.table_name));
    const has = max.rows[0].max != null;
    const value = has ? Number(max.rows[0].max) : 1;
    await client.query('SELECT setval($1::regclass, $2, $3)', [row.schema + '.' + row.sequence_name, value, has]);
  }
}

async function insertRows(client, table, columns, rows, types) {
  if (!rows.length) return;
  const width = columns.length;
  const chunk = Math.max(1, Math.floor(5000 / width));
  for (let start = 0; start < rows.length; start += chunk) {
    const slice = rows.slice(start, start + chunk);
    const values = [];
    const groups = slice.map((row, index) => {
      const offset = index * width;
      row.forEach((value, column) => values.push(bindValue(value, types[column])));
      return '(' + columns.map((_, column) => '$' + (offset + column + 1)).join(', ') + ')';
    });
    await client.query(
      'INSERT INTO ' + quoteIdent(table) + ' (' + columns.map(quoteIdent).join(', ') + ') VALUES ' + groups.join(', '),
      values
    );
  }
}

async function restoreSnapshot(pool, snapshot, options) {
  const force = !!(options && options.force);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const applied = await client.query('SELECT version FROM schema_migrations');
    const have = new Set(applied.rows.map(row => row.version));
    if (snapshot.schema_version && !have.has(snapshot.schema_version)) {
      throw new Error('Migrate this database first. It does not have ' + snapshot.schema_version);
    }
    const names = Object.keys(snapshot.tables).filter(name => name !== 'schema_migrations');
    const filled = await tablesWithRows(client, names);
    if (filled.length && !force) {
      const err = new Error('Refusing to restore. These tables already have rows: ' + filled.join(', ') + '. Pass --force to replace them.');
      err.code = 'NOT_EMPTY';
      throw err;
    }
    if (force && names.length) {
      await client.query('TRUNCATE ' + names.map(quoteIdent).join(', ') + ' RESTART IDENTITY CASCADE');
    }
    const fks = await foreignKeys(client);
    const keys = await primaryKeys(client);
    const plan = insertOrder(names, fks);
    const deferredByTable = new Map();
    plan.deferred.forEach(fk => {
      if (!deferredByTable.has(fk.table)) deferredByTable.set(fk.table, []);
      deferredByTable.get(fk.table).push(fk.column);
    });
    for (const name of plan.ordered) {
      const table = snapshot.tables[name];
      if (!table) continue;
      const info = await columnInfo(client, name);
      const types = new Map(info.map(column => [column.column_name, column.udt_name]));
      const skip = new Set(deferredByTable.get(name) || []);
      const columns = table.columns.filter(column => !skip.has(column));
      const indexes = columns.map(column => table.columns.indexOf(column));
      const rows = table.rows.map(row => indexes.map(index => row[index]));
      await insertRows(client, name, columns, rows, columns.map(column => types.get(column)));
    }
    for (const fk of plan.deferred) {
      const table = snapshot.tables[fk.table];
      if (!table) continue;
      const pk = keys.get(fk.table) || [];
      if (!pk.length) continue;
      const info = await columnInfo(client, fk.table);
      const types = new Map(info.map(column => [column.column_name, column.udt_name]));
      const valueIndex = table.columns.indexOf(fk.column);
      const pkIndex = pk.map(column => table.columns.indexOf(column));
      for (const row of table.rows) {
        const value = bindValue(row[valueIndex], types.get(fk.column));
        if (value == null) continue;
        const where = pk.map((column, index) => quoteIdent(column) + ' = $' + (index + 2)).join(' AND ');
        await client.query(
          'UPDATE ' + quoteIdent(fk.table) + ' SET ' + quoteIdent(fk.column) + ' = $1 WHERE ' + where,
          [value].concat(pkIndex.map(index => bindValue(row[index], types.get(pk[index]))))
        );
      }
    }
    await resetSequences(client);
    await client.query(fs.readFileSync(path.join(__dirname, 'sql', '030_short_part_names.sql'), 'utf8'));
    await client.query(fs.readFileSync(path.join(__dirname, 'sql', '031_pickup.sql'), 'utf8'));
    await client.query('COMMIT');
    return { tables: names.length };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (rollbackErr) { /* already closed */ }
    throw err;
  } finally {
    client.release();
  }
}

function poolFor(connectionString) {
  return new Pool(poolConfig(connectionString));
}

module.exports = {
  quoteIdent,
  melbourneStamp,
  filename,
  readSnapshot,
  gzipSnapshot,
  gunzipSnapshot,
  restoreSnapshot,
  poolFor,
};
