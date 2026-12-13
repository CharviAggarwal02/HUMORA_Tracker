import type { Express } from 'express';
import crypto from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { audit, requireThat, write } from './core';
import { monitoringEmailConfig } from './monitoring';
import { pool } from './db';

// Sign-in sessions always look up a plain SHA-256 hex digest. A recovery
// digest has a separate namespace and cannot authorize a bearer request.
const digest = (token:string) => 'reset:' + crypto.createHash('sha256').update(token).digest('hex');
const outbox = join(__dirname,'..','.reset-mail');
const invalid = 'This reset link is invalid or expired. Request a new link.';

function relay() {
  if (process.env.PASSWORD_RESET_SIMULATE === 'true') {
    if (process.env.NODE_ENV === 'production') return null;
    return {app:new URL('http://localhost:5173/'),endpoint:null};
  }
  const config = monitoringEmailConfig();
  return config?.app.protocol === 'https:' ? config : null;
}

async function deliver(config:NonNullable<ReturnType<typeof relay>>,to:string,token:string) {
  const url = new URL(config.app);
  url.search = '';
  url.hash = 'reset=' + token;
  const subject = 'Reset your HUMORA password';
  const text = 'Open this link within 15 minutes to choose a new password.\n\n' + url.href +
    '\n\nIf you did not request a reset, you can ignore this message.';
  if (!config.endpoint) {
    await mkdir(outbox,{recursive:true,mode:0o700});
    await writeFile(join(outbox,Date.now()+'-'+crypto.randomUUID()+'.txt'),
      'To: '+to+'\nSubject: '+subject+'\n\n'+text+'\n',{mode:0o600,flag:'wx'});
    return;
  }
  const response = await fetch(config.endpoint,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID(),
      ...(process.env.MONITORING_EMAIL_TOKEN ? {Authorization:'Bearer '+process.env.MONITORING_EMAIL_TOKEN} : {})},
    body:JSON.stringify({to,subject,text})
  });
  await response.body?.cancel().catch(()=>{});
  if (!response.ok) throw new Error('Reset delivery failed');
}

export function registerRecovery(app:Express, hashPassword:(password:string)=>string) {
  const attempts = new Map<string,number>();
  const timer = setInterval(()=>attempts.clear(),60000);
  timer.unref();
  app.post('/api/auth/forgot-password',(req,res,next)=>{
    const ip = req.ip || 'unknown';
    const count = attempts.get(ip) || 0;
    if (count>=10) { res.status(429).json({error:'Wait a minute before requesting another link.'}); return; }
    attempts.set(ip,count+1);
    next();
  },write(async (req,res,db)=>{
    const config = relay();
    requireThat(config,503,'Password recovery is unavailable. Contact your workspace administrator.');
    const email = req.body?.email;
    requireThat(typeof email==='string' && email.length<=255 && /^\S+@\S+\.\S+$/.test(email.trim()),400,'Enter a valid email address.');
    const token = crypto.randomBytes(32).toString('hex');
    const key = digest(token);
    const {rows:[user]} = await db.query(
      `SELECT id,email FROM users u WHERE lower(email)=lower($1) AND workspace_roles=ARRAY['admin'] AND password_hash IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM auth_sessions s WHERE s.user_id=u.id AND s.token_hash LIKE 'reset:%'
         AND s.expires_at > now()+interval '14 minutes')`,[email.trim()]);
    if (user) {
      await db.query("DELETE FROM auth_sessions WHERE user_id=$1 AND token_hash LIKE 'reset:%' AND expires_at<=now()",[user.id]);
      await db.query("INSERT INTO auth_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '15 minutes')",[key,user.id]);
      await audit(db,res,{type:'auth',id:user.id,action:'password_reset_requested'});
      // Dispatch only after commit. Never include a link in the API response or logs.
      res.once('finish',()=>{
        void deliver(config,user.email,token).catch(async ()=>{
          console.error('Password reset delivery failed');
          await pool.query('DELETE FROM auth_sessions WHERE token_hash=$1',[key]).catch(()=>{});
        });
      });
    }
    return {ok:true,simulated:!config.endpoint};
  }));

  app.post('/api/auth/reset-password',write(async(req,res,db)=>{
    const {token,password} = req.body ?? {};
    requireThat(typeof token==='string' && /^[0-9a-f]{64}$/.test(token),400,invalid);
    requireThat(typeof password==='string' && password.length>=8 && password.length<=1024,400,'Use a password of 8 to 1024 characters.');
    const key = digest(token);
    const {rows:[user]} = await db.query(
      "SELECT u.id FROM users u JOIN auth_sessions s ON s.user_id=u.id WHERE s.token_hash=$1 AND u.workspace_roles=ARRAY['admin'] FOR UPDATE OF u",[key]);
    requireThat(user,400,invalid);
    const {rowCount} = await db.query('SELECT 1 FROM auth_sessions WHERE token_hash=$1 AND expires_at>clock_timestamp()', [key]);
    requireThat(rowCount,400,invalid);
    await db.query('UPDATE users SET password_hash=$1 WHERE id=$2',[hashPassword(password),user.id]);
    await db.query('DELETE FROM auth_sessions WHERE user_id=$1',[user.id]);
    res.locals.user=user;
    await audit(db,res,{type:'auth',id:user.id,action:'password_reset'});
    return {ok:true};
  }));
}
