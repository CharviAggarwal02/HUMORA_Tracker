const { Client } = require('pg');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
require('dotenv').config({path:resolve(__dirname,'../.env')});

async function clearLocal() {
  const url = new URL(process.env.DATABASE_URL);
  if (process.env.NODE_ENV === 'production' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname)
      || url.pathname !== '/humora_tracker' || url.search || !['postgres:','postgresql:'].includes(url.protocol)) {
    throw new Error('This command only clears the local humora_tracker development database.');
  }
  const client = new Client({connectionString:url.href,connectionTimeoutMillis:5000});
  client.on('notice', notice => console.log(notice.message));
  await client.connect();
  try {
    await client.query('BEGIN');
    const {rows:[target]} = await client.query("SELECT current_database() AS db,inet_server_addr() AS host");
    if(target.db!=='humora_tracker' || !['127.0.0.1','::1','::ffff:127.0.0.1'].includes(target.host)) {
      throw new Error('Unexpected database target.');
    }
    await client.query(readFileSync(resolve(__dirname,'../../database/clear-local.sql'),'utf8'));
    await client.query('COMMIT');
    console.log('HUMORA cleared. 1 admin, 0 other users, 0 projects, 0 tasks. Workspace settings retained. Sign in again.');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { await client.end(); }
}
clearLocal().catch(error=>{console.error('Database reset failed.',error.code || '',error.message,error.detail || '',error.hint || '');process.exitCode=1;});
