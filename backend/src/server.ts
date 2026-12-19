import { decryptPassword, encryptPassword, verifyManagedPassword } from './managed-password';
import { registerRecovery } from './recovery';
import { describeActivity } from './activity';
import { notifyRegistration } from './monitoring';
import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from './db';
import {
  workspaceId, accountAccessStatus, isAdmin, canCreateProject, validId, validDate, note, audit, read, write, requireThat,
  HttpError, projectScope, projectAccess, overdue, activeTask, userFields,
  type User, type WorkspaceRole
} from './core';
import { applyTaskChanges, registerTasks } from './tasks';
import { registerMonitoring } from './monitoring-api';

const app = express();
app.use(cors());
app.use(express.json());
app.use((_req, res, next) => {
  res.locals.correlationId = crypto.randomUUID();
  res.set('X-Request-ID', res.locals.correlationId);
  next();
});

const hashPassword = (password: string) => {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
};

registerRecovery(app, hashPassword);

const verifyPassword = (password: string, encoded: string) => {
  const [scheme, salt, hash] = encoded.split(':');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
};

const tokenHash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

async function profile(db: Pick<PoolClient, 'query'>, user: User) {
  const { rows } = await db.query(
    `SELECT p.id AS project_id,p.can_manage,p.can_view_all,m.role,m.reporting_manager_id,
       tracker_today()::text AS workspace_day,
       (SELECT a.id FROM activity_logs a
        WHERE (a.project_id=p.id OR (a.action='account_access_changed' AND EXISTS (
          SELECT 1 FROM project_members affected WHERE affected.project_id=p.id AND affected.user_id=a.entity_id
        ))) AND a.entity_type NOT IN ('notification','security','auth')
          AND (p.can_view_all OR a.task_id IS NULL OR EXISTS (
            SELECT 1 FROM tasks t WHERE t.id=a.task_id AND t.project_id=p.id AND t.assignee_id=$1
          ) OR (a.action='task_reassigned' AND a.previous_values->>'assignee_id'=$1::uuid::text))
        ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1) AS work_revision
     FROM (${projectScope}) p
     LEFT JOIN project_members m ON m.project_id=p.id AND m.user_id=$1`, [user.id, isAdmin(user)]);
  return { user, workspace_id: workspaceId, project_roles: rows,
    permissions: { manage_workspace: isAdmin(user), create_projects: canCreateProject(user) } };
}

async function startSession(db: PoolClient, res: express.Response, user: User, action: string) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.query(
    "INSERT INTO auth_sessions (token_hash,user_id,expires_at) VALUES ($1,$2,now() + interval '12 hours')",
    [tokenHash(token), user.id]);
  res.locals.user = user;
  await audit(db, res, { type: 'auth', id: user.id, action });
  return { ...await profile(db, user), token };
}

async function acceptInvite(db: PoolClient, res: express.Response, user: User, token: unknown) {
  requireThat(typeof token === 'string' && /^[0-9a-f]{64}$/.test(token), 400, 'Invalid invitation link');
  const { rows: [invite] } = await db.query(
    'SELECT id,project_id,invited_by FROM tracker_invitations WHERE token_hash=$1 AND email=lower($2) AND expires_at>now() AND accepted_at IS NULL',
    [tokenHash(token), user.email]);
  requireThat(invite, 403, 'Invitation is unavailable for this account');
  if (invite.project_id) {
    const { rows: [inviter] } = await db.query<User>(`SELECT ${userFields} FROM users WHERE id=$1 AND access_granted AND NOT disabled`, [invite.invited_by]);
    const scope = inviter && await db.query(`SELECT 1 FROM (${projectScope}) p WHERE p.id=$3 AND p.can_manage`,
      [inviter.id,isAdmin(inviter),invite.project_id]);
    requireThat(scope?.rowCount, 403, 'Invitation is no longer authorized');
    const { rows: [member] } = await db.query(
      `INSERT INTO project_members(project_id,user_id) SELECT id,$2 FROM projects WHERE id=$1 AND status<>'archived'
       ON CONFLICT DO NOTHING RETURNING *`, [invite.project_id, user.id]);
    if (member) await audit(db, res, { type: 'membership', id: member.id, project: invite.project_id, action: 'member_added', after: member });
    else requireThat((await db.query("SELECT 1 FROM projects WHERE id=$1 AND status<>'archived'", [invite.project_id])).rowCount,
      409, 'Project is archived');
  } else if (!isAdmin(user) && !user.workspace_roles.includes('project_manager')) {
    const roles = [...user.workspace_roles, 'project_manager'] as WorkspaceRole[];
    await db.query('UPDATE users SET workspace_roles=$1 WHERE id=$2', [roles, user.id]);
    await audit(db, res, { type: 'user', id: user.id, action: 'roles_changed', before: user.workspace_roles, after: roles });
    user.workspace_roles = roles;
  }
  await db.query('UPDATE tracker_invitations SET accepted_at=now() WHERE id=$1', [invite.id]);
  await audit(db, res, { type: 'invitation', id: invite.id, project: invite.project_id, action: 'invitation_accepted' });
}

