import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { pool } from './db';
import { workspaceId } from './core';

type Sql = Pick<PoolClient, 'query'>;
export type Audience = 'admin' | 'manager' | 'assignee';
type Message = {
  key: string; recipient: string; audience: Audience; kind: string; title: string; body: string;
  target?: string; project?: string; task?: string; summary?: string; state?: Record<string, unknown>;
};

export const managerScope = `EXISTS (
  SELECT 1 FROM project_members m JOIN projects p ON p.id=m.project_id
  WHERE m.user_id=$1 AND m.project_id=p_scope.id AND
    (m.role IN ('owner','project_manager') OR p.primary_manager_id=$1)
)`;

export const notificationScope = `
  n.recipient_id=$1 AND (
    (n.audience='admin' AND EXISTS (SELECT 1 FROM users WHERE id=$1 AND workspace_roles=ARRAY['admin']))
    OR (n.audience='manager' AND (
      (n.project_id IS NOT NULL AND EXISTS (SELECT 1 FROM projects p_scope WHERE p_scope.id=n.project_id AND ${managerScope}))
      OR (n.summary_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM daily_summaries s CROSS JOIN LATERAL unnest(s.project_ids) AS x(project_id)
        JOIN projects p_scope ON p_scope.id=x.project_id WHERE s.id=n.summary_id AND NOT ${managerScope}
      ))
    ))
    OR (n.audience='assignee' AND (n.task_id IS NULL OR EXISTS (
      SELECT 1 FROM tasks t JOIN project_members m ON m.project_id=t.project_id
      WHERE t.id=n.task_id AND t.assignee_id=$1 AND m.user_id=$1 AND m.role<>'viewer'
    )) AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements_text(coalesce(n.state->'tasks','[]')) AS x(task_id)
      WHERE NOT EXISTS (SELECT 1 FROM tasks t JOIN project_members m ON m.project_id=t.project_id
        WHERE t.id=x.task_id::uuid AND t.assignee_id=$1 AND m.user_id=$1 AND m.role<>'viewer')
    ))
  )`;

async function event(db: Sql, action: string, id: string, project?: string, task?: string, after?: object) {
  await db.query(
    `INSERT INTO activity_logs(workspace_id,project_id,task_id,entity_type,entity_id,action,new_values,correlation_id)
     VALUES ($1,$2,$3,'notification',$4,$5,$6,$7)`, [workspaceId,project,task,id,action,after,crypto.randomUUID()]);
}

async function enqueue(db: Sql, settings: Pick<Settings, "in_app" | "email">, message: Message) {
  const { rows: [opt] } = await db.query(
    `SELECT coalesce(pref.in_app,true) AS in_app,coalesce(pref.email,false) AS email
     FROM users u LEFT JOIN notification_preferences pref ON pref.user_id=u.id WHERE u.id=$1 AND u.access_granted AND NOT u.disabled`, [message.recipient]);
  if (!opt) return;
  const inbox = settings.in_app && opt.in_app;
  const email = settings.email && opt.email;
  const { rows: [row] } = await db.query(
    `INSERT INTO notifications(dedupe_key,recipient_id,kind,audience,project_id,task_id,summary_id,title,body,target,state,inbox)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(dedupe_key) DO NOTHING RETURNING id`,
    [message.key,message.recipient,message.kind,message.audience,message.project,message.task,message.summary,
      message.title,message.body,message.target ?? (message.task ? `task:${message.task}` : message.audience === 'assignee' ? 'mine' : 'managed'),
      message.state ?? {},inbox]);
  if (!row) return;
  await event(db,'notification_generated',row.id,message.project,message.task,{kind:message.kind});
  if (inbox) {
    await db.query(`INSERT INTO notification_deliveries(notification_id,channel,status,attempts,completed_at)
      VALUES($1,'in_app','sent',1,now())`,[row.id]);
    await event(db,'notification_sent',row.id,message.project,message.task,{channel:'in_app'});
  }
  if (email) await db.query("INSERT INTO notification_deliveries(notification_id,channel,status) VALUES($1,'email','pending')",[row.id]);
}

