import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pool } from './db';

async function migrate() {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL before running the migration.');
  const sql = await readFile(resolve(__dirname, '../../database/migrations/004_automated_monitoring.sql'), 'utf8');
  await pool.query(sql);
  console.log('Automated monitoring migration applied.');
}

migrate().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