app.post('/api/auth/login', write(async (req, res, db) => {
  const { email, password, invitation } = req.body ?? {};
  requireThat(typeof email === 'string' && email.trim() && typeof password === 'string' &&
    password.length > 0 && password.length <= 1024, 400, 'Enter an email and password');
  const { rows } = await db.query<User & { password_hash: string | null; managed_password: string | null }>(
    `SELECT ${userFields},password_hash,managed_password FROM users
     WHERE lower(email)=lower($1) AND access_granted AND NOT disabled FOR UPDATE`, [email.trim()]);
  const account = rows[0];
  requireThat(rows.length === 1 && (account.managed_password
    ? verifyManagedPassword(password, account.managed_password, account.email)
    : account.password_hash && verifyPassword(password, account.password_hash)),
    401, 'Invalid email or password');
  const { password_hash, managed_password, ...user } = account;
  res.locals.user = user;
  if (invitation) await acceptInvite(db, res, user, invitation);
  return startSession(db, res, user, 'signed_in');
}));

app.get('/api/health', read(async (_req, res) => {
  await pool.query('SELECT workspace_id FROM monitoring_settings');
  res.json({ ok: true, service: 'humora-tracker-api' });
}));

app.use('/api', read(async (req, res, next) => {
  const token = req.get('Authorization')?.match(/^Bearer ([0-9a-f]{64})$/i)?.[1];
  requireThat(token, 401, 'Sign in to continue');
  const hash = tokenHash(token);
  const { rows: [user] } = await pool.query<User>(
    `SELECT u.id,u.full_name,u.email,u.workspace_roles,u.can_create_projects FROM auth_sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token_hash=$1 AND s.expires_at>now() AND u.access_granted AND NOT u.disabled`, [hash]);
  requireThat(user, 401, 'Your session has expired. Sign in again.');
  res.locals.user = user;
  res.locals.tokenHash = hash;
  next();
}));

app.get('/api/auth/me', read(async (_req, res) => res.json(await profile(pool, res.locals.user))));
app.post('/api/auth/logout', write(async (_req, res, db) => {
  await db.query('DELETE FROM auth_sessions WHERE token_hash=$1', [res.locals.tokenHash]);
  await audit(db, res, { type: 'auth', id: res.locals.user.id, action: 'signed_out' });
  return { ok: true };
}));

const accountFields = `${userFields}, access_granted, disabled, managed_password IS NOT NULL AS password_viewable`;

app.get('/api/users', read(async (_req, res) => {
  requireThat(isAdmin(res.locals.user), 403, 'Workspace admin access required');
  res.json((await pool.query(`SELECT ${accountFields} FROM users ORDER BY full_name,email`)).rows);
}));

app.post('/api/users', write(async (req, res, db) => {
  requireThat(isAdmin(res.locals.user), 403, 'Workspace admin access required');
  const { full_name, email, password } = req.body ?? {};
  requireThat(typeof full_name === 'string' && full_name.trim().length > 0 && full_name.trim().length <= 160 &&
    typeof email === 'string' && email.trim().length <= 255 && /^\S+@\S+\.\S+$/.test(email.trim()) &&
    typeof password === 'string' && password.length >= 8 && password.length <= 1024, 400, 'Enter a name, email and password of 8 to 1024 characters');
  const address = email.trim().toLowerCase();
  const { rows: [user] } = await db.query<User>(
    `INSERT INTO users(full_name,email,managed_password)
     SELECT $1,$2::text,$3 WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(email)=$2::text)
     ON CONFLICT(email) DO NOTHING RETURNING ${accountFields}`, [full_name.trim(), address, encryptPassword(password, address)]);
  requireThat(user, 409, 'An account with this email already exists');
  await audit(db, res, { type: 'user', id: user.id, action: 'account_created' });
  await notifyRegistration(db, user);
  return user;
}, 201));