export async function notifyRegistration(db: Sql, user: { id:string; full_name:string; email:string }) {
  const { rows } = await db.query(
    `SELECT u.id FROM users u JOIN monitoring_settings s ON s.workspace_id=$1
     WHERE u.workspace_roles=ARRAY['admin'] AND s.in_app`, [workspaceId]);
  for (const admin of rows) {
    await enqueue(db, { in_app:true, email:false }, {
      key:`registration:${user.id}:${admin.id}`, recipient:admin.id, audience:'admin',
      kind:'account_registered', title:'New account registered',
      body:`${user.full_name} (${user.email}) registered. Review their workspace access.`,
      target:`access:${user.id}`
    });
  }
}

export const ruleNames = ['eod','reminders','escalations','events'] as const;
type Settings = {
  rules_enabled: Record<typeof ruleNames[number],boolean>;
  timezone: string; working_days: number[]; morning: string; afternoon: string; manager_eod: string; admin_eod: string;
  due_soon_days: number; blocker_hours: number; review_hours: number; overdue_hours: number;
  priority_thresholds: Record<string,Record<string,number>>; urgent_immediate: boolean; in_app: boolean; email: boolean; enabled: boolean; enabled_since: Date;
};
type Clock = { day: string; time: string; weekday: number };
type WatchedTask = {
  id: string; project_id: string; title: string; priority: string; status: string;
  assignee_id: string | null; responsible: string | null; due_date: string | null; episode: string; overdue_episode: string | null;
  blocker_hours: number; review_hours: number; overdue_hours: number; urgent_immediate: boolean;
  state_hours: number; overdue_hours_elapsed: number; due_soon: boolean; logged_today: boolean; updated_today: boolean;
};

async function activeTasks(db: Sql, settings: Settings, clock: Clock, now: Date): Promise<WatchedTask[]> {
  return (await db.query(
    `SELECT t.id,t.project_id,t.title,t.status,t.priority,a.user_id AS assignee_id,
      g.user_id AS responsible,t.due_date::text,coalesce(episode.id::text,t.id::text) AS episode,
      t.due_date::text || ':' || coalesce(reopened.id::text,'initial') AS overdue_episode,
      coalesce((r.priority_thresholds->t.priority->>'blocker_hours')::int,r.blocker_hours,($9::jsonb->t.priority->>'blocker_hours')::int,$4) AS blocker_hours,coalesce((r.priority_thresholds->t.priority->>'review_hours')::int,r.review_hours,($9::jsonb->t.priority->>'review_hours')::int,$5) AS review_hours,
      coalesce((r.priority_thresholds->t.priority->>'overdue_hours')::int,r.overdue_hours,($9::jsonb->t.priority->>'overdue_hours')::int,$6) AS overdue_hours,coalesce(r.urgent_immediate,$7) AS urgent_immediate,
      extract(epoch FROM ($1::timestamptz-coalesce(episode.occurred_at,t.updated_at)))/3600 AS state_hours,
      extract(epoch FROM ($1::timestamptz-greatest((t.due_date+1)::timestamp AT TIME ZONE $3,reopened.occurred_at)))/3600 AS overdue_hours_elapsed,
      coalesce(t.due_date <= $2::date+$8::int,false) AS due_soon,
      EXISTS (SELECT 1 FROM task_work_logs l WHERE l.task_id=t.id AND l.user_id=t.assignee_id AND l.work_date=$2) AS logged_today,
      EXISTS (SELECT 1 FROM activity_logs l WHERE l.task_id=t.id AND l.actor_id=t.assignee_id AND
        l.occurred_at >= ($2::date::timestamp AT TIME ZONE $3) AND l.action IN ('task_updated','start','block','resolve','submitted')) AS updated_today
    FROM tasks t JOIN projects p ON p.id=t.project_id
    LEFT JOIN project_members a ON a.project_id=p.id AND a.user_id=t.assignee_id AND a.role<>'viewer'
    LEFT JOIN project_members g ON g.project_id=p.id AND g.user_id=coalesce(t.manager_id,p.primary_manager_id) AND g.role IN ('owner','project_manager')
    LEFT JOIN project_notification_rules r ON r.project_id=p.id
    LEFT JOIN LATERAL (SELECT id,occurred_at FROM activity_logs l WHERE l.task_id=t.id AND l.entity_type='task'
      AND l.new_values->>'status'=t.status AND l.previous_values->>'status' IS DISTINCT FROM t.status
      ORDER BY occurred_at DESC,id DESC LIMIT 1) episode ON true
    LEFT JOIN LATERAL (SELECT id,occurred_at FROM activity_logs l WHERE l.task_id=t.id AND l.action='reopen'
      ORDER BY occurred_at DESC,id DESC LIMIT 1) reopened ON true
    WHERE p.status<>'archived' AND t.status NOT IN ('done','cancelled') ORDER BY
      CASE t.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,t.due_date NULLS LAST,t.id`,
    [now,clock.day,settings.timezone,settings.blocker_hours,settings.review_hours,settings.overdue_hours,
      settings.urgent_immediate,settings.due_soon_days,settings.priority_thresholds])).rows;
}

