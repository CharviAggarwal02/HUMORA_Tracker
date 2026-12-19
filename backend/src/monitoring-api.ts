import type { GitHubSummary } from './github-eod';
import { renderGitHubReport, renderGitHubPdf } from './github-report';
import type { Express } from 'express';
import { pool } from './db';
import { audit, isAdmin, projectAccess, read, requireThat, validId, workspaceId, write } from './core';
import { managerScope, notificationScope, monitoringEmailConfig, ruleNames } from './monitoring';

const workspaceFields = ['timezone','working_days','morning','afternoon','manager_eod','admin_eod','due_soon_days',
  'blocker_hours','review_hours','overdue_hours','urgent_immediate','in_app','email','enabled','priority_thresholds','rules_enabled'] as const;
const thresholds = ['blocker_hours','review_hours','overdue_hours'] as const;
const times = ['morning','afternoon','manager_eod','admin_eod'] as const;
const bool = (value: unknown) => typeof value === 'boolean';
const integer = (value: unknown,min:number,max:number) => typeof value === 'number' && Number.isInteger(value) && value>=min && value<=max;
const time = (value: unknown) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/.test(value);

function validPriorityThresholds(value:unknown): boolean {
  return !!value && typeof value==='object' && !Array.isArray(value) && Object.entries(value).every(([priority,entry]) =>
    ['low','medium','high','urgent'].includes(priority) && !!entry && typeof entry==='object' && !Array.isArray(entry) &&
    Object.entries(entry).every(([key,hours]) => thresholds.some(field => field===key) && integer(hours,1,720))
  );
}

const emailConfigured = () => !!monitoringEmailConfig();

