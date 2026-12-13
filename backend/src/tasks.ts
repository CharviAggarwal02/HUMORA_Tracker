import { describeActivity } from './activity';
import type { Express, Response } from 'express';
import type { PoolClient } from 'pg';
import { pool } from './db';
import {
  accountAccessStatus, audit, read, write, requireThat, note, validDate, validId, overdue, isAdmin,
  projectAccess, taskAccess, projectScope, type User
} from './core';

const priorities = ['low', 'medium', 'high', 'urgent'];
const detailFields = ['title','description','priority','assignee_id','manager_id','start_date','due_date','node_id'];
const inactive = ['done','cancelled'];

async function validateDetails(db: PoolClient, projectId: string, fields: Record<string, any>) {
  if ('title' in fields) {
    fields.title = note(fields.title);
    requireThat(fields.title && fields.title.length <= 220, 400, 'Enter a task title of up to 220 characters');
  }
  if ('description' in fields) requireThat(fields.description === null || typeof fields.description === 'string', 400, 'Enter a description');
  if ('priority' in fields) requireThat(priorities.includes(fields.priority), 400, 'Select a valid priority');
  if ('due_date' in fields) requireThat(validDate(fields.due_date), 400, 'Select a valid due date');
  if ('start_date' in fields) requireThat(fields.start_date === null || validDate(fields.start_date), 400, 'Select a valid start date');
  for (const key of ['assignee_id','manager_id']) {
    if (!(key in fields)) continue;
    requireThat(validId(fields[key]), 400, key === 'assignee_id' ? 'Select an assignee' : 'Select a responsible manager');
    const { rows: [member] } = await db.query(
      `SELECT m.role FROM project_members m JOIN users u ON u.id=m.user_id
       WHERE m.project_id=$1 AND m.user_id=$2 AND u.access_granted AND NOT u.disabled`,
      [projectId, fields[key]]);
    requireThat(member && (key === 'assignee_id' ? member.role !== 'viewer' : ['owner','project_manager'].includes(member.role)),
      400, key === 'assignee_id' ? 'Select an active assignee in this project' : 'Select an active responsible manager in this project');
  }
  if ('node_id' in fields && fields.node_id !== null) {
    requireThat(validId(fields.node_id), 400, 'Select a valid hierarchy node');
    requireThat((await db.query('SELECT 1 FROM project_nodes WHERE project_id=$1 AND id=$2', [projectId, fields.node_id])).rowCount,
      400, 'Hierarchy node must belong to this project');
  }
}

async function updateTask(db: PoolClient, id: string, version: number, fields: Record<string, unknown>) {
  const keys = Object.keys(fields);
  const set = keys.map((key, index) => `${key}=$${index + 1}`).join(',');
  const { rows: [after] } = await db.query(
    `UPDATE tasks SET ${set},version=version+1,updated_at=now() WHERE id=$${keys.length + 1} AND version=$${keys.length + 2}
     RETURNING *,due_date::text,start_date::text`, [...Object.values(fields), id, version]);
  requireThat(after, 409, 'Task changed. Refresh and try again');
  return after;
}

export async function applyTaskChanges(db: PoolClient, res: Response, task: {
  id: string; project_id: string; version: number; status: string;
}, changes: Record<string, unknown>, reason?: string) {
  if ('assignee_id' in changes) requireThat(task.status !== 'in_review', 409, 'Return the submission for changes before reassigning it');
  const after = await updateTask(db, task.id, task.version, changes);
  const action = 'assignee_id' in changes || 'manager_id' in changes ? 'task_reassigned' : 'task_updated';
  await audit(db, res, { type: 'task', id: task.id, task: task.id, project: task.project_id, action, before: task, after, reason: reason });
  if ('assignee_id' in changes) {
    const { rows: [request] } = await db.query(
      `UPDATE task_action_requests SET decision='superseded',decided_by=$2,decision_reason='Assignment changed'
       WHERE task_id=$1 AND decision IS NULL RETURNING *`,[task.id,res.locals.user.id]);
    if (request) await audit(db,res,{type:'task_action_request',id:request.id,task:task.id,project:task.project_id,
      action:'task_action_superseded',after:request,reason:'Assignment changed'});
  }
  if ('due_date' in changes || 'assignee_id' in changes) await closeDeadlineRequest(db,res,task,task.project_id,'Assignment or deadline changed');
  return after;
}

