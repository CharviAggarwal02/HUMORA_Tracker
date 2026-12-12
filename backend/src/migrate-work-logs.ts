import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pool } from './db';

async function migrate() {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL in backend/.env.');
  const sql = await readFile(resolve(__dirname,'../../database/migrations/002_daily_work_logs.sql'),'utf8');
  await pool.query(sql);
  await pool.query('SELECT id,task_id,user_id,work_date,minutes,note,created_at FROM task_work_logs LIMIT 0');
  console.log('Work log table and columns verified.');
}
migrate().catch(error=>{
  console.error('Work log setup failed.',error.code,error.message);
  process.exitCode=1;
}).finally(()=>pool.end());