async function incidentMessages(db: Sql, settings: Settings, clock: Clock, tasks: WatchedTask[], admin: string | undefined) {
  for (const task of tasks) {
    const overdue = !!task.due_date && task.due_date < clock.day;
    const signals = [
      { active:task.status==='blocked', kind:'blocker', hours:Number(task.state_hours), threshold:task.blocker_hours, episode:task.episode },
      { active:task.status==='in_review', kind:'review', hours:Number(task.state_hours), threshold:task.review_hours, episode:task.episode },
      { active:overdue, kind:'overdue', hours:Number(task.overdue_hours_elapsed), threshold:task.overdue_hours, episode:task.overdue_episode }
    ];
    for (const signal of signals.filter(item => item.active)) {
      const body = signal.kind === 'overdue' ? `Review the overdue task ${task.title}.` :
        signal.kind === 'review' ? `${task.title} is awaiting a decision.` : `${task.title} needs help with a blocker.`;
      const state = { incident:signal.kind, episode:signal.episode };
      const base = { project:task.project_id,task:task.id,state,body };
      const daily = `${signal.kind}:${task.id}:${clock.day}`;
      if (settings.rules_enabled.reminders && signal.kind === 'overdue' && task.assignee_id && settings.working_days.includes(clock.weekday) && clock.time >= settings.morning) {
        await enqueue(db,settings,{...base,key:`${daily}:assignee:${task.assignee_id}`,recipient:task.assignee_id,
          audience:'assignee',kind:'overdue',title:'Task overdue'});
      }
      if (settings.rules_enabled.reminders && task.responsible && settings.working_days.includes(clock.weekday) && clock.time >= settings.morning &&
          (signal.kind === 'overdue' || signal.kind === 'review' && signal.hours >= Math.min(4,signal.threshold))) {
        await enqueue(db,settings,{...base,key:`${daily}:manager:${task.responsible}`,recipient:task.responsible,
          audience:'manager',kind:`${signal.kind}_reminder`,title:signal.kind==='review'?'Review reminder':'Task overdue'});
      }
      const urgent = task.priority==='urgent' && task.urgent_immediate && signal.kind!=='review';
      if (settings.rules_enabled.escalations && admin && (urgent || signal.hours >= signal.threshold)) await enqueue(db,settings,
        {...base,key:`escalation:${signal.kind}:${task.id}:${signal.episode}:${admin}`,
          recipient:admin,audience:'admin',kind:`${signal.kind}_escalation`,title:`${signal.kind === 'overdue' ? 'Overdue task' : signal.kind === 'review' ? 'Pending review' : 'Unresolved blocker'} escalated`});
    }
  }
}