app.post('/api/users/:userId/password/reveal', write(async (req, res, db) => {
  requireThat(isAdmin(res.locals.user), 403, 'Workspace admin access required');
  requireThat(validId(req.params.userId), 400, 'Provide a valid user ID');
  const { rows: [account] } = await db.query(
    "SELECT id,email,managed_password FROM users WHERE id=$1 AND workspace_roles<>ARRAY['admin'] FOR UPDATE",
    [req.params.userId]);
  requireThat(account?.managed_password, 404, 'Set a new password for this account before viewing it');
  const password = decryptPassword(account.managed_password, account.email);
  await audit(db, res, { type: 'user', id: account.id, action: 'password_viewed' });
  res.set('Cache-Control', 'no-store');
  return { password };
}));

app.patch('/api/users/:userId', write(async (req, res, db) => {
  requireThat(isAdmin(res.locals.user), 403, 'Workspace admin access required');
  const { password, access_granted, disabled } = req.body ?? {};
  requireThat(validId(req.params.userId) &&
    (password !== undefined || access_granted !== undefined || disabled !== undefined) &&
    (password === undefined || (typeof password === 'string' && password.length >= 8 && password.length <= 1024)) &&
    (access_granted === undefined || typeof access_granted === 'boolean') &&
    (disabled === undefined || typeof disabled === 'boolean'), 400, 'Provide valid account settings');
  const { rows: [before] } = await db.query(
    "SELECT id,email,access_granted,disabled FROM users WHERE id=$1 AND workspace_roles<>ARRAY['admin'] FOR UPDATE",
    [req.params.userId]);
  requireThat(before, 404, 'Editable account not found');
  const encrypted = password === undefined ? null : encryptPassword(password, before.email);
  const { rows: [after] } = await db.query(
    `UPDATE users SET managed_password=COALESCE($2,managed_password),
       password_hash=CASE WHEN $2::text IS NULL THEN password_hash END,
       access_granted=COALESCE($3,access_granted), disabled=COALESCE($4,disabled)
     WHERE id=$1 RETURNING ${accountFields}`,
    [before.id, encrypted, access_granted ?? null, disabled ?? null]);
  if (encrypted || !after.access_granted || after.disabled) {
    await db.query('DELETE FROM auth_sessions WHERE user_id=$1', [before.id]);
  }
  if (encrypted) await audit(db, res, { type: 'user', id: before.id, action: 'password_changed' });
  if (before.access_granted !== after.access_granted || before.disabled !== after.disabled) {
    await audit(db, res, { type: 'user', id: before.id, action: 'account_access_changed',
      before: { access_granted: before.access_granted, disabled: before.disabled },
      after: { access_granted: after.access_granted, disabled: after.disabled } });
  }
  return after;
}));

app.patch('/api/users/:userId/roles', write(async (req, res, db) => {
  requireThat(isAdmin(res.locals.user), 403, 'Workspace admin access required');
  const { reporter, project_manager, can_create_projects } = req.body ?? {};
  requireThat(validId(req.params.userId) && typeof reporter === 'boolean' && typeof project_manager === 'boolean' && (can_create_projects === undefined || typeof can_create_projects === 'boolean'),
    400, 'Provide a valid user ID and both role settings');
  const { rows: [before] } = await db.query<User>(`SELECT ${userFields} FROM users WHERE id=$1`, [req.params.userId]);
  requireThat(before && !isAdmin(before), 404, 'Editable account not found');
  if (!project_manager && before.workspace_roles.includes('project_manager')) {
    const assignments = await db.query("SELECT 1 FROM project_members WHERE user_id=$1 AND role IN ('owner','project_manager') LIMIT 1", [before.id]);
    requireThat(!assignments.rowCount, 409, 'Remove this account’s project manager assignments first');
  }
  const roles = [...(reporter ? ['reporter'] : []), ...(project_manager ? ['project_manager'] : [])];
  const { rows: [after] } = await db.query<User>(
    `UPDATE users SET workspace_roles=$1,can_create_projects=$3 WHERE id=$2 RETURNING ${accountFields}`,
    [roles, before.id, project_manager && (can_create_projects ?? before.can_create_projects)]);
  await audit(db, res, { type: 'user', id: before.id, action: 'roles_changed', before: { roles: before.workspace_roles, can_create_projects: before.can_create_projects },
    after: { roles, can_create_projects: after.can_create_projects } });
  return after;
}));

