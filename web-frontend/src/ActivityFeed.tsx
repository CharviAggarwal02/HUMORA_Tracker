import { useEffect, useState } from 'react';
import { AuditEvents, type AuditEvent } from './TaskWorkflow';

export default function ActivityFeed({ request, admin, revision }: {
  revision:string;
  request: (path:string, options?:RequestInit) => Promise<AuditEvent[]>;
  admin:boolean;
}) {
  const [events,setEvents] = useState<AuditEvent[]>([]);
  const [cursor,setCursor] = useState('');
  const [more,setMore] = useState(false);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  const [retry,setRetry] = useState(0);
  const [search,setSearch] = useState('');
  const [project,setProject] = useState('');
  const [kind,setKind] = useState('');
  const [limit,setLimit] = useState(20);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    request(cursor ? '/audit?before=' + cursor : '/audit', {signal:controller.signal})
      .then(rows => {
        if (controller.signal.aborted) return;
        setEvents(old => cursor ? [...old,...rows] : rows);
        setMore(rows.length === 200);
      })
      .catch(err => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  },[request,cursor,retry,cursor ? null : revision]);

  useEffect(() => {
    if (!cursor) return;
    const controller = new AbortController();
    request('/audit',{signal:controller.signal}).then(rows=>{
      if (!controller.signal.aborted) setEvents(old=>{
        const ids = new Set(rows.map(row=>row.id));
        return [...rows,...old.filter(row=>!ids.has(row.id))];
      });
    }).catch(err=>{ if(!controller.signal.aborted) setError(err.message); });
    return ()=>controller.abort();
  },[revision,request,!!cursor]);

  const projects = new Map<string,string>();
  for (const row of events) {
    if (row.project_id) projects.set(row.project_id,row.project_name || 'Removed project');
  }
  const kinds = [...new Set(events.map(row => row.entity_type))].sort();
  const query = search.trim().toLowerCase();
  const matches = events.filter(row =>
    (!project || (row.project_id || 'workspace') === project) &&
    (!kind || row.entity_type === kind) &&
    (!query || [row.actor_name || 'System',row.project_name,row.task_title,row.action.replace(/_/g,' '),row.message]
      .join(' ').toLowerCase().includes(query)));
  return <section className="panel full-panel activity-list">
    <div className="panel-heading">
      <h2>{admin ? 'Workspace activity' : 'Managed project activity'}</h2>
      <button className="button button-quiet" disabled={loading} onClick={() => {
        setCursor(''); setLimit(20); setRetry(n => n+1);
      }}>Refresh</button>
    </div>
    <div className="audit-controls" onChange={() => setLimit(20)}>
      <input type="search" aria-label="Search activity" placeholder="Search people, tasks or actions" value={search} onChange={e => setSearch(e.target.value)}/>
      <select aria-label="Project" value={project} onChange={e => setProject(e.target.value)}>
        <option value="">All projects</option>
        {admin && <option value="workspace">Workspace only</option>}
        {[...projects].map(([id,name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label="Activity type" value={kind} onChange={e => setKind(e.target.value)}>
        <option value="">All types</option>
        {kinds.map(type => <option key={type} value={type}>{type.replace(/_/g,' ')}</option>)}
      </select>
      {(search || project || kind) && <button className="button button-quiet" onClick={() => {
        setSearch(''); setProject(''); setKind(''); setLimit(20);
      }}>Clear filters</button>}
    </div>
    {error && <p role="alert">{error} <button onClick={() => setRetry(n => n+1)}>Retry</button></p>}
    {!!events.length && <p className="audit-context">Showing {Math.min(limit,matches.length)} of {matches.length} matches in {events.length} loaded events</p>}
    {(events.length > 0 || (!loading && !error)) && <AuditEvents events={matches.slice(0,limit)}/>}
    {loading ? <p role="status">Loading activity…</p> : matches.length > limit ?
      <button className="button button-outline" onClick={() => setLimit(n => n+20)}>Show more</button> :
      more && !error && <button className="button button-outline" onClick={() => setCursor(events[events.length-1].id)}>Load older events</button>}
  </section>;
}