async function taskEvents(db: Sql, settings: Settings, now: Date) {
  const { rows } = await db.query(
    `SELECT l.id,l.action,t.id AS task_id,t.project_id,t.title,t.status,t.assignee_id,current_state.id AS state_event,current_assignment.id AS assignment_event,
      coalesce(t.manager_id,p.primary_manager_id) AS responsible,l.new_values,l.previous_values
     FROM activity_logs l JOIN tasks t ON t.id=l.task_id JOIN projects p ON p.id=t.project_id
     LEFT JOIN LATERAL (SELECT id FROM activity_logs a WHERE a.task_id=t.id AND a.entity_type='task'
       AND a.new_values->>'status'=t.status AND a.previous_values->>'status' IS DISTINCT FROM t.status
       ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1) current_state ON true
     LEFT JOIN LATERAL (SELECT id FROM activity_logs a WHERE a.task_id=t.id AND a.entity_type='task'
       AND a.action IN ('task_created','task_reassigned') AND a.new_values->>'assignee_id'=t.assignee_id::text
       AND a.previous_values->>'assignee_id' IS DISTINCT FROM t.assignee_id::text
       ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1) current_assignment ON true
     WHERE l.entity_type='task' AND l.action IN ('task_created','task_reassigned','block','submitted','changes_requested','approved','overridden')
       AND l.occurred_at >= $1 AND l.occurred_at <= $2 AND NOT EXISTS (SELECT 1 FROM monitored_events e WHERE e.event_id=l.id)
     ORDER BY l.occurred_at,l.id LIMIT 500`, [settings.enabled_since,now]);
  for (const row of rows) {
    const manager = row.action === 'block' || row.action === 'submitted';
    const assigned = row.action === 'task_created' || row.action === 'task_reassigned';
    const approval = row.action === 'approved' || row.action === 'overridden';
    const expected = row.new_values?.status;
    const valid = assigned ? !['done','cancelled'].includes(row.status) &&
      row.assignment_event===row.id : expected===row.status && row.state_event===row.id;
    const recipient = manager ? row.responsible : row.assignee_id;
    if (settings.rules_enabled.events && recipient && valid) {
      const role = manager ? 'manager' : 'assignee';
      const title = assigned ? 'New task assignment' : approval ? 'Task approved' :
        row.action === 'block' ? 'Blocker reported' : row.action === 'submitted' ? 'Task ready for review' : 'Changes requested';
      const accessible = await db.query(`SELECT 1 FROM project_members m JOIN projects p ON p.id=m.project_id
        WHERE m.project_id=$1 AND m.user_id=$2 AND p.status<>'archived' AND
        CASE WHEN $3 THEN m.role IN ('owner','project_manager') ELSE m.role<>'viewer' END`,
        [row.project_id,recipient,manager]);
      if (accessible.rowCount) await enqueue(db,settings,{
        recipient,audience:role,kind:row.action,key:`event:${row.id}:${recipient}`,project:row.project_id,task:row.task_id,
        title,body:`${title} for ${row.title}.`,
        state:assigned ? { event:row.id,assignment:true } : { event:row.id,status:expected }
      });
    }
    await db.query('INSERT INTO monitored_events(event_id) VALUES($1) ON CONFLICT DO NOTHING',[row.id]);
  }
}

type ReportTask = { id: string; title: string; priority: string; project_id: string; status: string; due_date: string | null; approved: boolean };
const priorityRank: Record<string,number> = { urgent:0,high:1,medium:2,low:3 };

export function summarize(tasks: ReportTask[], day: string, projectCount: number) {
  const pending = tasks.filter(task => !['done','cancelled'].includes(task.status));
  const overdue = (task: ReportTask) => !!task.due_date && task.due_date < day;
  const counts = {
    active_projects:projectCount,done_today:tasks.filter(t => t.status==='done' && t.approved).length,
    pending:pending.length,in_progress:pending.filter(t => t.status==='in_progress').length,
    awaiting_review:pending.filter(t => t.status==='in_review').length,
    overdue:pending.filter(overdue).length,blocked:pending.filter(t => t.status==='blocked').length
  };
  const actions = pending.filter(t => t.status==='blocked' || t.status==='in_review' || overdue(t)).sort((a,b) =>
    priorityRank[a.priority]-priorityRank[b.priority] || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') ||
    a.id.localeCompare(b.id)).slice(0,3).map(task => ({
      task_id:task.id, project_id:task.project_id, title:task.title,
      action:task.status==='blocked'?'Resolve blocker':task.status==='in_review'?'Review':'Follow up on overdue task'
    }));
  return { counts,actions };
}