for (const path of ['/api/invitations', '/api/projects/:projectId/invitations']) {
  app.post(path, write(async (req, res, db) => {
    const project = req.params.projectId;
    if (project) {
      requireThat(validId(project), 400, 'A valid project ID is required');
      const scope = await projectAccess(db, res, project, true);
      requireThat(scope.status !== 'archived', 409, 'Project is archived');
    } else requireThat(isAdmin(res.locals.user), 403, 'Workspace admin access required');
    const email = note(req.body?.email).toLowerCase();
    requireThat(email.length <= 255 && /^\S+@\S+\.\S+$/.test(email), 400, 'Enter a valid email');
    const token = crypto.randomBytes(32).toString('hex');
    const { rows: [invite] } = await db.query(
      `INSERT INTO tracker_invitations(token_hash,email,project_id,invited_by) VALUES($1,$2,$3,$4)
       RETURNING id,expires_at`, [tokenHash(token), email, project, res.locals.user.id]);
    await audit(db, res, { type: 'invitation', id: invite.id, project, action: 'invitation_created' });
    return { ...invite, token };
  }, 201));
}
app.post('/api/invitations/accept', write(async (req, res, db) => {
  await acceptInvite(db, res, res.locals.user, req.body?.token);
  return profile(db, res.locals.user);
}));

app.get('/api/projects', read(async (_req, res) => {
  const user: User = res.locals.user;
  res.json((await pool.query(`
    SELECT p.*, u.full_name AS primary_manager_name, ${accountAccessStatus('u')} AS primary_manager_access,
      coalesce(t.total_tasks,0) AS total_tasks,coalesce(t.completed_tasks,0) AS completed_tasks,
      coalesce(t.blocked_tasks,0) AS blocked_tasks,coalesce(t.overdue_tasks,0) AS overdue_tasks,
      coalesce(t.pending_tasks,0) AS pending_tasks,coalesce(t.review_tasks,0) AS review_tasks
    FROM (${projectScope}) p LEFT JOIN users u ON u.id=p.primary_manager_id
    LEFT JOIN LATERAL (
      SELECT count(*) FILTER (WHERE t.status<>'cancelled')::int AS total_tasks,
        count(*) FILTER (WHERE t.status='done')::int AS completed_tasks,
        count(*) FILTER (WHERE t.status='blocked')::int AS blocked_tasks,
        count(*) FILTER (WHERE ${overdue})::int AS overdue_tasks,
        count(*) FILTER (WHERE ${activeTask})::int AS pending_tasks,
        count(*) FILTER (WHERE t.status='in_review')::int AS review_tasks
      FROM tasks t WHERE t.project_id=p.id AND (p.can_view_all OR t.assignee_id=$1)
    ) t ON true ORDER BY p.created_at DESC`, [user.id, isAdmin(user)])).rows);
}));

const projectStatuses = ['planning', 'active', 'on_hold', 'completed', 'archived'];
const projectTypes = ['internal', 'client'];

function readProjectFields(body: express.Request['body'], existingKey?: string) {
  const { name, project_key, project_type, description = null, status = 'active', start_date = null, target_date = null } = body;
  const key = project_key === undefined
    ? existingKey ?? (projectTypes.includes(project_type) ? crypto.randomBytes(8).toString('hex').toUpperCase() : undefined)
    : project_key;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 180 ||
      typeof key !== 'string' || !key.trim() || key.trim().length > 16 ||
      (description !== null && typeof description !== 'string') || !projectStatuses.includes(status) ||
      (start_date !== null && !validDate(start_date)) || (target_date !== null && !validDate(target_date)) || (start_date && target_date && start_date > target_date)) return null;
  return [name.trim(), key.trim(), description?.trim() || null, status, start_date, target_date];
}


