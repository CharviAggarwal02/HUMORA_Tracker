import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pool } from './db';

async function migrateAuth() {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL in backend/.env before running the migration.');

  const client = await pool.connect();
  try {
    const { rows: [schema] } = await client.query(`
      SELECT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('users') AND attname = 'workspace_roles' AND NOT attisdropped
      ) AS roles, to_regclass('auth_sessions') IS NOT NULL AS sessions,
      to_regclass('users') IS NOT NULL AS users
    `);
    if (!schema.users) throw new Error('The configured database has no users table. Apply database/schema.sql for a fresh database.');
    if (schema.roles !== schema.sessions) throw new Error('The configured database has a partial auth schema. Inspect it before applying the migration.');
    if (!schema.roles) {
      const sql = await readFile(resolve(__dirname, '../../database/migrations/001_workspace_auth.sql'), 'utf8');
      await client.query(sql);
    }
    const managedAccounts = await readFile(resolve(__dirname, '../../database/migrations/005_managed_accounts.sql'), 'utf8');
    await client.query(managedAccounts);
    console.log('Auth migrations applied.');
  } finally {
    client.release();
  }
}

migrateAuth().catch((error: Error & { code?: string }) => {
  console.error(`Auth migration failed${error.code ? ` (${error.code})` : ''}. ${error.message}`);
  process.exitCode = 1;
}).finally(() => pool.end());