async function summaries(db: Sql, settings: Settings, clock: Clock, admin: string | undefined) {
  const groups: { id:string; role:'admin'|'manager'; projects:string[]; time:string }[] = [];
  if (admin && clock.time >= settings.admin_eod) {
    groups.push({ id:admin,role:'admin',projects:[],time:settings.admin_eod });
  }
  if (clock.time >= settings.manager_eod) {
    const { rows } = await db.query(
      `SELECT m.user_id AS id,array_agg(p.id ORDER BY p.id) AS projects FROM project_members m
       JOIN projects p ON p.id=m.project_id JOIN users u ON u.id=m.user_id
       WHERE (m.role IN ('owner','project_manager') OR p.primary_manager_id=m.user_id)
         AND u.workspace_roles<>ARRAY['admin']
       GROUP BY m.user_id ORDER BY m.user_id`);
    for (const row of rows) groups.push({ ...row,role:'manager',time:settings.manager_eod });
  }
  for (const group of groups) {
    if ((await db.query('SELECT 1 FROM daily_summaries WHERE recipient_id=$1 AND role=$2 AND reporting_day=$3',
      [group.id,group.role,clock.day])).rowCount) continue;
    const { rows: [window] } = await db.query(
      `SELECT (($1::date+$2::time) AT TIME ZONE $3) AS cutoff, ($1::date::timestamp AT TIME ZONE $3) AS day_start`,
      [clock.day,group.time,settings.timezone]);
    const { rows: atCutoff } = await db.query(
      `SELECT p.id,coalesce(a.previous_values->>'status',p.status) AS status FROM projects p
       LEFT JOIN LATERAL (SELECT previous_values FROM activity_logs l WHERE l.project_id=p.id AND l.entity_type='project'
         AND l.previous_values ? 'status' AND l.occurred_at>$2 ORDER BY occurred_at,id LIMIT 1) a ON true
       LEFT JOIN project_members m ON m.project_id=p.id AND m.user_id=$3
       LEFT JOIN LATERAL (SELECT previous_values FROM activity_logs l WHERE l.project_id=p.id AND l.entity_type='membership'
         AND l.entity_id=m.id AND l.occurred_at>$2 ORDER BY occurred_at,id LIMIT 1) ma ON true
       WHERE ($4 OR p.id=ANY($1::uuid[]) AND m.joined_at <= $2 AND
         coalesce(ma.previous_values->>'role',m.role) IN ('owner','project_manager'))
         AND p.created_at <= $2 AND coalesce(a.previous_values->>'status',p.status)<>'archived'
         AND p.status<>'archived' ORDER BY p.id`,[group.projects,window.cutoff,group.id,group.role==='admin']);
    if (group.role==='manager' && !atCutoff.length) continue;
    const projects = atCutoff.map(project => project.id);
    const { rows } = await db.query<ReportTask>(
      `SELECT t.id,t.project_id,coalesce(l.previous_values->>'title',t.title) AS title,
        coalesce(l.previous_values->>'priority',t.priority) AS priority,coalesce(l.previous_values->>'status',t.status) AS status,
        CASE WHEN l.previous_values ? 'due_date' THEN left(l.previous_values->>'due_date',10) ELSE t.due_date::text END AS due_date,
        EXISTS(SELECT 1 FROM activity_logs a WHERE a.task_id=t.id AND a.action IN ('approved','overridden')
          AND a.occurred_at >= $3 AND a.occurred_at <= $2) AS approved
       FROM tasks t LEFT JOIN LATERAL (
         SELECT previous_values FROM activity_logs a WHERE a.task_id=t.id AND a.entity_type='task'
           AND a.previous_values ? 'status' AND a.occurred_at>$2 ORDER BY occurred_at,id LIMIT 1
       ) l ON true WHERE t.project_id=ANY($1::uuid[]) AND t.created_at <= $2`,
      [projects,window.cutoff,window.day_start]);
    const { counts,actions } = summarize(rows,clock.day,atCutoff.filter(project => ['planning','active','on_hold'].includes(project.status)).length);
    const { rows: [summary] } = await db.query(
      `INSERT INTO daily_summaries(recipient_id,role,reporting_day,cutoff,project_ids,counts,actions)
       VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
      [group.id,group.role,clock.day,window.cutoff,projects,counts,JSON.stringify(actions)]);
    if (!summary) continue;
    const title = group.role === 'admin' ? 'Workspace end-of-day update' : 'Managed projects end-of-day update';
    const body = [
      `Active projects: ${counts.active_projects} · Done today: ${counts.done_today} · Pending: ${counts.pending}`,
      `In progress: ${counts.in_progress} · Awaiting review: ${counts.awaiting_review} · Overdue: ${counts.overdue} · Blocked: ${counts.blocked}`,
      ...actions.map(item => `${item.action}: ${item.title}`),
      ...(actions.length ? [] : ['No action required.'])
    ].join('\n');
    await enqueue(db,settings,{ key:`eod:${group.role}:${clock.day}:${group.id}`,recipient:group.id,
      audience:group.role,kind:'eod',title,body,summary:summary.id });
  }
}

async function contributorReminders(db: Sql, settings: Settings, clock: Clock, tasks: WatchedTask[]) {
  const groups = new Map<string,WatchedTask[]>();
  for (const task of tasks) {
    if (!task.assignee_id) continue;
    const group = groups.get(task.assignee_id) ?? [];
    group.push(task);
    groups.set(task.assignee_id,group);
  }
  // When a worker starts late, prefer the current afternoon reminder over the missed morning reminder.
  const period = clock.time >= settings.afternoon ? 'afternoon' : clock.time >= settings.morning ? 'morning' : null;
  if (!period) return;
  for (const [recipient,group] of groups) {
    const eligible = group.filter(task => period === 'morning'
      ? task.status!=='in_review' && (task.due_soon || task.priority==='urgent' || task.priority==='high')
      : ['todo','in_progress','changes_required','blocked'].includes(task.status) && !task.logged_today && !task.updated_today);
    const selected = eligible.slice(0,3);
    if (!selected.length) continue;
    const title = period === 'morning' ? 'Today’s priorities' : 'Work updates due';
    const body = [`${eligible.length} ${eligible.length===1?'task':'tasks'} need your attention.`,
      ...selected.map(task => `${task.title}${task.due_date ? ` · Due ${task.due_date}` : ''}`),
      period==='morning'?'Open My tasks to see the work queue.':'Log work, update progress, or report a blocker.'].join('\n');
    await enqueue(db,settings,{ key:`reminder:${period}:${clock.day}:${recipient}`,recipient,audience:'assignee',
      kind:`contributor_${period}`,title,body,state:{ tasks:selected.map(t => t.id),day:clock.day,period } });
  }
}

export async function generateMonitoring(now = new Date(), connectionPool: Pool = pool) {
  const db = await connectionPool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT id FROM tracker_workspace WHERE id=$1 FOR UPDATE',[workspaceId]);
    const { rows: [settings] } = await db.query<Settings>('SELECT * FROM monitoring_settings WHERE workspace_id=$1',[workspaceId]);
    if (settings?.enabled) {
      const { rows: [clock] } = await db.query<Clock>(
        `SELECT local::date::text AS day, local::time::text AS time,extract(isodow FROM local)::int AS weekday
         FROM (SELECT $1::timestamptz AT TIME ZONE $2 AS local) c`,[now,settings.timezone]);
      const { rows: [admin] } = await db.query("SELECT id FROM users WHERE workspace_roles=ARRAY['admin']");
      const tasks = await activeTasks(db,settings,clock,now);
      await taskEvents(db,settings,now);
      await incidentMessages(db,settings,clock,tasks,admin?.id);
      if (settings.working_days.includes(clock.weekday)) {
        if (settings.rules_enabled.reminders) await contributorReminders(db,settings,clock,tasks);
        if (settings.rules_enabled.eod) await summaries(db,settings,clock,admin?.id);
      }
    }
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

type Delivery = { id:string; recipient_id:string; title:string; body:string; target:string; task_id?:string; project_id?:string;
  kind:string; audience:Audience; state:{ incident?:string; episode?:string; status?:string; event?:string; assignment?:boolean; tasks?:string[]; day?:string };
  attempts:number; address:string; rules_enabled:Settings['rules_enabled']; timezone:string; enabled:boolean; email:boolean; opted_in:boolean; authorized:boolean };

async function stillRelevant(db: Sql, delivery: Delivery) {
  const category = delivery.kind==='eod' ? 'eod' : delivery.kind.endsWith('_escalation') ? 'escalations' :
    delivery.kind.startsWith('contributor_') || delivery.kind.endsWith('_reminder') || delivery.kind==='overdue' ? 'reminders' : 'events';
  if (!delivery.enabled || !delivery.email || !delivery.opted_in || !delivery.authorized || !delivery.rules_enabled[category]) return false;
  const { state } = delivery;
  if (state.tasks?.length) {
    const { rows: [check] } = await db.query(
      `SELECT count(*)::int AS count FROM tasks t JOIN projects p ON p.id=t.project_id
       JOIN project_members m ON m.project_id=t.project_id AND m.user_id=t.assignee_id AND m.role<>'viewer'
       WHERE t.id=ANY($1::uuid[]) AND t.assignee_id=$2 AND p.status<>'archived'
       AND t.status NOT IN ('done','cancelled') AND (now() AT TIME ZONE $3)::date=$4::date
       AND ($5 OR t.status<>'in_review' AND NOT EXISTS (
         SELECT 1 FROM task_work_logs l WHERE l.task_id=t.id AND l.user_id=$2 AND l.work_date=$4::date
       ) AND NOT EXISTS (
         SELECT 1 FROM activity_logs a WHERE a.task_id=t.id AND a.actor_id=$2 AND
           (a.occurred_at AT TIME ZONE $3)::date=$4::date AND a.action IN ('task_updated','start','block','resolve','submitted')
       ))`,[state.tasks,delivery.recipient_id,delivery.timezone,state.day,delivery.kind==='contributor_morning']);
    return check.count===state.tasks.length;
  }
  if (!delivery.task_id) return true;
  const { rows: [task] } = await db.query(
    `SELECT t.status,t.due_date::text,p.status AS project_status,coalesce(t.manager_id,p.primary_manager_id) AS responsible,
       (now() AT TIME ZONE $2)::date::text AS today,coalesce(e.id::text,t.id::text) AS episode,assignment.id AS assignment_event,
       t.due_date::text || ':' || coalesce(reopened.id::text,'initial') AS overdue_episode
     FROM tasks t JOIN projects p ON p.id=t.project_id
     LEFT JOIN LATERAL (SELECT id FROM activity_logs a WHERE a.task_id=t.id AND a.entity_type='task'
       AND a.new_values->>'status'=t.status AND a.previous_values->>'status' IS DISTINCT FROM t.status
       ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1) e ON true
     LEFT JOIN LATERAL (SELECT id FROM activity_logs a WHERE a.task_id=t.id AND a.entity_type='task'
       AND a.action IN ('task_created','task_reassigned') AND a.new_values->>'assignee_id'=t.assignee_id::text
       AND a.previous_values->>'assignee_id' IS DISTINCT FROM t.assignee_id::text
       ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1) assignment ON true
     LEFT JOIN LATERAL (SELECT id FROM activity_logs l WHERE l.task_id=t.id AND l.action='reopen'
       ORDER BY occurred_at DESC,id DESC LIMIT 1) reopened ON true WHERE t.id=$1`,[delivery.task_id,delivery.timezone]);
  if (!task || task.project_status==='archived' || delivery.audience==='manager' && task.responsible!==delivery.recipient_id) return false;
  if (state.incident==='overdue') return task.overdue_episode===state.episode && !!task.due_date && task.due_date < task.today && !['done','cancelled'].includes(task.status);
  if (state.incident) return task.episode===state.episode && task.status===(state.incident==='blocker'?'blocked':'in_review');
  if (state.assignment) return task.assignment_event===state.event && !['done','cancelled'].includes(task.status);
  return !state.status || task.status===state.status && task.episode===state.event;
}

async function completeDelivery(connectionPool: Pool,id: string, claim: string, outcome: 'sent'|'retry'|'failed'|'suppressed', delivery: Delivery) {
  const db = await connectionPool.connect();
  try {
    await db.query('BEGIN');
    const result = await db.query(
      `UPDATE notification_deliveries SET status=$3,claim_id=NULL,
        next_attempt_at=now()+make_interval(mins => (5 * power(2, attempts-1))::int),
        completed_at=CASE WHEN $3='retry' THEN NULL ELSE now() END
       WHERE notification_id=$1 AND channel='email' AND claim_id=$2`,[id,claim,outcome]);
    if (result.rowCount) await event(db,`notification_${outcome}`,id,delivery.project_id,delivery.task_id,{channel:'email',attempt:delivery.attempts});
    await db.query('COMMIT');
  } catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { db.release(); }
}

export function monitoringEmailConfig() {
  try {
    const endpoint = new URL(process.env.MONITORING_EMAIL_WEBHOOK ?? '');
    const app = new URL(process.env.MONITORING_APP_URL ?? '');
    if (endpoint.protocol==='https:' && ['https:','http:'].includes(app.protocol) &&
        !endpoint.username && !endpoint.password && !app.username && !app.password) return { endpoint,app };
  } catch { /* Email is optional. */ }
  return null;
}

export async function deliverMonitoring(connectionPool: Pool = pool,send: typeof fetch = fetch) {
  const config = monitoringEmailConfig();
  if (!config) return;
  const claim = crypto.randomUUID();
  for (let i=0;i<25;i++) {
    const { rows: [job] } = await connectionPool.query(
      `UPDATE notification_deliveries d SET status='sending',attempts=attempts+1,claim_id=$1,next_attempt_at=now()+interval '5 minutes'
       WHERE (notification_id,channel)=(
         SELECT notification_id,channel FROM notification_deliveries WHERE channel='email' AND
           status IN ('pending','retry','sending') AND next_attempt_at<=now()
         ORDER BY next_attempt_at,notification_id FOR UPDATE SKIP LOCKED LIMIT 1
       ) RETURNING notification_id,attempts`,[claim]);
    if (!job) return;
    const { rows: [owner] } = await connectionPool.query('SELECT recipient_id FROM notifications WHERE id=$1',[job.notification_id]);
    const { rows: [delivery] } = await connectionPool.query<Delivery>(
      `SELECT n.*,u.email AS address,$4::int AS attempts,s.enabled,s.email,s.timezone,s.rules_enabled,
       coalesce(pref.email,false) AS opted_in,(u.access_granted AND NOT u.disabled AND (${notificationScope})) AS authorized
       FROM notifications n JOIN users u ON u.id=n.recipient_id JOIN monitoring_settings s ON s.workspace_id=$3
       LEFT JOIN notification_preferences pref ON pref.user_id=n.recipient_id WHERE n.id=$2`,
      [owner.recipient_id,job.notification_id,workspaceId,job.attempts]);
    if (job.attempts>5) {
      await completeDelivery(connectionPool,delivery.id,claim,'failed',delivery);
      continue;
    }
    if (!await stillRelevant(connectionPool,delivery)) {
      await completeDelivery(connectionPool,delivery.id,claim,'suppressed',delivery);
      continue;
    }
    let outcome: 'sent'|'retry'|'failed' = job.attempts >= 5 ? 'failed' : 'retry';
    try {
      const target = new URL(config.app);
      target.searchParams.set('notification',delivery.id);
      const result = await send(config.endpoint,{ method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
        headers:{'Content-Type':'application/json','Idempotency-Key':delivery.id,
          ...(process.env.MONITORING_EMAIL_TOKEN ? { Authorization:`Bearer ${process.env.MONITORING_EMAIL_TOKEN}` } : {})},
        body:JSON.stringify({to:delivery.address,subject:delivery.title,
          text:`${delivery.body}\nOpen tracker: ${target}`}) });
      if (result.ok) outcome='sent';
      else if (result.status >= 400 && result.status<500 && ![408,429].includes(result.status)) outcome='failed';
      await result.body?.cancel().catch(() => {});
    } catch { /* The durable retry state handles transient transport errors. */ }
    await completeDelivery(connectionPool,delivery.id,claim,outcome,delivery);
  }
}