function saveProject(update: boolean) {
  return write(async (req, res, db) => {
    const admin = isAdmin(res.locals.user);
    let before;
    if (update) before = await projectAccess(db, res, req.params.projectId, true);
    else requireThat(canCreateProject(res.locals.user), 403, 'Project creation permission required');
    const body = req.body ?? {};
    const projectType = body.project_type === undefined ? before?.project_type ?? null : body.project_type;
    requireThat(body.project_type === undefined || projectTypes.includes(projectType), 400, 'Select Internal or Client');
    const fields = readProjectFields(body, before?.project_key);
    requireThat(fields, 400, 'Enter a project name, a type or key, and valid dates in order');
    const requestedManager = (!update && !admin) ? res.locals.user.id : req.body.primary_manager_id ?? before?.primary_manager_id;
    const manager = typeof requestedManager === 'string' ? requestedManager.toLowerCase() : requestedManager;
    requireThat(validId(manager) || (!manager && fields[3] === 'archived'), 400, 'Select a primary manager');
    if (manager && manager !== before?.primary_manager_id) {
      requireThat(!update || admin, 403, 'Only the admin can change primary ownership');
      const account = await db.query("SELECT 1 FROM users WHERE id=$1 AND workspace_roles @> ARRAY['project_manager']::text[] AND access_granted AND NOT disabled", [manager]);
      requireThat(account.rowCount, 400, 'Select an active account with the workspace manager role');
    }
    const { rows: [after] } = update
      ? await db.query(`UPDATE projects SET name=$1,project_key=$2,description=$3,status=$4,start_date=$5,
          target_date=$6,primary_manager_id=$7,project_type=$8,updated_at=now() WHERE id=$9 RETURNING *`, [...fields, manager, projectType, before.id])
      : await db.query(`INSERT INTO projects(name,project_key,description,status,start_date,target_date,primary_manager_id,project_type,created_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [...fields, manager, projectType, res.locals.user.id]);
    if (manager && manager !== before?.primary_manager_id) {
      const { rows: [previous] } = await db.query('SELECT * FROM project_members WHERE project_id=$1 AND user_id=$2', [after.id, manager]);
      const { rows: [member] } = await db.query(
        `INSERT INTO project_members(project_id,user_id,role) VALUES($1,$2,'project_manager')
         ON CONFLICT(project_id,user_id) DO UPDATE SET role='project_manager',reporting_manager_id=NULL RETURNING *`, [after.id, manager]);
      await audit(db, res, { type: 'membership', id: member.id, project: after.id, action: 'primary_manager_membership', before: previous, after: member });
    }
    await audit(db, res, { type: 'project', id: after.id, project: after.id,
      action: !before ? 'project_created' : after.status === 'archived' && before.status !== 'archived' ? 'project_archived' : 'project_updated',
      before, after });
    return after;
  }, update ? 200 : 201);
}

app.post('/api/projects', saveProject(false));
app.put('/api/projects/:projectId', saveProject(true));
app.get('/api/projects/:projectId', read(async (req, res) => res.json(await projectAccess(pool, res, req.params.projectId))));

app.get('/api/projects/:projectId/members', read(async (req, res) => {
  const p = await projectAccess(pool, res, req.params.projectId);
  res.json((await pool.query(
    `SELECT m.*,u.full_name,${accountAccessStatus('u')} AS access_status,CASE WHEN $3 THEN u.email END AS email FROM project_members m JOIN users u ON u.id=m.user_id
     WHERE m.project_id=$1 AND ($3 OR m.user_id=$2) ORDER BY u.full_name`, [p.id, res.locals.user.id, p.can_manage])).rows);
}));

async function transferMemberResponsibilities(
  db: PoolClient, res: express.Response, project: { id: string; primary_manager_id: string | null },
  departingId: string, replacement: unknown, transferAssignee: boolean
) {
  const projectId = project.id;
  const isPrimary = project.primary_manager_id === departingId;
  const { rows: reports } = await db.query(
    'SELECT * FROM project_members WHERE project_id=$1 AND reporting_manager_id=$2', [projectId, departingId]);
  const { rows: tasks } = await db.query(
    `SELECT * FROM tasks WHERE project_id=$1 AND (manager_id=$2 OR ($3 AND assignee_id=$2))
     ORDER BY id`, [projectId, departingId, transferAssignee]);
  const needsManager = isPrimary || reports.length > 0 || tasks.some(task => task.manager_id === departingId);
  if (!needsManager && !tasks.length) return;

  requireThat(!needsManager || isAdmin(res.locals.user), 403, 'Workspace admin access required to transfer manager responsibilities');
  requireThat(validId(replacement) && replacement.toLowerCase() !== departingId, 409,
    needsManager ? 'Select a replacement manager to transfer project responsibilities' : 'Select a teammate to take over assigned tasks');
  const replacementId = replacement.toLowerCase();
  const { rows: [candidate] } = await db.query(
    `SELECT u.workspace_roles,m.role FROM users u
     LEFT JOIN project_members m ON m.project_id=$1 AND m.user_id=u.id
     WHERE u.id=$2 AND u.access_granted AND NOT u.disabled`, [projectId, replacementId]);
  requireThat(candidate, 400, 'Select a replacement with workspace access');
  if (needsManager && !['owner','project_manager'].includes(candidate.role)) {
    requireThat(candidate.workspace_roles.includes('project_manager'), 400, 'Select a project manager or an account with the workspace manager role');
    const { rows: [before] } = await db.query('SELECT * FROM project_members WHERE project_id=$1 AND user_id=$2', [projectId, replacementId]);
    const { rows: [after] } = await db.query(
      `INSERT INTO project_members(project_id,user_id,role) VALUES($1,$2,'project_manager')
       ON CONFLICT(project_id,user_id) DO UPDATE SET role='project_manager',reporting_manager_id=NULL RETURNING *`,
      [projectId, replacementId]);
    await audit(db, res, { type: 'membership', id: after.id, project: projectId, action: before ? 'membership_changed' : 'member_added', before, after });
  } else {
    requireThat(candidate.role && candidate.role !== 'viewer', 400, 'Select a working member of this project');
  }

  if (isPrimary) {
    await db.query('UPDATE projects SET primary_manager_id=$2,updated_at=now() WHERE id=$1', [projectId, replacementId]);
    await audit(db, res, { type: 'project', id: projectId, project: projectId, action: 'project_updated',
      before: { primary_manager_id: departingId }, after: { primary_manager_id: replacementId } });
  }
  for (const report of reports) {
    const reportingManager = report.user_id === replacementId ? null : replacementId;
    const { rows: [after] } = await db.query('UPDATE project_members SET reporting_manager_id=$2 WHERE id=$1 RETURNING *', [report.id, reportingManager]);
    await audit(db, res, { type: 'membership', id: report.id, project: projectId, action: 'membership_changed', before: report, after });
  }
  for (const task of tasks) {
    const changes = {
      ...(task.manager_id === departingId && { manager_id: replacementId }),
      ...(transferAssignee && task.assignee_id === departingId && { assignee_id: replacementId })
    };
    await applyTaskChanges(db, res, task, changes, 'Project team responsibilities transferred');
  }
}

app.post('/api/projects/:projectId/members', write(async (req, res, db) => {
  const p = await projectAccess(db, res, req.params.projectId, true);
  requireThat(p.status !== 'archived', 409, 'Project is archived');
  const { user_id, email, role = 'member', project_visibility = false, reporting_manager_id = null, replacement_user_id } = req.body ?? {};
  requireThat(['member','developer','designer','qa','analyst','viewer','project_manager'].includes(role) &&
    typeof project_visibility === 'boolean', 400, 'Select a valid project role');
  const admin = isAdmin(res.locals.user);
  requireThat(role !== 'project_manager' || admin, 403, 'Workspace admin access required for manager delegation');
  requireThat(validId(user_id) || note(email), 400, 'Enter an account email or user ID');
  const { rows: [account] } = validId(user_id)
    ? await db.query('SELECT id,workspace_roles,access_granted,disabled FROM users WHERE id=$1', [user_id])
    : await db.query('SELECT id,workspace_roles,access_granted,disabled FROM users WHERE lower(email)=lower($1) AND (password_hash IS NOT NULL OR managed_password IS NOT NULL)', [note(email)]);
  requireThat(account, 404, 'Existing account not found');
  requireThat(role !== 'project_manager' || account.workspace_roles.includes('project_manager'), 400, 'Account needs the workspace manager role');
  const { rows: [before] } = await db.query('SELECT * FROM project_members WHERE project_id=$1 AND user_id=$2', [p.id, account.id]);
  requireThat(admin || !['project_manager','owner'].includes(before?.role), 403, 'Workspace admin access required to edit manager access');
  const inactive = !account.access_granted || account.disabled;
  requireThat(!inactive || (before && (role !== 'project_manager' || ['owner','project_manager'].includes(before.role))),
    409, 'This account cannot receive new project access while disabled or revoked');

  if (reporting_manager_id !== null) {
    requireThat(validId(reporting_manager_id) && reporting_manager_id !== account.id && !['viewer','project_manager'].includes(role),
      400, 'Select another project manager for this contributor');
    const manager = await db.query(
      `SELECT 1 FROM project_members m JOIN users u ON u.id=m.user_id
       WHERE m.project_id=$1 AND m.user_id=$2 AND m.role IN ('owner','project_manager')
         AND ((u.access_granted AND NOT u.disabled) OR m.user_id=$3)`,
      [p.id, reporting_manager_id, before?.reporting_manager_id ?? null]);
    requireThat(manager.rowCount, 400, 'Select an active reporting manager in this project');
  }
  if (before && role !== 'project_manager') {
    const wasManager = p.primary_manager_id === account.id || ['owner','project_manager'].includes(before.role);
    if (wasManager || role === 'viewer') {
      await transferMemberResponsibilities(db, res, p, account.id, replacement_user_id, role === 'viewer');
    }
  }
  const { rows: [after] } = await db.query(
    `INSERT INTO project_members(project_id,user_id,role,project_visibility,reporting_manager_id) VALUES($1,$2,$3,$4,$5)
     ON CONFLICT(project_id,user_id) DO UPDATE SET role=EXCLUDED.role,project_visibility=EXCLUDED.project_visibility,
       reporting_manager_id=EXCLUDED.reporting_manager_id RETURNING *`,
    [p.id, account.id, role, project_visibility, reporting_manager_id]);
  await audit(db, res, { type: 'membership', id: after.id, project: p.id, action: before ? 'membership_changed' : 'member_added', before, after });
  return after;
}, 201));

app.delete('/api/projects/:projectId/members/:userId', write(async (req, res, db) => {
  const p = await projectAccess(db, res, req.params.projectId, true);
  requireThat(validId(req.params.userId), 400, 'Enter a valid member ID');
  const id = req.params.userId.toLowerCase();
  const { rows: [member] } = await db.query('SELECT * FROM project_members WHERE project_id=$1 AND user_id=$2', [p.id, id]);
  requireThat(member, 404, 'Member not found');
  requireThat(isAdmin(res.locals.user) || !['owner','project_manager'].includes(member.role), 403, 'Workspace admin access required');
  await transferMemberResponsibilities(db, res, p, id, req.body?.replacement_user_id, true);
  await db.query('DELETE FROM project_members WHERE id=$1', [member.id]);
  await audit(db, res, { type: 'membership', id: member.id, project: p.id, action: 'member_removed', before: member });
  return { ok: true };
}));

app.get('/api/projects/:projectId/tree', read(async (req, res) => {
  const p = await projectAccess(pool, res, req.params.projectId);
  res.json((await pool.query(`
    WITH RECURSIVE visible_nodes AS (
      SELECT n.id,n.parent_id FROM project_nodes n WHERE n.project_id=$1
        AND ($2 OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id=$1 AND t.node_id=n.id AND t.assignee_id=$3))
      UNION
      SELECT n.id,n.parent_id FROM project_nodes n JOIN visible_nodes v ON n.id=v.parent_id WHERE n.project_id=$1
    )
    SELECT n.*,count(t.id) FILTER (WHERE t.status<>'cancelled')::int AS task_count,
      count(t.id) FILTER (WHERE t.status='done')::int AS completed_tasks
    FROM visible_nodes v JOIN project_nodes n ON n.id=v.id
    LEFT JOIN tasks t ON t.node_id=n.id AND t.project_id=n.project_id AND ($2 OR t.assignee_id=$3)
    GROUP BY n.id ORDER BY n.sort_order,n.title`, [p.id, p.can_view_all, res.locals.user.id])).rows);
}));

app.post('/api/nodes', write(async (req, res, db) => {
  const { project_id,parent_id = null,node_type,title,description = null,sort_order = 0 } = req.body ?? {};
  const p = await projectAccess(db, res, project_id, true);
  requireThat(p.status !== 'archived', 409, 'Project is archived');
  requireThat(note(title) && note(title).length <= 180 && ['module','submodule','topic'].includes(node_type) &&
    (description === null || typeof description === 'string') && Number.isSafeInteger(sort_order) && Math.abs(sort_order) <= 2147483647,
    400, 'Enter valid hierarchy details');
  if (node_type === 'module') requireThat(parent_id === null, 400, 'A module has no parent');
  else {
    requireThat(validId(parent_id), 400, 'Select a parent node');
    const parent = await db.query('SELECT 1 FROM project_nodes WHERE id=$1 AND project_id=$2 AND node_type=$3',
      [parent_id,p.id,node_type === 'submodule' ? 'module' : 'submodule']);
    requireThat(parent.rowCount, 400, 'Select a valid parent in this project');
  }
  const { rows: [node] } = await db.query(
    `INSERT INTO project_nodes(project_id,parent_id,node_type,title,description,sort_order) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
    [p.id,parent_id,node_type,note(title),description,sort_order]);
  await audit(db, res, { type: 'node', id: node.id, project: p.id, action: 'node_created', after: node });
  return node;
}, 201));