export function registerMonitoring(app: Express) {
  app.get('/api/notifications',read(async (req,res) => {
    const { before } = req.query;
    requireThat(before===undefined || validId(before),400,'Invalid notification cursor');
    const { rows } = await pool.query(
      `SELECT n.id,n.kind,n.title,n.body,n.target,n.created_at,n.read_at FROM notifications n
       WHERE ${notificationScope} AND n.inbox AND ($2::uuid IS NULL OR
         (n.created_at,n.id)<(SELECT created_at,id FROM notifications WHERE id=$2 AND recipient_id=$1))
       ORDER BY n.created_at DESC,n.id DESC LIMIT 50`,[res.locals.user.id,before ?? null]);
    const { rows: [unread] } = await pool.query(
      `SELECT count(*)::int AS count FROM notifications n WHERE ${notificationScope} AND n.inbox AND n.read_at IS NULL`,[res.locals.user.id]);
    res.json({ notifications:rows,unread:unread.count });
  }));

  app.get('/api/notifications/:notificationId',read(async (req,res) => {
    requireThat(validId(req.params.notificationId),400,'Invalid notification ID');
    const { rows: [row] } = await pool.query(
      `SELECT n.id,n.kind,n.title,n.body,n.target,n.created_at,n.read_at FROM notifications n
       WHERE ${notificationScope} AND n.id=$2 AND (n.inbox OR EXISTS (
         SELECT 1 FROM notification_deliveries d WHERE d.notification_id=n.id AND d.channel='email' AND d.status='sent'
       ))`,[res.locals.user.id,req.params.notificationId]);
    requireThat(row,404,'Notification unavailable');
    res.json(row);
  }));

  app.patch('/api/notifications/read-all',write(async (_req,res,db) => {
    await db.query(`UPDATE notifications n SET read_at=now()
      WHERE ${notificationScope} AND n.inbox AND n.read_at IS NULL`,[res.locals.user.id]);
    return { ok:true };
  }));

  app.patch('/api/notifications/:notificationId/read',write(async (req,res,db) => {
    requireThat(validId(req.params.notificationId),400,'Invalid notification ID');
    const result = await db.query(
      `UPDATE notifications n SET read_at=coalesce(read_at,now())
       WHERE ${notificationScope} AND n.id=$2 RETURNING read_at`,[res.locals.user.id,req.params.notificationId]);
    requireThat(result.rowCount,404,'Notification unavailable');
    return result.rows[0];
  }));

  app.get('/api/daily-summaries',read(async (_req,res) => {
    const { rows } = await pool.query(
      `SELECT s.id,s.role,s.reporting_day::text,s.cutoff,s.counts,s.actions
       FROM daily_summaries s WHERE s.recipient_id=$1 AND (
         ($2 AND s.role='admin') OR (s.role='manager' AND NOT EXISTS (
           SELECT 1 FROM unnest(s.project_ids) AS x(project_id) JOIN projects p_scope ON p_scope.id=x.project_id
           WHERE NOT ${managerScope}
         ))
       ) ORDER BY s.reporting_day DESC,s.cutoff DESC LIMIT 30`,[res.locals.user.id,isAdmin(res.locals.user)]);
    res.json(rows);
  }));

  const githubColumns = 'reporting_day::text, repository, cutoff, commits, pull_requests, status, brief, attempts';
  app.get('/api/daily-summaries/github', read(async (_req, res) => {
    requireThat(isAdmin(res.locals.user), 403, 'Workspace admin access required');
    if (process.env.GITHUB_EOD_ENABLED !== 'true') {
      res.json({ enabled: false, summary: null });
      return;
    }
    const { rows: [summary] } = await pool.query<GitHubSummary>(
      `SELECT ${githubColumns} FROM github_eod_summaries
       WHERE workspace_id=$1 ORDER BY reporting_day DESC LIMIT 1`, [workspaceId]);
    res.set('Cache-Control', 'private, no-store');
    res.json({ enabled: true, summary: summary ?? null });
  }));

  app.get(['/api/daily-summaries/github.docx', '/api/daily-summaries/github.pdf'], read(async (req, res) => {
    requireThat(isAdmin(res.locals.user), 403, 'Workspace admin access required');
    requireThat(process.env.GITHUB_EOD_ENABLED === 'true', 404, 'GitHub EOD reporting is disabled');
    const { day } = req.query;
    requireThat(day === undefined || (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)), 400, 'Invalid reporting day');
    const { rows } = await pool.query<GitHubSummary>(
      `SELECT ${githubColumns} FROM github_eod_summaries
       WHERE workspace_id=$1 AND ($2::text IS NULL OR reporting_day::text=$2)
       ORDER BY reporting_day DESC`, [workspaceId, day ?? null]);
    requireThat(rows.length, 404, 'No GitHub report is available for this reporting period.');
    const pdf = req.path.endsWith('.pdf');
    const report = await (pdf ? renderGitHubPdf(rows) : renderGitHubReport(rows));
    res.set('Cache-Control', 'private, no-store');
    res.attachment(`github-eod-updates${day ? `-${day}` : ''}.${pdf ? 'pdf' : 'docx'}`).send(report);
  }));

  app.get('/api/notification-preferences',read(async (_req,res) => {
    const { rows: [pref] } = await pool.query(
      `SELECT coalesce(p.in_app,true) AS in_app,coalesce(p.email,false) AS email,s.in_app AS workspace_in_app,s.email AS workspace_email
       FROM monitoring_settings s LEFT JOIN notification_preferences p ON p.user_id=$1 WHERE s.workspace_id=$2`,
      [res.locals.user.id,workspaceId]);
    res.json({ ...pref,email_configured:emailConfigured() });
  }));

  app.put('/api/notification-preferences',write(async (req,res,db) => {
    const { in_app,email } = req.body ?? {};
    requireThat(bool(in_app) && bool(email),400,'Select both delivery preferences');
    const id = res.locals.user.id;
    const { rows: [before] } = await db.query('SELECT in_app,email FROM notification_preferences WHERE user_id=$1',[id]);
    const { rows: [after] } = await db.query(
      `INSERT INTO notification_preferences(user_id,in_app,email) VALUES($1,$2,$3)
       ON CONFLICT(user_id) DO UPDATE SET in_app=EXCLUDED.in_app,email=EXCLUDED.email RETURNING in_app,email`,[id,in_app,email]);
    await audit(db,res,{type:'notification_preferences',id,action:'notification_preferences_changed',before,after});
    return after;
  }));

  app.get('/api/monitoring/settings',read(async (_req,res) => {
    requireThat(isAdmin(res.locals.user),403,'Workspace admin access required');
    const { rows: [row] } = await pool.query('SELECT * FROM monitoring_settings WHERE workspace_id=$1',[workspaceId]);
    res.json({ ...row,email_configured:emailConfigured() });
  }));

  app.put('/api/monitoring/settings',write(async (req,res,db) => {
    requireThat(isAdmin(res.locals.user),403,'Workspace admin access required');
    const values = req.body ?? {};
    const { timezone,working_days } = values;
    requireThat(typeof timezone==='string' && timezone.length<=100 && Array.isArray(working_days) && working_days.length>0 &&
      working_days.every(day => integer(day,1,7)) && new Set(working_days).size===working_days.length &&
      times.every(key => time(values[key])) && values.morning.slice(0,5)<values.afternoon.slice(0,5) &&
      thresholds.every(key => integer(values[key],1,720)) && integer(values.due_soon_days,0,30) &&
      validPriorityThresholds(values.priority_thresholds) && ruleNames.every(key => bool(values.rules_enabled?.[key])) && ['enabled','in_app','email','urgent_immediate'].every(key => bool(values[key])),400,'Enter valid schedule and escalation settings');
    requireThat(!values.email || emailConfigured(),400,'Configure the HTTPS email webhook and tracker URL first');
    requireThat((await db.query('SELECT 1 FROM pg_timezone_names WHERE name=$1',[timezone])).rowCount,400,'Enter a recognized IANA time zone');
    const { rows: [before] } = await db.query('SELECT * FROM monitoring_settings WHERE workspace_id=$1',[workspaceId]);
    const { rows: [after] } = await db.query(
      `UPDATE monitoring_settings SET ${workspaceFields.map((key,i) => `${key}=$${i+2}`).join(',')},
       enabled_since=CASE WHEN NOT enabled AND $15 THEN now() ELSE enabled_since END WHERE workspace_id=$1 RETURNING *`,
      [workspaceId,...workspaceFields.map(key => key==='rules_enabled' ? Object.fromEntries(ruleNames.map(rule => [rule,values.rules_enabled[rule]])) : values[key])]);
    await audit(db,res,{type:'monitoring_settings',id:workspaceId,action:'monitoring_settings_changed',before,after});
    return { ...after,email_configured:emailConfigured() };
  }));

  app.get('/api/projects/:projectId/notification-rules',read(async (req,res) => {
    const p = await projectAccess(pool,res,req.params.projectId,true);
    const { rows: [row] } = await pool.query('SELECT * FROM project_notification_rules WHERE project_id=$1',[p.id]);
    res.json({ manager_configurable:false,blocker_hours:null,review_hours:null,overdue_hours:null,urgent_immediate:null,priority_thresholds:{},...row });
  }));

  app.put('/api/projects/:projectId/notification-rules',write(async (req,res,db) => {
    const p = await projectAccess(db,res,req.params.projectId,true);
    requireThat(p.status!=='archived',409,'Project is archived');
    const { rows: [before] } = await db.query('SELECT * FROM project_notification_rules WHERE project_id=$1',[p.id]);
    const admin = isAdmin(res.locals.user);
    requireThat(admin || before?.manager_configurable,403,'Project notification rules have not been delegated');
    const values = req.body ?? {};
    requireThat(validPriorityThresholds(values.priority_thresholds) && thresholds.every(key => values[key]===null || integer(values[key],1,720)) &&
      (values.urgent_immediate===null || bool(values.urgent_immediate)) &&
      (values.manager_configurable===undefined || bool(values.manager_configurable)),400,'Enter valid project escalation settings');
    requireThat(admin || values.manager_configurable===undefined || values.manager_configurable===before.manager_configurable,
      403,'Only the workspace admin can change delegation');
    const { rows: [after] } = await db.query(
      `INSERT INTO project_notification_rules(project_id,manager_configurable,blocker_hours,review_hours,overdue_hours,urgent_immediate,priority_thresholds)
       VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(project_id) DO UPDATE SET manager_configurable=EXCLUDED.manager_configurable,
       blocker_hours=EXCLUDED.blocker_hours,review_hours=EXCLUDED.review_hours,overdue_hours=EXCLUDED.overdue_hours,
       urgent_immediate=EXCLUDED.urgent_immediate,priority_thresholds=EXCLUDED.priority_thresholds RETURNING *`,
      [p.id,values.manager_configurable ?? before?.manager_configurable ?? false,...thresholds.map(key => values[key]),values.urgent_immediate,values.priority_thresholds]);
    await audit(db,res,{type:'project_notification_rules',id:p.id,project:p.id,action:'project_notification_rules_changed',before,after});
    return after;
  }));
}