const transitions: Record<string, [string, string[], 'worker' | 'manager' | 'admin', boolean]> = {
  start: ['in_progress', ['todo','changes_required'], 'worker', false],
  block: ['blocked', ['todo','in_progress','changes_required'], 'worker', true],
  resolve: ['in_progress', ['blocked'], 'worker', false],
  submit: ['in_review', ['in_progress'], 'worker', false],
  approve: ['done', ['in_review'], 'manager', false],
  request_changes: ['changes_required', ['in_review'], 'manager', true],
  cancel: ['cancelled', ['todo','in_progress','blocked','in_review','changes_required'], 'manager', true],
  reopen: ['in_progress', ['done','cancelled'], 'manager', true],
  override: ['done', ['todo','in_progress','blocked','in_review','changes_required'], 'admin', true]
};
const reviewActions: Record<string, string> = {
  submit: 'submitted', approve: 'approved', request_changes: 'changes_requested', override: 'overridden'
};

export function registerTasks(app: Express) {
  app.get('/api/tasks', read(async (req, res) => {
    const { projectId, view } = req.query;
    requireThat(projectId === undefined || validId(projectId), 400, 'A valid project ID is required');
    requireThat(view === undefined || view === 'mine' || view === 'managed', 400, 'Select a valid task view');
    if (projectId !== undefined) await projectAccess(pool, res, projectId);
    const user: User = res.locals.user;
    res.json((await pool.query(`
      SELECT t.*,t.due_date::text,t.start_date::text,${overdue} AS overdue,p.name AS project_name,p.status AS project_status,u.full_name AS assignee_name,
        g.full_name AS manager_name,n.title AS topic_title,p.can_manage,
        ${accountAccessStatus('u')} AS assignee_access,${accountAccessStatus('g')} AS manager_access,
        tracker_today()::text AS workspace_day,
        (t.created_at AT TIME ZONE coalesce((SELECT timezone FROM monitoring_settings LIMIT 1),'Asia/Kolkata'))::date::text AS created_day,
        CASE WHEN p.can_manage OR t.assignee_id=$1 THEN EXISTS (
          SELECT 1 FROM deadline_requests d WHERE d.task_id=t.id AND d.decision IS NULL
        ) ELSE false END AS extension_pending,
        CASE WHEN p.can_manage OR t.assignee_id=$1 THEN (
          SELECT r.action FROM task_action_requests r WHERE r.task_id=t.id AND r.decision IS NULL LIMIT 1
        ) END AS pending_action,
        ARRAY(SELECT (l.occurred_at AT TIME ZONE coalesce((SELECT timezone FROM monitoring_settings LIMIT 1),'Asia/Kolkata'))::date::text
          FROM activity_logs l WHERE l.task_id=t.id AND l.project_id=p.id AND l.entity_type='task'
          AND l.action IN ('approved','overridden')
          ORDER BY l.occurred_at) AS completion_days
      FROM (${projectScope}) p JOIN tasks t ON t.project_id=p.id
      LEFT JOIN users u ON u.id=t.assignee_id LEFT JOIN users g ON g.id=t.manager_id
      LEFT JOIN project_nodes n ON n.id=t.node_id AND n.project_id=p.id
      WHERE ($3::uuid IS NULL OR p.id=$3) AND (p.can_view_all OR t.assignee_id=$1)
        AND (NOT $4 OR t.assignee_id=$1) AND (NOT $5 OR p.can_manage)
      ORDER BY CASE t.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,
      t.due_date NULLS LAST,t.id`, [user.id,isAdmin(user),projectId ?? null,view === 'mine',view === 'managed'])).rows);
  }));

  app.get('/api/tasks/:taskId',read(async (req,res) => {
    const { task,project } = await taskAccess(pool,res,req.params.taskId);
    const { rows: [names] } = await pool.query(
      `SELECT u.full_name AS assignee_name,g.full_name AS manager_name,n.title AS topic_title,
        ${accountAccessStatus('u')} AS assignee_access,${accountAccessStatus('g')} AS manager_access
       FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id LEFT JOIN users g ON g.id=t.manager_id
       LEFT JOIN project_nodes n ON n.id=t.node_id AND n.project_id=t.project_id WHERE t.id=$1`, [task.id]);
    res.json({ ...task,...names,project_name:project.name,project_status:project.status,can_manage:project.can_manage });
  }));

  app.post('/api/tasks', write(async (req, res, db) => {
    const { project_id, title, assignee_id, manager_id, due_date, start_date = null,
      description = null, node_id = null, priority = 'medium', status = 'todo' } = req.body ?? {};
    const p = await projectAccess(db, res, project_id, true);
    requireThat(p.status !== 'archived', 409, 'Project is archived');
    requireThat(status === 'todo', 400, 'New tasks start in To do');
    requireThat(validId(assignee_id), 400, 'Select an assignee');
    const { rows: [member] } = await db.query('SELECT reporting_manager_id FROM project_members WHERE project_id=$1 AND user_id=$2',
      [p.id, assignee_id]);
    const fields = { title, description, priority, assignee_id, manager_id: manager_id ?? member?.reporting_manager_id ?? p.primary_manager_id,
      start_date, due_date, node_id };
    await validateDetails(db, p.id, fields);
    requireThat(!start_date || !due_date || start_date <= due_date, 400, 'Due date must be on or after the start date');
    const { rows: [task] } = await db.query(
      `INSERT INTO tasks(project_id,title,description,priority,assignee_id,manager_id,start_date,due_date,node_id,created_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *,due_date::text,start_date::text`,
      [p.id,...Object.values(fields),res.locals.user.id]);
    await audit(db, res, { type: 'task', id: task.id, task: task.id, project: p.id, action: 'task_created', after: task });
    return task;
  }, 201));

  app.patch('/api/tasks/:taskId', write(async (req, res, db) => {
    const { task, project, own } = await taskAccess(db, res, req.params.taskId, true);
    requireThat(project.status !== 'archived', 409, 'Project is archived');
    const { version, reason, ...fields } = req.body ?? {};
    requireThat(Number.isInteger(version), 400, 'Task version is required');
    requireThat(version === task.version, 409, 'Task changed. Refresh and try again');
    const keys = Object.keys(fields);
    requireThat(keys.length && keys.every(key => detailFields.includes(key) || key === 'progress'), 400, 'Use a workflow action to change status');
    requireThat(project.can_manage || own && keys.every(key => key === 'progress'), 403, 'Task management access required');
    if ('progress' in fields) {
      requireThat(['in_progress','blocked'].includes(task.status), 409, 'Progress can be updated during execution');
      requireThat(Number.isInteger(fields.progress) && fields.progress >= 0 && fields.progress <= 100, 400, 'Enter progress from 0 to 100');
    }
    const changes = Object.fromEntries(keys.filter(key => fields[key] !== task[key]).map(key => [key, fields[key]]));
    if (!Object.keys(changes).length) return task;
    requireThat(!('due_date' in changes) || note(reason), 400, 'Explain the deadline change');
    await validateDetails(db, project.id, changes);
    const start = 'start_date' in changes ? changes.start_date : task.start_date;
    const due = changes.due_date ?? task.due_date;
    requireThat(!start || !due || start <= due, 400, 'Due date must be on or after the start date');
    return applyTaskChanges(db, res, task, changes, note(reason) || undefined);
  }));

  app.post('/api/tasks/:taskId/transitions', write(async (req, res, db) => {
    const { task, project, own } = await taskAccess(db, res, req.params.taskId, true);
    requireThat(project.status !== 'archived', 409, 'Project is archived');
    const { action, version, reason, evidence_url } = req.body ?? {};
    requireThat(typeof action === 'string' && Object.hasOwn(transitions, action) && Number.isInteger(version),
      400, 'Select a workflow action and supply the task version');
    const [status, from, permission, needsReason] = transitions[action];
    const admin = isAdmin(res.locals.user);
    requireThat(permission === 'admin' ? admin : permission === 'manager' ? project.can_manage :
      action === 'submit' ? own : own || project.can_manage, 403, 'Action is outside your task permissions');
    requireThat(action !== 'approve' || !own, 403, 'An assignee cannot approve their own submission. An admin may record an override.');
    requireThat(version === task.version && from.includes(task.status), 409, 'Action is unavailable in the current task state');
    const explanation = note(reason);
    requireThat(!needsReason || explanation, 400, 'Enter a reason or review feedback');
    const evidence = note(evidence_url);
    if (evidence_url) {
      let parsed: URL | undefined;
      try { parsed = new URL(evidence); } catch { /* validated below */ }
      requireThat(action === 'submit' && parsed && ['https:','http:'].includes(parsed.protocol) && !parsed.username && !parsed.password,
        400, 'Use an HTTP or HTTPS evidence link');
    }
    const after = await updateTask(db, task.id, version, { status, ...(status === 'done' ? { progress: 100 } :
      action === 'reopen' && task.progress === 100 ? { progress: 0 } : {}) });
    const reviewAction = Object.hasOwn(reviewActions, action) ? reviewActions[action] : undefined;
    if (reviewAction) {
      await db.query('INSERT INTO task_reviews(task_id,actor_id,action,note,evidence_url) VALUES($1,$2,$3,$4,$5)',
        [task.id,res.locals.user.id,reviewAction,explanation || null,evidence || null]);
    }
    await audit(db, res, { type: 'task', id: task.id, task: task.id, project: project.id,
      action: reviewAction ?? action, before: task, after, reason: explanation || undefined });
    if (action === 'cancel' || action === 'reopen' || status === 'done') {
      const { rows: [request] } = await db.query(
        `UPDATE task_action_requests SET decision=CASE WHEN action=$2 THEN 'approved' ELSE 'superseded' END,
          decided_by=$3,decision_reason=$4 WHERE task_id=$1 AND decision IS NULL RETURNING *`,
        [task.id,action,res.locals.user.id,explanation || 'Task state changed']);
      if (request) await audit(db,res,{ type:'task_action_request',id:request.id,task:task.id,project:project.id,
        action:`task_action_${request.decision}`,after:request,reason:request.decision_reason });
    }
    if (inactive.includes(status)) await closeDeadlineRequest(db,res,task,project.id,'Task closed');
    return after;
  }));

  app.get('/api/tasks/:taskId/dependencies', read(async (req, res) => {
    const { task, project } = await taskAccess(pool,res,req.params.taskId);
    const { rows } = await pool.query(
      `SELECT t.id,t.title,t.status FROM task_dependencies d JOIN tasks t ON t.id=d.depends_on_task_id
       WHERE d.task_id=$1 AND t.project_id=$2 AND ($3 OR t.assignee_id=$4) ORDER BY t.title`,
      [task.id,project.id,project.can_view_all,res.locals.user.id]);
    res.json(rows);
  }));

  for (const method of ['put','delete'] as const) {
    app[method]('/api/tasks/:taskId/dependencies/:dependencyId', write(async (req,res,db) => {
      const { task, project } = await taskAccess(db,res,req.params.taskId,true);
      requireThat(project.can_manage, 403, 'Project management access required');
      requireThat(project.status !== 'archived', 409, 'Project is archived');
      const dependency = validId(req.params.dependencyId) ? req.params.dependencyId.toLowerCase() : null;
      requireThat(dependency && task.id !== dependency, 400, 'Select another task in this project');
      requireThat((await db.query('SELECT 1 FROM tasks WHERE id=$1 AND project_id=$2',[dependency,project.id])).rowCount,
        400, 'Select another task in this project');
      if (method === 'put') {
        const cycle = await db.query(`WITH RECURSIVE reachable(id) AS (
          SELECT depends_on_task_id FROM task_dependencies WHERE task_id=$1
          UNION SELECT d.depends_on_task_id FROM task_dependencies d JOIN reachable r ON d.task_id=r.id
        ) SELECT 1 FROM reachable WHERE id=$2`,[dependency,task.id]);
        requireThat(!cycle.rowCount,409,'That dependency would create a cycle');
      }
      const { rows: [change] } = await db.query(method === 'put'
        ? 'INSERT INTO task_dependencies(task_id,depends_on_task_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING *'
        : 'DELETE FROM task_dependencies WHERE task_id=$1 AND depends_on_task_id=$2 RETURNING *',[task.id,dependency]);
      if (change) await audit(db,res,{ type:'task', id:task.id, task:task.id, project:project.id,
        action:method === 'put' ? 'dependency_added' : 'dependency_removed',
        ...(method === 'put' ? { after:change } : { before:change }) });
      return { ok:true };
    }));
  }

  app.get('/api/tasks/:taskId/activity', read(async (req, res) => {
    const { task, project, own } = await taskAccess(pool, res, req.params.taskId);
    requireThat(own || project.can_manage, 403, 'Task history access denied');
    const [events,reviews,requests,comments,actions] = await Promise.all([
      pool.query(`SELECT a.*,u.full_name AS actor_name FROM activity_logs a LEFT JOIN users u ON u.id=a.actor_id
        WHERE a.task_id=$1 AND a.project_id=$2
          AND ($3 OR a.entity_type NOT IN ('notification','security','auth') AND a.action<>'access_denied')
        ORDER BY a.occurred_at DESC,a.id DESC LIMIT 200`, [task.id,project.id,isAdmin(res.locals.user)]),
      pool.query(`SELECT r.*,u.full_name AS actor_name FROM task_reviews r JOIN users u ON u.id=r.actor_id
        WHERE r.task_id=$1 ORDER BY r.created_at DESC,r.id DESC`, [task.id]),
      pool.query('SELECT *,requested_date::text FROM deadline_requests WHERE task_id=$1 ORDER BY created_at DESC,id DESC', [task.id]),
      pool.query(`SELECT c.*,u.full_name AS actor_name FROM task_comments c LEFT JOIN users u ON u.id=c.user_id
        WHERE c.task_id=$1 ORDER BY c.created_at DESC,c.id DESC`, [task.id]),
      pool.query('SELECT * FROM task_action_requests WHERE task_id=$1 ORDER BY created_at DESC,id DESC', [task.id])
    ]);
    res.json({ events: await describeActivity(events.rows,res.locals.user.id), reviews: reviews.rows, deadline_requests: requests.rows, comments: comments.rows, action_requests: actions.rows });
  }));

  app.post('/api/tasks/:taskId/comments', write(async (req, res, db) => {
    const { task, project } = await taskAccess(db, res, req.params.taskId, true);
    requireThat(project.status !== 'archived', 409, 'Project is archived');
    const body = note(req.body?.body);
    requireThat(body, 400, 'Enter a comment of up to 2000 characters');
    const { rows: [comment] } = await db.query('INSERT INTO task_comments(task_id,user_id,body) VALUES($1,$2,$3) RETURNING *',
      [task.id,res.locals.user.id,body]);
    await audit(db, res, { type: 'comment', id: comment.id, task: task.id, project: project.id, action: 'comment_added', after: comment });
    return comment;
  }, 201));

  app.post('/api/tasks/:taskId/action-requests', write(async (req,res,db) => {
    const { task,project,own } = await taskAccess(db,res,req.params.taskId,true);
    requireThat(own,403,'Only the assignee can submit this request');
    requireThat(project.status !== 'archived',409,'Project is archived');
    const { action,reason } = req.body ?? {};
    const explanation = note(reason);
    requireThat(['cancel','reopen'].includes(action) && explanation,400,'Select a request and explain it');
    requireThat(transitions[action][1].includes(task.status),409,'The request is unavailable in the current task state');
    const { rows: [request] } = await db.query(
      'INSERT INTO task_action_requests(task_id,requested_by,action,reason) VALUES($1,$2,$3,$4) RETURNING *',
      [task.id,res.locals.user.id,action,explanation]);
    await audit(db,res,{ type:'task_action_request',id:request.id,task:task.id,project:project.id,
      action:`${action}_requested`,after:request,reason:explanation });
    return request;
  },201));

  app.post('/api/tasks/:taskId/action-requests/:requestId/reject', write(async (req,res,db) => {
    const { task,project } = await taskAccess(db,res,req.params.taskId,true);
    requireThat(project.can_manage,403,'Project management access required');
    requireThat(project.status !== 'archived',409,'Project is archived');
    const reason = note(req.body?.reason);
    requireThat(validId(req.params.requestId) && reason,400,'Enter a rejection reason');
    const { rows: [request] } = await db.query(
      `UPDATE task_action_requests SET decision='rejected',decided_by=$1,decision_reason=$2
       WHERE id=$3 AND task_id=$4 AND decision IS NULL RETURNING *`,
      [res.locals.user.id,reason,req.params.requestId,task.id]);
    requireThat(request,409,'Request is unavailable or already decided');
    await audit(db,res,{ type:'task_action_request',id:request.id,task:task.id,project:project.id,
      action:'task_action_rejected',after:request,reason });
    return request;
  }));

  app.post('/api/tasks/:taskId/deadline-requests', write(async (req, res, db) => {
    const { task, project, own } = await taskAccess(db, res, req.params.taskId, true);
    requireThat(own, 403, 'Only the assignee can request an extension');
    requireThat(project.status !== 'archived' && !inactive.includes(task.status), 409, 'Task is closed');
    const { requested_date, reason } = req.body ?? {};
    const explanation = note(reason);
    requireThat(validDate(requested_date) && requested_date > (task.due_date ?? task.start_date ?? '') && explanation,
      400, 'Choose a later date and explain the request');
    const { rows: [after] } = await db.query(
      'INSERT INTO deadline_requests(task_id,requested_by,requested_date,reason) VALUES($1,$2,$3,$4) RETURNING *',
      [task.id,res.locals.user.id,requested_date,explanation]);
    await audit(db, res, { type: 'deadline_request', id: after.id, task: task.id, project: project.id, action: 'extension_requested', after, reason: explanation });
    return after;
  }, 201));

  app.post('/api/tasks/:taskId/deadline-requests/:requestId/decision', write(async (req, res, db) => {
    const { task, project } = await taskAccess(db, res, req.params.taskId, true);
    requireThat(project.can_manage, 403, 'Project management access required');
    requireThat(project.status !== 'archived' && !inactive.includes(task.status), 409, 'Task is closed');
    const { decision, reason } = req.body ?? {};
    const explanation = note(reason);
    requireThat(validId(req.params.requestId) && ['approved','rejected'].includes(decision) && explanation, 400, 'Select a decision and enter a reason');
    const { rows: [before] } = await db.query('SELECT *,requested_date::text FROM deadline_requests WHERE id=$1 AND task_id=$2',
      [req.params.requestId,task.id]);
    requireThat(before && !before.decision, 409, 'Request is unavailable or already decided');
    let updatedTask = task;
    if (decision === 'approved') {
      requireThat(before.requested_date > (task.due_date ?? '') && before.requested_date >= (task.start_date ?? ''), 409, 'Requested date is no longer valid');
      updatedTask = await updateTask(db,task.id,task.version,{ due_date: before.requested_date });
      await audit(db,res,{ type:'task', id:task.id, task:task.id, project:project.id, action:'deadline_changed', before:task, after:updatedTask, reason:explanation });
    }
    const { rows: [after] } = await db.query(
      'UPDATE deadline_requests SET decision=$1,decided_by=$2,decision_reason=$3 WHERE id=$4 RETURNING *',
      [decision,res.locals.user.id,explanation,before.id]);
    await audit(db,res,{ type:'deadline_request', id:after.id, task:task.id, project:project.id, action:`extension_${decision}`, before, after, reason:explanation });
    return { request: after, task: updatedTask };
  }));

  app.get('/api/projects/:projectId/work-logs', read(async (req, res) => {
    const p = await projectAccess(pool, res, req.params.projectId);
    requireThat(validDate(req.query.date), 400, 'A valid work date is required');
    res.json((await pool.query(
      `SELECT l.id,l.work_date::text,l.minutes,l.note,t.title AS task_title,u.full_name AS author
       FROM task_work_logs l JOIN tasks t ON t.id=l.task_id LEFT JOIN users u ON u.id=l.user_id
       WHERE t.project_id=$1 AND l.work_date=$2 AND ($3 OR t.assignee_id=$4)
       ORDER BY l.created_at DESC,l.id`, [p.id,req.query.date,p.can_view_all,res.locals.user.id])).rows);
  }));

  app.post('/api/tasks/:taskId/work-logs', write(async (req, res, db) => {
    const { task, project } = await taskAccess(db, res, req.params.taskId, true);
    requireThat(project.status !== 'archived', 409, 'Project is archived');
    const { work_date, minutes, note: summary } = req.body ?? {};
    requireThat(validDate(work_date) && Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440 && note(summary),
      400, 'Enter a work date, 1–1440 minutes and a note of up to 2000 characters');
    const { rows: [log] } = await db.query(
      'INSERT INTO task_work_logs(task_id,user_id,work_date,minutes,note) VALUES($1,$2,$3,$4,$5) RETURNING id',
      [task.id,res.locals.user.id,work_date,minutes,note(summary)]);
    await audit(db,res,{ type:'work_log', id:log.id, task:task.id, project:project.id,
      action:'work_logged', after:{ work_date,minutes,note:note(summary) } });
    return log;
  }, 201));
}

async function closeDeadlineRequest(db: PoolClient, res: Parameters<typeof audit>[1], task: { id: string }, project: string, reason: string) {
  const { rows: [after] } = await db.query(
    "UPDATE deadline_requests SET decision='superseded',decided_by=$2,decision_reason=$3 WHERE task_id=$1 AND decision IS NULL RETURNING *",
    [task.id,res.locals.user.id,reason]);
  if (after) await audit(db,res,{ type:'deadline_request', id:after.id, task:task.id, project,
    action:'extension_superseded', after, reason });
}
