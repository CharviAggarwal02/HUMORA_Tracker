const { randomBytes, scryptSync } = require('node:crypto');
const { Client } = require('pg');
const { createInterface } = require('node:readline/promises');
const { resolve } = require('node:path');
require('dotenv').config({path:resolve(__dirname,'../.env')});

async function bootstrap(client,email,password) {
  await client.query('BEGIN');
  try {
    await client.query('SELECT id FROM tracker_workspace FOR UPDATE');
    const existing = await client.query("SELECT 1 FROM users WHERE 'admin'=ANY(workspace_roles)");
    if(existing.rowCount) throw Error('This workspace already has an admin. No roles changed.');
    let user;
    if (password !== undefined) {
      if (password.length < 8 || password.length > 1024) throw Error('Use an admin password of 8 to 1024 characters.');
      const salt = randomBytes(16).toString('hex');
      const hash = scryptSync(password,salt,64).toString('hex');
      const {rows} = await client.query(
        `INSERT INTO users(full_name,email,password_hash,workspace_roles)
         SELECT 'Workspace Admin',lower($1),$2,ARRAY['admin']
         WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(email)=lower($1))
         ON CONFLICT(email) DO NOTHING RETURNING id,email`,[email,`scrypt:${salt}:${hash}`]);
      if (!rows.length) throw Error('An account with that email already exists.');
      user = rows[0];
    } else {
      const {rows} = await client.query(`SELECT id,email,workspace_roles FROM users u
        WHERE lower(email)=lower($1) AND password_hash IS NOT NULL AND access_granted AND NOT disabled AND EXISTS (
          SELECT 1 FROM auth_sessions s WHERE s.user_id=u.id AND s.expires_at>now()
          AND s.token_hash ~ '^[0-9a-f]{64}$'
        ) FOR UPDATE`,[email]);
      if(rows.length!==1) throw Error('No unique signed-in account matches that email.');
      user = rows[0];
      await client.query("UPDATE users SET workspace_roles=ARRAY['admin'] WHERE id=$1",[user.id]);
    }
    const audit=await client.query(`INSERT INTO activity_logs
      (workspace_id,entity_type,entity_id,action,previous_values,new_values,correlation_id)
      SELECT id,'user',$1,'roles_changed',$2,$3,gen_random_uuid() FROM tracker_workspace`,
      [user.id,JSON.stringify({roles:user.workspace_roles ?? []}),JSON.stringify({roles:['admin']})]);
    if(audit.rowCount!==1) throw Error('Workspace verification failed.');
    await client.query('COMMIT');
    return user.email;
  } catch(error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  const url=new URL(process.env.DATABASE_URL);
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if(password === undefined && (process.env.NODE_ENV==='production' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    || url.pathname!=='/humora_tracker' || url.search)) throw Error('Only the local humora_tracker database is supported.');
  const terminal=createInterface({input:process.stdin,output:process.stdout});
  let email;
  try { email=(await terminal.question(password === undefined ? 'Email you signed in with: ' : 'New admin email: ')).trim(); }
  finally { terminal.close(); }
  if(email.length > 255 || !/^\S+@\S+\.\S+$/.test(email)) throw Error('Enter a valid email.');
  const client=new Client({connectionString:url.href,connectionTimeoutMillis:5000,ssl:process.env.NODE_ENV==='production' ? {rejectUnauthorized:true} : undefined});
  await client.connect();
  try { console.log('Workspace admin assigned to',await bootstrap(client,email,password),'. HUMORA updates automatically.'); }
  finally { await client.end(); }
}
if(require.main===module) main().catch(error=>{ console.error(error.message); process.exitCode=1; });
module.exports=bootstrap;
