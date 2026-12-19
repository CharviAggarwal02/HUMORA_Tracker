const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { summarize, generateMonitoring, deliverMonitoring, notificationScope } = require('../dist/monitoring');

test('EOD counts each task once and keeps overdue and blocked as overlapping subsets', () => {
  const task = (id,status,options={}) =>
    ({id,title:id,project_id:'a',priority:'medium',due_date:'2026-03-01',status,approved:false,...options});
  const result = summarize([
    task('blocked','blocked',{priority:'urgent'}), task('review','in_review'),
    task('done-today','done',{approved:true}), task('done-before','done'), task('cancelled','cancelled'),
    task('due-today','in_progress',{due_date:'2026-03-02'})
  ],'2026-03-02',1);
  assert.deepEqual(result.counts,{
    active_projects:1,done_today:1,pending:3,in_progress:1,awaiting_review:1,overdue:2,blocked:1
  });
  assert.deepEqual(result.actions.map(action => action.task_id),['blocked','review']);
  assert.deepEqual(summarize([], '2026-03-02',0).actions,[]);
});

test('worker deduplicates scoped summaries and incidents, and suppresses a resolved email', {
  skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL is required for PostgreSQL integration', timeout:30000
}, async t => {
  const root = new Pool({connectionString:process.env.TEST_DATABASE_URL});
  const schema = 'monitoring_test_'+randomUUID().replaceAll('-','');
  await root.query(`CREATE SCHEMA ${schema}`);
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.searchParams.set('options',`-c search_path=${schema},public`);
  const scoped = new Pool({connectionString:url.toString()});
  const endpoint = process.env.MONITORING_EMAIL_WEBHOOK;
  const appUrl = process.env.MONITORING_APP_URL;
  t.after(async () => {
    if (endpoint===undefined) delete process.env.MONITORING_EMAIL_WEBHOOK; else process.env.MONITORING_EMAIL_WEBHOOK=endpoint;
    if (appUrl===undefined) delete process.env.MONITORING_APP_URL; else process.env.MONITORING_APP_URL=appUrl;
    await scoped.end();
    try { await root.query(`DROP SCHEMA ${schema} CASCADE`); } finally { await root.end(); }
  });
  for (const file of ['schema.sql','migrations/003_core_tracking.sql','migrations/004_automated_monitoring.sql','migrations/004_automated_monitoring.sql']) {
    await scoped.query(readFileSync(resolve(__dirname,'../../database',file),'utf8'));
  }
  const users = {};
  for (const name of ['admin','first','second','assignee','outside']) {
    const {rows:[user]} = await scoped.query(
      `INSERT INTO users(full_name,email,workspace_roles) VALUES($1,$2,$3) RETURNING id`,
      [name,`${name}@test.invalid`,name==='admin'?['admin']:['first','second'].includes(name)?['project_manager']:[]]);
    users[name]=user.id;
  }
  const projects = {};
  for (const manager of ['first','second']) {
    const db = await scoped.connect();
    try {
      await db.query('BEGIN');
      const {rows:[p]} = await db.query(
        `INSERT INTO projects(name,project_key,primary_manager_id,created_at) VALUES($1,$1,$2,'2026-02-01Z') RETURNING id`,
        [manager,users[manager]]);
      projects[manager]=p.id;
      await db.query("INSERT INTO project_members(project_id,user_id,role,joined_at) VALUES($1,$2,'project_manager','2026-02-01Z')",
        [p.id,users[manager]]);
      await db.query('COMMIT');
    } finally { db.release(); }
  }
  await scoped.query("INSERT INTO project_members(project_id,user_id,joined_at) VALUES($1,$2,'2026-02-01Z')",
    [projects.first,users.assignee]);
  const create = async (project,manager,title,status,due,assignee) => {
    const {rows:[row]} = await scoped.query(
      `INSERT INTO tasks(project_id,manager_id,title,status,due_date,assignee_id,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,'2026-02-01Z','2026-03-02 12:00Z') RETURNING id`,[project,manager,title,status,due,assignee]);
    return row.id;
  };
  const blocked = await create(projects.first,users.first,'Resolve attendance blocker','blocked','2026-03-01',users.assignee);
  const completed = await create(projects.first,users.first,'Approved task','done','2026-03-02',users.assignee);
  await create(projects.second,users.second,'Private review','in_review','2026-03-03');
  await scoped.query(`INSERT INTO activity_logs(workspace_id,project_id,task_id,entity_type,entity_id,action,
    occurred_at,new_values,previous_values,correlation_id) SELECT id,$1,$2,'task',$2,'approved','2026-03-02 17:00Z',
    '{"status":"done"}','{"status":"in_review"}',gen_random_uuid() FROM tracker_workspace`,[projects.first,completed]);
  await scoped.query("UPDATE monitoring_settings SET timezone='UTC',enabled_since='2026-03-01Z',blocker_hours=1,overdue_hours=100,email=true");
  await scoped.query('INSERT INTO notification_preferences(user_id,email) VALUES($1,true)',[users.admin]);

  const clock = new Date('2026-03-02T18:30:00Z');
  await Promise.all([generateMonitoring(clock,scoped),generateMonitoring(clock,scoped)]);
  const reminders = await scoped.query("SELECT recipient_id FROM notifications WHERE kind='contributor_afternoon'");
  assert.deepEqual(reminders.rows,[{recipient_id:users.assignee}]);
  const {rows:reports} = await scoped.query('SELECT * FROM daily_summaries ORDER BY recipient_id');
  assert.equal(reports.length,3);
  const first = reports.find(row => row.recipient_id===users.first);
  assert.equal(first.counts.blocked,1);
  assert.equal(first.counts.overdue,1);
  assert.equal(first.counts.pending,1);
  assert.equal(first.counts.done_today,1);
  assert.deepEqual(first.project_ids,[projects.first]);
  assert.ok(!JSON.stringify(first.actions).includes('Private review'));
  const {rows:[escalations]} = await scoped.query("SELECT count(*)::int AS count FROM notifications WHERE kind='blocker_escalation'");
  assert.equal(escalations.count,1);
  const {rowCount:outside} = await scoped.query(`SELECT 1 FROM notifications n WHERE ${notificationScope}`,[users.outside]);
  assert.equal(outside,0);

  await scoped.query("UPDATE tasks SET status='in_progress' WHERE id=$1",[blocked]);
  process.env.MONITORING_EMAIL_WEBHOOK='https://mail.test.invalid';
  process.env.MONITORING_APP_URL='https://tracker.test.invalid';
  const sent = [];
  await deliverMonitoring(scoped,async (_url,request) => {
    sent.push({body:JSON.parse(request.body),key:request.headers['Idempotency-Key']});
    return new Response(null,{status:503});
  });
  assert.equal(sent.length,1);
  assert.match(sent[0].body.subject,/end-of-day/i);
  assert.equal((await scoped.query(`SELECT d.status FROM notification_deliveries d JOIN notifications n ON n.id=d.notification_id
    WHERE n.kind='blocker_escalation' AND d.channel='email'`)).rows[0].status,'suppressed');
  await scoped.query("UPDATE notification_deliveries SET next_attempt_at=now() WHERE status='retry'");
  await deliverMonitoring(scoped,async (_url,request) => {
    assert.equal(request.headers['Idempotency-Key'],sent[0].key);
    return new Response(null,{status:200});
  });
  assert.equal((await scoped.query("SELECT count(*)::int AS count FROM notification_deliveries WHERE channel='email' AND status='sent'")).rows[0].count,1);
  await generateMonitoring(clock,scoped);
  assert.equal((await scoped.query("SELECT count(*)::int AS count FROM notifications WHERE kind='blocker_escalation'")).rows[0].count,1);
});
