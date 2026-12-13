import { withAccess, type AccountAccess } from './accountAccess';
import { useEffect, useRef, useState } from 'react';

export type WorkflowTask = {
  id: string; title: string; status: string; version: number; progress: number;
  description?: string; assignee_name?: string; assignee_access?: AccountAccess; manager_access?: AccountAccess; assignee_id?: string; manager_name?: string; project_name?: string; due_date?: string;
  overdue?: boolean; can_manage: boolean; project_status?: string;
};
type Request = (path: string, options?: RequestInit) => Promise<any>;
export type AuditEvent = { entity_type: string; task_title?: string; project_id?: string; id: string; action: string; occurred_at: string; actor_name?: string; message: string; project_name?: string };
type History = {
  events: AuditEvent[];
  reviews: { created_at:string; id: string; action: string; actor_name: string; note?: string; evidence_url?: string }[];
  action_requests: { id: string; action: string; reason: string; decision?: string; decision_reason?: string }[];
  comments: { created_at:string; id: string; actor_name?: string; body: string }[];
  deadline_requests: { id: string; requested_date: string; reason: string; decision?: string; decision_reason?: string }[];
};

const label = (value: string) => value.replace(/_/g, ' ');
export function AuditEvents({ events }: { events: AuditEvent[] }) {
  if (!events.length) return <p>No matching activity.</p>;
  const day = (value: string) => new Date(value).toLocaleDateString(undefined, {dateStyle:'medium'});
  return <div className="audit-stream">{events.map((event,index) => {
    const date = day(event.occurred_at);
    const time = new Date(event.occurred_at);
    return <div key={event.id}>
      {(!index || day(events[index-1].occurred_at) !== date) && <h4>{date}</h4>}
      <article>
        <time dateTime={event.occurred_at} title={time.toLocaleString()}>{time.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</time>
        <div>
          <strong>{event.message}</strong>
          {event.project_name && <div className="audit-context">{event.project_name}</div>}
        </div>
      </article>
    </div>;
  })}</div>;
}

export default function TaskWorkflow({ task, workRevision, userId, admin, request, otherTasks, onEdit, onClose, onChange }: {
  workRevision?:string; task: WorkflowTask; userId: string; admin: boolean; request: Request; otherTasks: WorkflowTask[]; onEdit?: () => void; onClose: () => void; onChange: () => void;
}) {
  const drawer = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = drawer.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const [saved, setCurrent] = useState(task);
  const current = saved.version > task.version ? saved : task;
  const [records, setHistory] = useState<History | null>(null);
  const [operation, setOperation] = useState('');
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [date, setDate] = useState('');
  const [progress, setProgress] = useState(task.progress);
  useEffect(()=>{
    if (operation !== 'progress') setProgress(current.progress);
  },[current.progress,operation]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const [dependencies, setDependencies] = useState<{ id: string; title: string; status: string }[]>([]);
  const [dependency, setDependency] = useState('');
  const base = `/tasks/${task.id}`;
  const own = task.assignee_id === userId;
  const manage = task.can_manage;
  const active = !['done','cancelled'].includes(current.status);
  const canWrite = task.project_status !== 'archived' && (own || manage);
  const history = own || manage ? records : null;
  const pendingAction = history?.action_requests.find(item => !item.decision);
  const pending = history?.deadline_requests.find(item => !item.decision);

  useEffect(() => {
    const controller = new AbortController();
    if (!own && !manage) setHistory(null);
    if (own || manage) request(`${base}/activity`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setHistory(data); })
      .catch(err => { if (!controller.signal.aborted) setError(err.message); });
    request(`${base}/dependencies`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setDependencies(data); })
      .catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [base, request, own, manage, revision, workRevision]);

  const actions: { id: string; title: string; reason?: boolean }[] = [];
  if (canWrite) {
    if (['todo','changes_required'].includes(current.status)) actions.push({ id:'start', title:'Start work' });
    if (['todo','in_progress','changes_required'].includes(current.status)) actions.push({ id:'block', title:'Report blocker', reason:true });
    if (current.status === 'blocked') actions.push({ id:'resolve', title:'Resolve blocker' });
    if (own && current.status === 'in_progress') actions.push({ id:'submit', title:'Submit for review' });
    if (manage && current.status === 'in_review') {
      if (!own) actions.push({ id:'approve', title:'Approve' });
      actions.push({ id:'request_changes', title:'Request changes', reason:true });
    }
    if (own && !manage && !pendingAction) actions.push(active
      ? { id:'request_cancel', title:'Request cancellation', reason:true }
      : { id:'request_reopen', title:'Request reopening', reason:true });
    if (manage && pendingAction) actions.push({ id:'reject_action', title:'Reject task request', reason:true });
    if (manage && active) actions.push({ id:'cancel', title:pendingAction?.action === 'cancel' ? 'Approve cancellation' : 'Cancel task', reason:true });
    if (manage && !active) actions.push({ id:'reopen', title:pendingAction?.action === 'reopen' ? 'Approve reopening' : 'Reopen task', reason:true });
    if (admin && active) actions.push({ id:'override', title:'Admin override', reason:true });
    if (own && active && !pending) actions.push({ id:'extension', title:'Request deadline extension', reason:true });
    if (manage && pending && active) {
      actions.push({ id:'approved', title:'Approve extension', reason:true }, { id:'rejected', title:'Reject extension', reason:true });
    }
    if (['in_progress','blocked'].includes(current.status)) actions.push({ id:'progress', title:'Update progress' });
    actions.push({ id:'comment', title:'Add comment', reason:true });
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setSaving(true);
    let path = `${base}/transitions`;
    let method = 'POST';
    let body: Record<string, unknown> = { action: operation, version: current.version, reason, evidence_url: evidence };
    const decision = operation === 'approved' || operation === 'rejected';
    if (operation === 'progress') {
      path = base;
      method = 'PATCH';
      body = { version: current.version, progress };
    } else if (operation === 'comment') {
      path = `${base}/comments`;
      body = { body: reason };
    } else if (operation === 'extension') {
      path = `${base}/deadline-requests`;
      body = { requested_date: date, reason };
    } else if (operation === 'request_cancel' || operation === 'request_reopen') {
      path = `${base}/action-requests`;
      body = { action: operation === 'request_cancel' ? 'cancel' : 'reopen', reason };
    } else if (operation === 'reject_action') {
      path = `${base}/action-requests/${pendingAction?.id}/reject`;
      body = { reason };
    } else if (decision) {
      path = `${base}/deadline-requests/${pending?.id}/decision`;
      body = { decision: operation, reason };
    }
    try {
      const result = await request(path, { method, body: JSON.stringify(body) });
      if (path === base || path.endsWith('/transitions')) {
        setCurrent(previous => ({ ...previous, ...result }));
      } else if (operation === 'approved') {
        setCurrent(previous => ({ ...previous, ...result.task }));
      }
      setOperation('');
      setReason('');
      setEvidence('');
      setDate('');
      setRevision(value => value + 1);
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save the task action');
    } finally {
      setSaving(false);
    }
  }

  async function changeDependency(id: string, method: 'PUT' | 'DELETE') {
    setSaving(true);
    setError('');
    try {
      await request(`${base}/dependencies/${id}`, { method });
      setDependency('');
      onChange();
      setRevision(value => value + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update the dependency');
    } finally { setSaving(false); }
  }

  const choice = actions.find(action => action.id === operation);
  useEffect(()=>{
    if (operation && !choice && !saving) {
      setOperation('');
      setError('This action is no longer available. Review the latest task status.');
    }
  },[operation,choice,saving]);
  return <dialog ref={drawer} className="modal workflow-modal" aria-label={task.title}
    onCancel={e=>{e.preventDefault();if(!saving) onClose();}}
    onClick={e=>{if(!saving && e.target===drawer.current && e.clientX < drawer.current.getBoundingClientRect().left) onClose();}}>
    <div className="modal-head"><h2>{task.title}</h2><button className="button button-quiet" disabled={saving} onClick={onClose}>Close</button></div>
    <p>{task.project_name} · {withAccess(task.assignee_name || 'Unassigned', task.assignee_access)}</p>
    {onEdit && manage && canWrite && <button className="button button-outline" disabled={saving} onClick={onEdit}>Edit task</button>}
    {task.description && <p>{task.description}</p>}
    <p>{label(current.status)} · {current.progress}% complete{current.due_date && ` · Due ${current.due_date}`}</p>
    {task.manager_name && <p>Responsible manager · {withAccess(task.manager_name, task.manager_access)}</p>}
    {error && <p role="alert" className="auth-error">{error}</p>}
    {actions.length > 0 && <form onSubmit={save}>
      <fieldset disabled={saving}>
        <label className="field">Task action<select value={operation} onChange={event => {
          setOperation(event.target.value); setReason(''); setEvidence('');
        }}><option value="">Choose an action</option>
          {actions.map(action => <option value={action.id} key={action.id}>{action.title}</option>)}
        </select></label>
        {operation === 'progress' && <label className="field">Progress (%)<input required type="number" min="0" max="100"
          value={progress} onChange={event => setProgress(event.target.valueAsNumber)}/></label>}
        {operation === 'extension' && <label className="field">Requested due date<input required type="date" value={date}
          onChange={event => setDate(event.target.value)}/></label>}
        {(choice?.reason || operation === 'submit' || operation === 'approve') && <label className="field">
          {operation === 'comment' ? 'Comment' : choice?.reason ? 'Reason or feedback' : 'Optional note'}
          <textarea required={choice?.reason} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)}/>
        </label>}
        {operation === 'submit' && <label className="field">Evidence link<input type="url" value={evidence} onChange={event => setEvidence(event.target.value)}/></label>}
        {choice && <button className="button button-primary" type="submit">{saving ? 'Saving…' : choice.title}</button>}
      </fieldset>
    </form>}
    {(dependencies.length > 0 || (manage && canWrite)) && <section className="workflow-history">
      <h3>Dependencies</h3>
      <ul>{dependencies.map(item => <li key={item.id}>{item.title} · {label(item.status)}
        {manage && canWrite && <button type="button" className="button button-quiet" disabled={saving}
          onClick={() => changeDependency(item.id, 'DELETE')}>Remove</button>}</li>)}</ul>
      {manage && canWrite && <form onSubmit={event => { event.preventDefault(); void changeDependency(dependency, 'PUT'); }}>
        <label className="field">Add dependency<select value={dependency} required onChange={event => setDependency(event.target.value)}>
          <option value="">Select a task</option>{otherTasks.filter(item => item.id !== task.id && !dependencies.some(d => d.id === item.id))
            .map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
        </select></label>
        <button type="submit" className="button button-outline" disabled={saving || !dependency}>Add dependency</button>
      </form>}
    </section>}
    {history && <div className="workflow-history">
      {history.action_requests.length > 0 && <section><h3>Cancellation and reopening requests</h3><ul>{history.action_requests.map(item => <li key={item.id}>
        <strong>{label(item.action)}</strong> · {item.decision || 'Pending'}<p>{item.reason}</p>{item.decision_reason && <p>{item.decision_reason}</p>}
      </li>)}</ul></section>}
      {history.reviews.length > 0 && <section><h3>Reviews</h3><ul>{history.reviews.map(review => <li key={review.id}>
        <strong>{label(review.action)}</strong> · {review.actor_name} · {new Date(review.created_at).toLocaleString()}
        {review.note && <p>{review.note}</p>}
        {review.evidence_url && <a href={review.evidence_url} target="_blank" rel="noreferrer">Open evidence</a>}
      </li>)}</ul></section>}
      {history.deadline_requests.length > 0 && <section><h3>Deadline requests</h3><ul>{history.deadline_requests.map(item => <li key={item.id}>
        <strong>{item.requested_date}</strong> · {item.decision || 'Pending'}<p>{item.reason}</p>{item.decision_reason && <p>{item.decision_reason}</p>}
      </li>)}</ul></section>}
      {history.comments.length > 0 && <section><h3>Comments</h3><ul>{history.comments.map(comment => <li key={comment.id}>
        <strong>{comment.actor_name || 'Former account'}</strong> · {new Date(comment.created_at).toLocaleString()}<p>{comment.body}</p>
      </li>)}</ul></section>}
      <section><h3>Activity</h3><AuditEvents events={history.events}/></section>
    </div>}
  </dialog>;
}
