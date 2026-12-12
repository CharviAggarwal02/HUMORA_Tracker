import { announceAccessChange } from './accessSync';
import { useEffect, useState } from 'react';

type DailyTask = {
  id: string;
  title: string;
  status: string;
  assignee_id?: string;
  assignee_name?: string;
  due_date?: string;
};

type WorkLog = { id: string; minutes: number; note: string; task_title: string; author: string | null };

type Props = {
  workRevision:string;
  projectId: string;
  userId: string;
  tasks: DailyTask[];
  canLog: boolean;
  canManage: boolean;
  request: (path: string, options?: RequestInit) => Promise<any>;
};

function localToday() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(part => String(part).padStart(2, '0')).join('-');
}

export default function DailyWork({ workRevision, projectId, userId, tasks, canLog, canManage, request }: Props) {
  const [date, setDate] = useState(localToday);
  const [mine, setMine] = useState(false);
  const [logs, setLogs] = useState<WorkLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [readError, setReadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLogs([]);
    setReadError('');
    setLoading(true);
    request(`/projects/${projectId}/work-logs?date=${encodeURIComponent(date)}`, { signal: controller.signal })
      .then(rows => { if (!controller.signal.aborted) setLogs(rows); })
      .catch(error => { if (!controller.signal.aborted) setReadError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [projectId, date, revision, request, workRevision]);

  const loggable = tasks.filter(task => canManage || task.assignee_id === userId);
  const queue = tasks.filter(task => !['done','cancelled'].includes(task.status) && (!mine || task.assignee_id === userId));
  const due = queue.filter(task => task.due_date && task.due_date.slice(0, 10) <= date);
  const underway = queue.filter(task => ['in_progress', 'in_review', 'blocked'].includes(task.status) && !due.includes(task));

  async function logWork(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    setSaving(true);
    setSaveError('');
    try {
      await request(`/tasks/${values.get('task')}/work-logs`, {
        method: 'POST',
        body: JSON.stringify({ work_date: date, minutes: Number(values.get('minutes')), note: values.get('note') })
      });
      announceAccessChange();
      form.reset();
      setRevision(value => value + 1);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not log work');
    } finally {
      setSaving(false);
    }
  }

  return <section className="panel full-panel">
    <div className="panel-heading"><h2>Daily work</h2></div>
    <div className="daily-controls">
      <label>Work date <input type="date" value={date} disabled={saving}
        onChange={event => { if (event.target.value) setDate(event.target.value); }}/></label>
      <button className="button button-quiet" disabled={saving} onClick={() => setDate(localToday())}>Today</button>
      <label><input type="checkbox" checked={mine} onChange={event => setMine(event.target.checked)}/> My tasks only</label>
    </div>
    <div className="daily-grid">
      <div>
        {[{ title: 'Due by selected date', items: due }, { title: 'In progress, in review or blocked', items: underway }].map(group =>
          <section className="daily-section" key={group.title}>
            <h3>{group.title}</h3>
            {group.items.length ? <ul>{group.items.map(task => <li key={task.id}>
              <strong>{task.title}</strong>
              <small>{task.assignee_name || 'Unassigned'} · {task.status.replace(/_/g, ' ')}{task.due_date && ` · Due ${task.due_date.slice(0, 10)}`}</small>
            </li>)}</ul> : <p>No open tasks in this queue.</p>}
          </section>
        )}
      </div>
      <section className="daily-section">
        <h3>Project work log</h3>
        {canLog && loggable.length > 0 && <form className="work-log-form" onSubmit={logWork}>
          <fieldset disabled={saving}>
            <label>Task<select name="task" required defaultValue="">
              <option value="" disabled>Select a task</option>
              {loggable.map(task => <option value={task.id} key={task.id}>{task.title}</option>)}
            </select></label>
            <label>Minutes<input name="minutes" type="number" required min="1" max="1440"/></label>
            <label>Work summary<textarea name="note" required maxLength={2000}/></label>
            <button className="button button-primary" type="submit">{saving ? 'Saving…' : 'Log work'}</button>
          </fieldset>
          {saveError && <p role="alert">{saveError}</p>}
        </form>}
        {loading ? <p>Loading work logs…</p> : readError ? <p role="alert">{readError}{' '}
          <button className="text-button" onClick={() => setRevision(value => value + 1)}>Retry</button></p> :
          logs.length ? <>
            <p>{logs.reduce((total, log) => total + log.minutes, 0)} minutes logged</p>
            <ul>{logs.map(log => <li key={log.id}>
              <strong>{log.task_title}</strong>
              <small>{log.author || 'Former account'} · {log.minutes} min</small>
              <p>{log.note}</p>
            </li>)}</ul>
          </> : <p>No work logged for this date.</p>}
      </section>
    </div>
  </section>;
}
