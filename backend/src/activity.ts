import { pool } from './db';
import { validId } from './core';
import type { QueryResultRow } from 'pg';

const words = (value:string) => value.replace(/_/g,' ');
const roles = (value:any):string[] => Array.isArray(value) ? value : value?.roles ?? [];

export async function describeActivity(rows: QueryResultRow[], viewer:string) {
  const ids = new Set(rows.flatMap(row => {
    const current = row.new_values ?? row.previous_values;
    return [row.entity_type === 'user' ? row.entity_id : null, current?.user_id,
      current?.reporting_manager_id, current?.manager_id, current?.assignee_id].filter(validId);
  }));
  const names = new Map<string,string>();
  if (ids.size) {
    const users = await pool.query('SELECT id,full_name FROM users WHERE id=ANY($1::uuid[])',[[...ids]]);
    for (const user of users.rows) names.set(user.id,user.full_name);
  }
  return rows.map(({previous_values:before,new_values:after,reason,...row}) => {
    const actor = row.actor_id === viewer ? 'You' : row.actor_name || 'The system';
    const data = after ?? before ?? {};
    const member = names.get(data.user_id) || 'a team member';
    const account = names.get(row.entity_id) || 'a user';
    const task = row.task_title ? '“' + row.task_title + '”' : 'the task';
    const manager = names.get(data.manager_id) || 'a manager';
    const assignee = names.get(data.assignee_id) || 'a team member';
    const actions:Record<string,string> = {
      password_reset_requested:'received a password reset request',password_reset:'reset their password',
      account_created:`created an account for ${account}`,
      account_access_changed:`updated sign-in access for ${account}`,
      password_changed:`changed the password for ${account}`,
      password_viewed:`viewed the password for ${account}`,
      signed_up:'created an account',signed_in:'signed in',signed_out:'signed out',
      invitation_created:'created an invitation',invitation_accepted:'accepted an invitation',
      project_created:'created the project',project_archived:'archived the project',project_updated:'updated the project',
      primary_manager_membership:`assigned ${member} as primary manager`,
      member_removed:`removed ${member} from the team`,
      node_created:`added “${data.title}”`,node_updated:`updated “${data.title}”`,
      task_created:`created ${task}` + (data.assignee_id ? ' and assigned it to ' + assignee : ''),
      task_updated:`updated ${task}`,comment_added:`commented on ${task}`,
      start:`started ${task}`,block:`marked ${task} as blocked`,resolve:`unblocked ${task}`,
      submitted:`submitted ${task} for review`,approved:`approved ${task}`,
      changes_requested:`requested changes to ${task}`,overridden:`marked ${task} complete by override`,
      cancel:`cancelled ${task}`,reopen:`reopened ${task}`,
      work_logged:`logged ${data.minutes} minutes on ${task}`,
      deadline_changed:`changed the deadline for ${task}`,
      extension_requested:`requested more time for ${task}`,extension_approved:`approved an extension for ${task}`,
      extension_rejected:`declined an extension for ${task}`,
      dependency_added:`added a dependency to ${task}`,dependency_removed:`removed a dependency from ${task}`,
      notification_generated:'created a notification',notification_sent:'sent a notification',
      notification_preferences_changed:'updated notification preferences',
      monitoring_settings_changed:'updated monitoring settings',
      project_notification_rules_changed:'updated project notification rules'
    };
    let message = actor + ' ' + actions[row.action];
    if (row.action === 'roles_changed') {
      const wasManager = roles(before).includes('project_manager');
      const isManager = roles(after).includes('project_manager');
      message = wasManager === isManager ? actor + ' updated access for ' + account
        : isManager ? actor + ' assigned ' + account + ' as a project manager'
        : actor + ' removed the project manager role from ' + account;
    } else if (row.action === 'member_added' || row.action === 'membership_changed') {
      const reporting = names.get(data.reporting_manager_id);
      if (reporting && data.reporting_manager_id !== before?.reporting_manager_id)
        message = actor + ' assigned ' + reporting + ' as reporting manager for ' + member;
      else if (data.role && data.role !== before?.role)
        message = actor + ' assigned ' + member + ' as ' + words(data.role);
      else message = actor + ' updated project access for ' + member;
    } else if (row.action === 'task_reassigned') {
      const changes = [];
      if (data.manager_id !== before?.manager_id)
        changes.push(data.manager_id ? 'assigned ' + manager + ' as manager of ' + task : 'removed the manager from ' + task);
      if (data.assignee_id !== before?.assignee_id)
        changes.push(data.assignee_id ? 'assigned ' + task + ' to ' + assignee : 'unassigned ' + task);
      message = actor + ' ' + (changes.join(' and ') || 'updated ' + task);
    } else if (row.action === 'access_denied') {
      message = row.actor_id === viewer ? 'You were denied access' : (row.actor_name || 'An unidentified user') + ' was denied access';
    } else if (!Object.hasOwn(actions,row.action)) {
      message = words(row.action) + (row.task_title ? ' · ' + task : '') + ' · ' + actor;
    }
    if (row.action === 'block' && reason) message += ' — ' + reason;
    return {...row, message};
  });
}