app.patch('/api/nodes/:nodeId', write(async (req, res, db) => {
  requireThat(validId(req.params.nodeId), 400, 'Enter a valid node ID');
  const { rows: [before] } = await db.query('SELECT * FROM project_nodes WHERE id=$1',[req.params.nodeId]);
  requireThat(before, 404, 'Node not found');
  const project = await projectAccess(db,res,before.project_id,true);
  requireThat(project.status !== 'archived',409,'Project is archived');
  const { title = before.title, description = before.description, sort_order = before.sort_order } = req.body ?? {};
  requireThat(note(title) && note(title).length <= 180 && (description === null || typeof description === 'string') &&
    Number.isInteger(sort_order) && sort_order >= -2147483648 && sort_order <= 2147483647,400,'Enter valid node details');
  const { rows: [after] } = await db.query(
    'UPDATE project_nodes SET title=$1,description=$2,sort_order=$3 WHERE id=$4 RETURNING *',
    [note(title),description,sort_order,before.id]);
  await audit(db,res,{ type:'node',id:after.id,project:project.id,action:'node_updated',before,after });
  return after;
}));

registerTasks(app);
registerMonitoring(app);

app.get('/api/audit', read(async (req, res) => {
  const admin = isAdmin(res.locals.user);
  const { projectId, before } = req.query;
  requireThat(before === undefined || validId(before), 400, 'Invalid activity cursor');
  if (projectId !== undefined) await projectAccess(pool,res,projectId,true);
  const user: User = res.locals.user;
  const events = await pool.query(`SELECT a.*,u.full_name AS actor_name,pj.name AS project_name,t.title AS task_title FROM activity_logs a LEFT JOIN users u ON u.id=a.actor_id
    LEFT JOIN tasks t ON t.id=a.task_id AND t.project_id=a.project_id
    LEFT JOIN projects pj ON pj.id=a.project_id WHERE a.workspace_id=$3 AND ($4::uuid IS NULL OR a.project_id=$4) AND
      ($2 OR a.project_id IN (SELECT id FROM (${projectScope}) p WHERE p.can_manage) AND a.entity_type NOT IN ('security','auth','notification') AND a.action<>'access_denied')
    AND ($5::uuid IS NULL OR (a.occurred_at,a.id) < (
      SELECT occurred_at,id FROM activity_logs WHERE id=$5 AND workspace_id=$3))
    ORDER BY a.occurred_at DESC,a.id DESC LIMIT 200`, [user.id,admin,workspaceId,projectId ?? null,before ?? null]);
  res.json(await describeActivity(events.rows, user.id));
}));

app.use(async (err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err.status === 401 || err.status === 403) {
    try {
      await audit(pool, res, { type: 'security', action: 'access_denied', reason: `${req.method} ${req.route?.path ?? '/api'}` });
    } catch (error) { console.error('Security audit write failed', error); }
  }
  if (req.path.endsWith('/work-logs') && err.code === '42P01' && err.message.includes('task_work_logs')) {
    console.error('Missing task_work_logs. Run npm --prefix backend run db:migrate:work-logs from the project root.');
    return res.status(503).json({error:'Work logs are unavailable. The workspace administrator needs to run the work-log migration.'});
  }
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err.code === '23505') return res.status(409).json({ error: 'A record with those details already exists' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

const port = Number(process.env.PORT || 4000);
app.listen(port, () => console.log(`HUMORA Tracker API listening on ${port}`));
