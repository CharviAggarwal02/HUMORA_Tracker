import type { Request, Response, NextFunction } from 'express';
import type { PoolClient } from 'pg';
import { pool } from './db';

export const workspaceId = '00000000-0000-4000-8000-000000000001';
export type WorkspaceRole = 'admin' | 'reporter' | 'project_manager';
export type User = { id: string; full_name: string; email: string; workspace_roles: WorkspaceRole[]; can_create_projects: boolean };
export const userFields = 'id, full_name, email, workspace_roles, can_create_projects';
export const accountAccessStatus = (alias: string) =>
  `CASE WHEN ${alias}.disabled THEN 'disabled' WHEN NOT ${alias}.access_granted THEN 'revoked' WHEN ${alias}.id IS NOT NULL THEN 'active' END`;
export const isAdmin = (user: User) => user.workspace_roles.includes('admin');
export const canCreateProject = (user: User) => isAdmin(user) || user.workspace_roles.includes('project_manager') && user.can_create_projects;
export const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
export const note = (value: unknown) => typeof value === 'string' && value.trim().length <= 2000 ? value.trim() : '';
export function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export function requireThat(condition: unknown, status: number, message: string): asserts condition {
  if (!condition) throw new HttpError(status, message);
}

type Queryable = Pick<PoolClient, 'query'>;
type Event = {
  type: string; id?: string; project?: string; task?: string;
  action: string; before?: unknown; after?: unknown; reason?: string;
};
export async function audit(db: Queryable, res: Response, event: Event) {
  await db.query(
    `INSERT INTO activity_logs(workspace_id,project_id,task_id,entity_type,entity_id,actor_id,action,
       previous_values,new_values,reason,correlation_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [workspaceId, event.project, event.task, event.type, event.id, res.locals.user?.id, event.action,
      event.before == null ? null : JSON.stringify(event.before), event.after == null ? null : JSON.stringify(event.after),
      event.reason, res.locals.correlationId]);
}

export const read = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => void fn(req, res, next).catch(next);

export const write = (fn: (req: Request, res: Response, db: PoolClient) => Promise<unknown>, status = 200) =>
  read(async (req, res) => {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      // Serialize changes to authorization, ownership, and workflow in this single workspace.
      await db.query('SELECT id FROM tracker_workspace WHERE id=$1 FOR UPDATE', [workspaceId]);
      if (res.locals.user) {
        const { rows: [user] } = await db.query<User>(
          `SELECT u.id,u.full_name,u.email,u.workspace_roles,u.can_create_projects FROM users u
           JOIN auth_sessions s ON s.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.access_granted AND NOT u.disabled`,
          [res.locals.tokenHash]);
        requireThat(user, 401, 'Sign in to continue');
        res.locals.user = user;
      }
      const data = await fn(req, res, db);
      await db.query('COMMIT');
      res.status(status).json(data);
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  });

export const projectScope = `
  SELECT p.*,m.role AS member_role, coalesce($2 OR m.role IN ('project_manager','owner') OR p.primary_manager_id=$1,false) AS can_manage,
    coalesce($2 OR m.project_visibility OR m.role IN ('viewer','project_manager','owner') OR p.primary_manager_id=$1,false) AS can_view_all
  FROM projects p LEFT JOIN project_members m ON m.project_id=p.id AND m.user_id=$1
  WHERE $2 OR m.user_id IS NOT NULL
`;
export const activeTask = "t.status NOT IN ('done','cancelled')";
export const overdue = `(${activeTask} AND coalesce(t.due_date < tracker_today(),false))`;

export async function projectAccess(db: Queryable, res: Response, id: unknown, manage = false) {
  requireThat(validId(id), 400, 'A valid project ID is required');
  const user: User = res.locals.user;
  const { rows: [project] } = await db.query(`SELECT * FROM (${projectScope}) p WHERE p.id=$3`, [user.id, isAdmin(user), id]);
  requireThat(project && (!manage || project.can_manage), 403, 'Project access denied');
  return project;
}

export async function taskAccess(db: Queryable, res: Response, id: unknown, edit = false) {
  requireThat(validId(id), 400, 'A valid task ID is required');
  const { rows: [task] } = await db.query(
    'SELECT *, due_date::text AS due_date,start_date::text AS start_date FROM tasks WHERE id=$1', [id]);
  requireThat(task, 404, 'Task not found');
  const project = await projectAccess(db, res, task.project_id);
  const own = task.assignee_id === res.locals.user.id;
  const canWork = own && (!edit || project.member_role !== 'viewer');
  requireThat(canWork || (edit ? project.can_manage : project.can_view_all), 403, 'Task access denied');
  return { task, project, own };
}
