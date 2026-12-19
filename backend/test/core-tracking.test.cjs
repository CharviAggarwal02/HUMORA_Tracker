const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { Pool } = require('pg');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');

test('Phase 1 scopes projects, enforces review and records committed changes', { timeout: 30000 }, async t => {
  assert.ok(process.env.TEST_DATABASE_URL, 'Set TEST_DATABASE_URL to a disposable PostgreSQL database');
  const db = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  t.after(() => db.end());
  const schema = 'tracker_test_' + randomUUID().replaceAll('-', '');
  await db.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    const cleanup = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    try { await cleanup.query(`DROP SCHEMA ${schema} CASCADE`); } finally { await cleanup.end(); }
  });
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.searchParams.set('options', `-c search_path=${schema},public`);
  const scoped = new Pool({ connectionString: url.toString() });
  t.after(() => scoped.end());
  await scoped.query(readFileSync('../database/schema.sql', 'utf8'));
  await scoped.query(readFileSync('../database/seed.sql', 'utf8'));
  const migration = readFileSync('../database/migrations/003_core_tracking.sql', 'utf8');
  await scoped.query(migration);
  await scoped.query(migration);
  await scoped.query(readFileSync('../database/migrations/004_automated_monitoring.sql','utf8'));
  const { rows: [legacy] } = await scoped.query('SELECT primary_manager_id FROM projects WHERE project_key=\'HUM\'');
  assert.ok(legacy.primary_manager_id);
  assert.equal((await scoped.query('SELECT * FROM tasks WHERE manager_id=$1', [legacy.primary_manager_id])).rowCount, 3);

  const port = Number(process.env.TEST_API_PORT || 43180);
  const server = spawn(process.execPath, ['dist/server.js'], {
    env: { ...process.env, PASSWORD_RESET_SIMULATE:'true', MANAGED_PASSWORD_KEY:'ab'.repeat(32), NODE_ENV:'test', DATABASE_URL: url.toString(), PORT: String(port) }, stdio: ['ignore','pipe','inherit']
  });
  t.after(async () => {
    if (server.exitCode === null) { server.kill(); await once(server,'exit'); }
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => { if (chunk.toString().includes('API listening')) resolve(); });
    server.once('error', reject);
    server.once('exit', code => reject(new Error(`API exited with code ${code}`)));
  });
  async function api(method, path, token, data, expected = 200) {
    const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      ...(data !== undefined && { body: JSON.stringify(data) })
    });
    const result = await response.json();
    if (expected === null) return response.status;
    assert.equal(response.status, expected, `${method} ${path} ${JSON.stringify(result)}`);
    return result;
  }
  const bootstrap = require('../scripts/bootstrap-admin.cjs');
  const adminClient = await scoped.connect();
  try { await bootstrap(adminClient, 'admin@test.invalid', 'test-password'); }
  finally { adminClient.release(); }
  const login = (name, invitation, expected = 200, password = 'test-password') =>
    api('POST','/auth/login',null,{email:`${name}@test.invalid`,password,invitation},expected);
  const root = await login('admin');
  const createAndSignIn = async (name, invitation, expected) => {
    await api('POST','/users',root.token,{full_name:name,email:`${name}@test.invalid`,password:'test-password'},201);
    return login(name, invitation, expected);
  };
  await api('POST','/auth/signup',null,{email:'self@test.invalid',password:'test-password'},401);
  const invite = await api('POST','/invitations',root.token,{ email:'manager@test.invalid' },201);
  const manager = await createAndSignIn('manager',invite.token);
  const other = await createAndSignIn('other');
  const worker = await createAndSignIn('worker');
  await api('GET','/users',null,undefined,401);
  await api('GET','/users',worker.token,undefined,403);
  await api('GET','/users',manager.token,undefined,403);
  assert.ok((await api('GET','/users',root.token)).some(user=>user.id===worker.user.id));
  const managed = await createAndSignIn('managed');
  const accountPath = '/users/' + managed.user.id;
  await api('POST','/users',worker.token,{full_name:'Denied',email:'denied@test.invalid',password:'test-password'},403);
  await api('PATCH',accountPath,worker.token,{disabled:true},403);
  await api('POST',accountPath+'/password/reveal',worker.token,undefined,403);
  await api('POST','/users/'+root.user.id+'/password/reveal',root.token,undefined,404);
  assert.equal((await api('POST',accountPath+'/password/reveal',root.token)).password,'test-password');
  const stored = (await scoped.query('SELECT password_hash,managed_password FROM users WHERE id=$1',[managed.user.id])).rows[0];
  assert.equal(stored.password_hash,null);
  assert.ok(stored.managed_password && !stored.managed_password.includes('test-password'));
  await api('PATCH',accountPath,root.token,{access_granted:false});
  await api('GET','/auth/me',managed.token,undefined,401);
  await login('managed',undefined,401);
  await api('PATCH',accountPath,root.token,{access_granted:true});
  const enabled = await login('managed');
  await api('PATCH',accountPath,root.token,{disabled:true});
  await api('GET','/auth/me',enabled.token,undefined,401);
  await login('managed',undefined,401);
  await api('PATCH',accountPath,root.token,{disabled:false});
  const beforeChange = await login('managed');
  await api('PATCH',accountPath,root.token,{password:'new-test-password'});
  await api('GET','/auth/me',beforeChange.token,undefined,401);
  await login('managed',undefined,401);
  await login('managed',undefined,200,'new-test-password');
  const permissions = {reporter:true,project_manager:false};
  await api('PATCH','/users/'+worker.user.id+'/roles',worker.token,permissions,403);
  await api('PATCH','/users/'+worker.user.id+'/roles',root.token,permissions);
  const inbox = await api('GET','/notifications',root.token);
  const registrations = inbox.notifications.filter(n => n.target === 'access:' + worker.user.id);
  assert.equal(registrations.length,1);
  assert.match(registrations[0].body,/worker@test.invalid/);
  assert.equal(registrations[0].read_at,null);
  const deepLink = '/notifications/' + registrations[0].id;
  await api('GET',deepLink,worker.token,undefined,404);
  await api('GET',deepLink,manager.token,undefined,404);
  assert.equal((await api('GET',deepLink,root.token)).target,'access:'+worker.user.id);
  assert.deepEqual(await api('GET','/daily-summaries',worker.token),[]);
  assert.equal((await api('GET','/notifications',manager.token)).unread,0);
  assert.deepEqual(await api('GET','/projects',worker.token),[]);
  assert.equal((await api('GET','/notifications',worker.token)).unread,0);
  await api('GET','/monitoring/settings',worker.token,undefined,403);
  const monitoring = await api('GET','/monitoring/settings',root.token);
  assert.equal((await api('PUT','/monitoring/settings',root.token,{...monitoring,timezone:'UTC'})).timezone,'UTC');
  assert.equal((await api('PUT','/notification-preferences',worker.token,{in_app:false,email:false})).in_app,false);

  await api('POST','/projects',manager.token,{name:'Forbidden',project_key:'NO'},403);
  const makeProject = key => api('POST','/projects',root.token,
    {name:key,project_key:key,primary_manager_id:manager.user.id},201);
  const a = await makeProject('ALPHA');
  const b = await api('POST','/projects',root.token,
    {name:'BETA',project_type:'internal',primary_manager_id:manager.user.id},201);
  const thirdManager = await api('POST','/invitations',root.token,{ email:'second@test.invalid' },201);
  const second = await createAndSignIn('second',thirdManager.token);
  const c = await api('POST','/projects',root.token,
    {name:'GAMMA',project_type:'internal',primary_manager_id:second.user.id},201);
  assert.equal(b.project_type,'internal');
  assert.equal(c.project_type,'internal');
  assert.notEqual(b.project_key,c.project_key);
  const updated = await api('PUT',`/projects/${b.id}`,root.token,{name:b.name,project_type:'client'});
  assert.equal(updated.project_type,'client');
  assert.equal(updated.project_key,b.project_key);
  const membership = (p, id, actor = root) => api('POST',`/projects/${p.id}/members`,actor.token,{user_id:id},201);
  await membership(a,worker.user.id,manager);
  await membership(a,other.user.id,manager);
  const contributorInvite = await api('POST',`/projects/${a.id}/invitations`,manager.token,{email:'invited@test.invalid'},201);
  await createAndSignIn('wrong', contributorInvite.token, 403);
  const invited = await createAndSignIn('invited', contributorInvite.token);
  assert.deepEqual((await api('GET','/projects',invited.token)).map(project => project.id),[a.id]);
  await membership(c,manager.user.id,second);
  const overrides = {manager_configurable:true,blocker_hours:2,review_hours:null,overdue_hours:null,
    urgent_immediate:null,priority_thresholds:{}};
  await api('PUT',`/projects/${a.id}/notification-rules`,manager.token,overrides,403);
  await api('PUT',`/projects/${a.id}/notification-rules`,root.token,overrides);
  assert.equal((await api('PUT',`/projects/${a.id}/notification-rules`,manager.token,{...overrides,blocker_hours:3})).blocker_hours,3);
  await api('GET',`/projects/${c.id}/notification-rules`,manager.token,undefined,403);

  await api('GET',`/projects/${b.id}/tree`,worker.token,undefined,403);
  await api('POST',`/projects/${c.id}/members`,manager.token,{user_id:worker.user.id},403);
  await api('POST',`/projects/${a.id}/members`,manager.token,{user_id:other.user.id,role:'project_manager'},403);
  const createTask = (owner, project = a, actor = manager) => api('POST','/tasks',actor.token,
    {project_id:project.id,title:'Work item',assignee_id:owner,due_date:'2000-01-01'},201);
  const revision = async actor => (await api('GET','/auth/me',actor.token))
    .project_roles.find(project=>project.project_id===a.id).work_revision;
  const initialRevision = await revision(worker);
  await api('PUT','/projects/'+a.id,manager.token,{name:'Updated Alpha',project_key:'ALPHA'});
  const projectRevision = await revision(worker);
  assert.ok(projectRevision && projectRevision !== initialRevision);
  let task = await createTask(worker.user.id);
  const assignedRevision = await revision(worker);
  assert.notEqual(assignedRevision,projectRevision);
  const privateTask = await createTask(other.user.id);
  assert.equal(await revision(worker),assignedRevision);
  assert.notEqual(await revision(manager),assignedRevision);
  const privateRevision = await revision(other);
  await api('PATCH','/tasks/'+privateTask.id,manager.token,{version:privateTask.version,assignee_id:invited.user.id});
  assert.notEqual(await revision(other),privateRevision);
  assert.deepEqual(await api('GET','/tasks',other.token),[]);
  assert.equal((await api('GET','/tasks',invited.token))[0].id,privateTask.id);
  await api('POST','/tasks',manager.token,{project_id:c.id,title:'Denied',assignee_id:manager.user.id,due_date:'2100-01-01'},403);
  assert.deepEqual((await api('GET',`/tasks?projectId=${a.id}`,worker.token)).map(t => t.id),[task.id]);
  assert.equal((await api('GET',`/tasks?projectId=${a.id}`,worker.token))[0].overdue,true);
  assert.deepEqual(await api('GET','/audit',worker.token),[]);
  await api('GET',`/audit?projectId=${a.id}`,worker.token,undefined,403);
  const feed = await api('GET','/audit',manager.token);
  assert.ok(feed.some(event => event.task_id === task.id && event.task_title === 'Work item'));
  assert.ok(feed.every(event => event.project_id && !['notification','security','auth'].includes(event.entity_type)));
  assert.deepEqual(await api('GET',`/audit?before=${feed[0].id}`,manager.token),feed.slice(1));
  await api('GET',`/tasks/${privateTask.id}`,worker.token,undefined,403);
  await api('GET',`/tasks/${privateTask.id}/activity`,worker.token,undefined,403);
  await api('POST',`/tasks/${privateTask.id}/work-logs`,worker.token,
    { work_date:'2026-01-01', minutes:30, note:'Outside scope' },403);
  await api('POST',`/tasks/${task.id}/work-logs`,worker.token,
    { work_date:'2026-01-01', minutes:30, note:'Own task' },201);
  const logsPath = '/projects/'+a.id+'/work-logs?date=2026-01-01';
  assert.equal((await api('GET',logsPath,worker.token))[0].note,'Own task');
  assert.equal((await api('GET',logsPath,manager.token))[0].minutes,30);
  assert.deepEqual(await api('GET',logsPath,other.token),[]);
  assert.deepEqual(await api('GET',logsPath.replace('01-01','01-02'),manager.token),[]);
  const beforeComment = await revision(manager);
  await api('POST',`/tasks/${task.id}/comments`,worker.token,{body:'Ready for review'},201);
  assert.notEqual(await revision(manager),beforeComment);
  const transition = (actor, action, data, expected) => api('POST',`/tasks/${task.id}/transitions`,actor.token,
    { action, version:task.version, ...data },expected);
  const results = await Promise.all([
    transition(worker,'start',{},null), transition(worker,'start',{},null)
  ]);
  assert.deepEqual(results.sort(),[200,409]);
  const current = (await api('GET',`/tasks?projectId=${a.id}`,worker.token))[0];
  assert.equal(current.version,1);
  assert.equal(current.status,'in_progress');
  task = current;
  await api('PATCH',`/tasks/${task.id}`,worker.token,{ version:task.version,status:'done' },400);
  task = await transition(worker,'submit',{ evidence_url:'https://example.test/evidence' });
  await transition(worker,'approve',{},403);
  task = await transition(manager,'request_changes',{ reason:'Add validation' });
  task = await transition(worker,'start');
  task = await transition(worker,'submit');
  task = await transition(manager,'approve');
  assert.equal(task.progress,100);
  const history = await api('GET',`/tasks/${task.id}/activity`,worker.token);
  assert.ok(history.comments.some(comment => comment.body==='Ready for review'));
  const completed = (await api('GET','/tasks',worker.token)).find(t=>t.id===task.id);
  assert.deepEqual(completed.completion_days,[completed.workspace_day]);
  assert.ok(history.events.some(e=>e.actor_id===manager.user.id && e.action==='approved' && e.occurred_at));
  assert.deepEqual(history.reviews.map(review => review.action),['approved','submitted','changes_requested','submitted']);
  assert.deepEqual(history.events.filter(event => event.entity_type === 'task').map(event => event.action),
    ['approved','submitted','start','changes_requested','submitted','start','task_created']);
  assert.ok(history.events.every(event => event.correlation_id && event.workspace_id));
  assert.equal((await api('GET',`/tasks?projectId=${a.id}`,worker.token))[0].overdue,false);
  task = await transition(manager,'reopen',{reason:'Follow-up work'});
  const request = await api('POST',`/tasks/${task.id}/deadline-requests`,worker.token,
    {requested_date:'2100-01-01',reason:'Additional scope'},201);
  assert.equal((await api('GET','/tasks',manager.token)).find(t=>t.id===task.id).extension_pending,true);
  const decision = await api('POST',`/tasks/${task.id}/deadline-requests/${request.id}/decision`,manager.token,
    {decision:'approved',reason:'Scope confirmed'});
  assert.equal(decision.task.due_date,'2100-01-01');
  task = decision.task;
  const cancelRequest = await api('POST',`/tasks/${task.id}/action-requests`,worker.token,
    {action:'cancel',reason:'No longer needed'},201);
  assert.equal((await api('GET','/tasks',manager.token)).find(t=>t.id===task.id).pending_action,'cancel');
  task = await transition(manager,'cancel',{reason:'Scope removed'});
  assert.equal(task.status,'cancelled');
  assert.equal((await api('GET',`/tasks/${task.id}/activity`,worker.token)).action_requests
    .find(item => item.id === cancelRequest.id).decision,'approved');
  assert.equal((await api('GET','/audit',manager.token)).some(event => event.project_id === c.id),false);
  assert.equal((await api('GET','/audit',root.token)).some(event => event.action === 'access_denied'),true);

  const teamProject = await makeProject('HANDOFF');
  const teamPath = `/projects/${teamProject.id}/members`;
  await api('POST',teamPath,root.token,{user_id:worker.user.id,reporting_manager_id:manager.user.id},201);
  const managedTask = await createTask(worker.user.id,teamProject);
  const assignedTask = await createTask(manager.user.id,teamProject);
  const departingPath = `${teamPath}/${manager.user.id}`;
  await api('DELETE',departingPath,manager.token,{replacement_user_id:second.user.id},403);
  await api('DELETE',departingPath,root.token,undefined,409);
  await api('DELETE',departingPath,root.token,{replacement_user_id:other.user.id},400);
  await api('DELETE',departingPath,root.token,{replacement_user_id:second.user.id});
  const team = await api('GET',teamPath,root.token);
  assert.equal(team.some(member=>member.user_id===manager.user.id),false);
  assert.equal(team.find(member=>member.user_id===worker.user.id).reporting_manager_id,second.user.id);
  assert.equal((await api('GET',`/projects/${teamProject.id}`,root.token)).primary_manager_id,second.user.id);
  const transferredTasks = await api('GET',`/tasks?projectId=${teamProject.id}`,root.token);
  assert.equal(transferredTasks.find(task=>task.id===managedTask.id).manager_id,second.user.id);
  assert.equal(transferredTasks.find(task=>task.id===managedTask.id).version,managedTask.version+1);
  assert.equal(transferredTasks.find(task=>task.id===assignedTask.id).assignee_id,second.user.id);
  await api('POST',teamPath,root.token,{user_id:second.user.id,role:'member',replacement_user_id:manager.user.id},201);
  assert.equal((await api('GET',`/projects/${teamProject.id}`,root.token)).primary_manager_id,manager.user.id);
  assert.equal((await api('GET',teamPath,root.token)).find(member=>member.user_id===second.user.id).role,'member');

  const teamRevision = async () => (await api('GET','/auth/me',root.token)).project_roles
    .find(project=>project.project_id===teamProject.id).work_revision;
  const beforeAccessChange = await teamRevision();
  await api('PATCH','/users/'+manager.user.id,root.token,{access_granted:false});
  assert.notEqual(await teamRevision(),beforeAccessChange);
  await api('PATCH','/users/'+worker.user.id,root.token,{disabled:true});
  const accessTeam = await api('GET',teamPath,root.token);
  assert.equal(accessTeam.find(member=>member.user_id===manager.user.id).access_status,'revoked');
  assert.equal(accessTeam.find(member=>member.user_id===worker.user.id).access_status,'disabled');
  const taskDetails = await api('GET','/tasks/'+managedTask.id,root.token);
  assert.equal(taskDetails.assignee_access,'disabled');
  assert.equal(taskDetails.manager_access,'revoked');
  assert.equal(taskDetails.assignee_id,worker.user.id);
  assert.equal((await api('GET','/projects',root.token)).find(project=>project.id===teamProject.id).primary_manager_access,'revoked');
  const taskInput = {project_id:teamProject.id,title:'Work item',due_date:'2000-01-01'};
  await api('POST','/tasks',root.token,{...taskInput,assignee_id:worker.user.id},400);
  await api('POST','/tasks',root.token,{...taskInput,assignee_id:second.user.id},400);
  await api('PATCH','/tasks/'+managedTask.id,root.token,{version:taskDetails.version,title:'Still editable'});
  await api('PATCH','/users/'+worker.user.id,root.token,{disabled:false});
  assert.equal((await api('GET','/tasks/'+managedTask.id,root.token)).assignee_access,'active');

  // Exercise local delivery with a unique disposable account, never a live recipient.
  const mailbox = require('node:path').resolve('.reset-mail');
  const fs = require('node:fs/promises');
  const recovery = root;
  const email = root.user.email;
  const forgot = address=>api('POST','/auth/forgot-password',null,{email:address});
  const response = await forgot(email);
  assert.deepEqual(response,{ok:true,simulated:true});
  assert.deepEqual(await forgot('missing@test.invalid'),response);
  assert.deepEqual(await forgot(email),response);
  const password = 'updated-test-password';
  async function readReset() {
    for(let attempt=0;attempt<50;attempt++) {
      for(const file of await fs.readdir(mailbox).catch(()=>[])) {
        if(!file.endsWith('.txt')) continue;
        const path = require('node:path').join(mailbox,file);
        const body = await fs.readFile(path,'utf8');
        const token = body.match(/#reset=([0-9a-f]{64})/);
        if(body.startsWith('To: '+email+'\n') && token) {
          assert.match(body,/http:\/\/localhost:5173\/#reset=/);
          assert.equal((await fs.stat(path)).mode & 0o077,0);
          await fs.unlink(path);
          return token[1];
        }
      }
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.fail('Simulated reset email missing');
  }
  const expired = await readReset();
  await api('GET','/auth/me',expired,undefined,401);
  assert.equal((await scoped.query("UPDATE auth_sessions SET expires_at=now()-interval '1 hour' WHERE user_id=$1 AND token_hash LIKE 'reset:%'",[recovery.user.id])).rowCount,1);
  const reset = (token,expected=200)=>api('POST','/auth/reset-password',null,{token,password},expected);
  await reset(expired,400);
  await forgot(email);
  const link = await readReset();
  await api('POST','/auth/reset-password',null,{token:link,password:'short'},400);
  await reset(link);
  await reset(link,400);
  await api('GET','/auth/me',recovery.token,undefined,401);
  await api('POST','/auth/login',null,{email,password:'test-password'},401);
  const recovered = await api('POST','/auth/login',null,{email,password});
  assert.equal(recovered.user.id,recovery.user.id);
  const resets = (await api('GET','/audit',recovered.token)).filter(e=>e.action==='password_reset');
  assert.equal(resets.length,1);
  assert.equal(resets[0].actor_id,recovery.user.id);
  assert.ok(!JSON.stringify(resets).includes(link));
});
