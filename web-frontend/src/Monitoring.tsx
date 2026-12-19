import { useEffect, useState } from 'react';
import { BriefcaseBusiness, ClipboardList, FileDown, LayoutDashboard, ShieldCheck } from 'lucide-react';

type Request = (path: string, options?: RequestInit, download?: boolean) => Promise<any>;
type Notification = { id:string; title:string; body:string; target:string; created_at:string; read_at?:string };
const put = (body:unknown): RequestInit => ({method:'PUT',body:JSON.stringify(body)});
const patch = { method:'PATCH' };
const errorText = (error:unknown) => error instanceof Error ? error.message : 'The request failed';

export function NotificationInbox({ request, onOpen, onUnread, selected }: {
  request:Request; onOpen:(target:string)=>void; onUnread:(count:number)=>void; selected?:string;
}) {
  const [items,setItems] = useState<Notification[]>([]);
  const [linked,setLinked] = useState<Notification>();
  const [hasMore,setHasMore] = useState(false);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  async function load(before?:string,signal?:AbortSignal) {
    setLoading(true);
    setError('');
    try {
      const data = await request(`/notifications${before ? `?before=${before}` : ''}`,{signal});
      if (signal?.aborted) return;
      setItems(old => before ? [...old,...data.notifications] : data.notifications);
      setHasMore(data.notifications.length===50);
      onUnread(data.unread);
    } catch (err) { if (!signal?.aborted) setError(errorText(err)); }
    finally { if (!signal?.aborted) setLoading(false); }
  }
  useEffect(() => {
    const controller = new AbortController();
    setLinked(undefined);
    void load(undefined,controller.signal);
    if (selected) request(`/notifications/${encodeURIComponent(selected)}`,{signal:controller.signal})
      .then(item => { if (!controller.signal.aborted) setLinked(item); })
      .catch(err => { if (!controller.signal.aborted) setError(errorText(err)); });
    return () => controller.abort();
  },[selected,request]);

  async function mark(item?:Notification,open=false) {
    setError('');
    try {
      if (!item || !item.read_at) {
        await request(item ? `/notifications/${item.id}/read` : '/notifications/read-all',patch);
        if (linked && (!item || item.id===linked.id)) setLinked({...linked,read_at:new Date().toISOString()});
        await load();
      }
      if (open && item) onOpen(item.target);
    } catch (err) { setError(errorText(err)); }
  }
  const displayed = linked ? [linked,...items.filter(item => item.id!==linked.id)] : items;
  return <section className="panel full-panel">
    <div className="panel-heading"><h2>Notifications</h2><button className="button button-quiet" disabled={loading}
      onClick={() => void mark()}>Mark all read</button></div>
    {error && <p role="alert" className="auth-error">{error}</p>}
    <div className="monitoring-list">{displayed.map(item => <article className="portfolio-card" key={item.id}>
      <h3>{item.title}{!item.read_at && <small> · Unread</small>}</h3>
      <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString()}</time>
      <p className="notification-body">{item.body}</p>
      <div className="tracker-actions"><button className="button button-outline" onClick={() => void mark(item,true)}>{item.target.startsWith('access:') ? 'Review access' : item.target.startsWith('task:') ? 'Open task' : 'Open dashboard'}</button>
        {!item.read_at && <button className="button button-quiet" onClick={() => void mark(item)}>Mark read</button>}</div>
    </article>)}</div>
    {loading && <p role="status">Loading notifications…</p>}
    {!loading && !displayed.length && <p>Your inbox is empty.</p>}
    {hasMore && <button className="button button-outline" disabled={loading} onClick={() => void load(items[items.length-1]?.id)}>Load older messages</button>}
  </section>;
}

type Summary = { id:string; role:string; reporting_day:string; cutoff:string; counts:Record<string,number>;
  actions:{task_id:string; title:string; action:string}[] };
const countLabels:Record<string,string> = { active_projects:'Active projects',done_today:'Done today',pending:'Pending',
  in_progress:'In progress',awaiting_review:'Awaiting review',overdue:'Overdue',blocked:'Blocked' };
type GitHubBrief = {
  reporting_day: string; repository: string; cutoff: string;
  status: 'legacy' | 'pending' | 'generated' | 'no_activity';
  commits: { sha: string; subject: string }[];
  pull_requests: { number: number; title: string }[];
  brief: { organization_head: string[]; admin: string[]; follow_ups: number } | null;
};

function LeadershipBrief({ request, onOpen }: { request: Request; onOpen: (target: string) => void }) {
  const [report, setReport] = useState<{ enabled: boolean; summary: GitHubBrief | null }>();
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const summary = report?.summary;

  useEffect(() => {
    const controller = new AbortController();
    request('/daily-summaries/github', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setReport(data); })
      .catch(err => { if (!controller.signal.aborted) setError(errorText(err)); });
    return () => controller.abort();
  }, [request]);

  async function download(format: 'pdf' | 'docx', day?: string) {
    setDownloading(true);
    setError('');
    try {
      const reportFile = await request(`/daily-summaries/github.${format}${day ? `?day=${encodeURIComponent(day)}` : ''}`, undefined, true);
      const url = URL.createObjectURL(reportFile);
      const link = document.createElement('a');
      link.href = url;
      link.download = `github-eod-updates${day ? `-${day}` : ''}.${format}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setDownloading(false);
    }
  }

  if (report?.enabled === false) return null;
  const status = summary && { generated: 'Generated', pending: 'Summary pending', no_activity: 'No activity', legacy: 'Archived' }[summary.status];
  return <article className="portfolio-card leadership-brief">
    <header className="leadership-header">
      <ClipboardList aria-hidden="true" size={22}/>
      <div><h3>HUMORA — Daily Leadership Brief</h3>
        {summary && <p>{summary.reporting_day} · {new Intl.DateTimeFormat('en-IN', {
          hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata'
        }).format(new Date(summary.cutoff))} IST · {summary.repository}</p>}
      </div>
      {summary && <span className="leadership-status" data-status={summary.status}>{status}</span>}
    </header>
    {error && <p className="auth-error" role="alert">{error}</p>}
    {!report && !error && <p role="status">Loading leadership brief…</p>}
    {report?.enabled && !summary && <p>The first brief will be available after the next EOD cutoff.</p>}
    {summary && <>
      <dl className="leadership-counts">
        <div><dt>Commits</dt><dd>{summary.commits.length}</dd></div>
        <div><dt>Merged PRs</dt><dd>{summary.pull_requests.length}</dd></div>
        <div><dt>Follow-ups</dt><dd>{summary.brief?.follow_ups ?? '—'}</dd></div>
      </dl>
      {summary.status === 'no_activity' && <p>No GitHub activity in this reporting window.</p>}
      {summary.brief && [
        { title: 'Organization Head View', Icon: BriefcaseBusiness, bullets: summary.brief.organization_head },
        { title: 'Admin View', Icon: ShieldCheck, bullets: summary.brief.admin }
      ].map(({ title, Icon, bullets }) => <section className="leadership-view" key={title}>
        <span className="leadership-icon"><Icon aria-hidden="true" size={18}/></span>
        <div><h4>{title}</h4><ul>{bullets.map((bullet, index) => <li key={index}>{bullet}</li>)}</ul></div>
      </section>)}
      {!!(summary.commits.length || summary.pull_requests.length) && <details className="leadership-sources">
        <summary>Supporting commits and PR references</summary>
        <ul>
          {summary.pull_requests.map(pr => <li key={pr.number}><a href={`https://github.com/${summary.repository}/pull/${pr.number}`} target="_blank" rel="noreferrer">#{pr.number} {pr.title}</a></li>)}
          {summary.commits.map(commit => <li key={commit.sha}><a href={`https://github.com/${summary.repository}/commit/${commit.sha}`} target="_blank" rel="noreferrer">{commit.sha.slice(0, 7)} {commit.subject}</a></li>)}
        </ul>
      </details>}
      <footer className="leadership-actions">
        <button className="button button-quiet" onClick={() => onOpen('dashboard')}><LayoutDashboard size={14} aria-hidden="true"/> Tracker</button>
        <button className="button button-quiet" disabled={downloading} onClick={() => void download('pdf', summary.reporting_day)}><FileDown size={14} aria-hidden="true"/> PDF</button>
        <button className="button button-quiet" disabled={downloading} onClick={() => void download('docx', summary.reporting_day)}><FileDown size={14} aria-hidden="true"/> Word</button>
        <button className="button button-quiet" disabled={downloading} onClick={() => void download('docx')}>Word archive</button>
      </footer>
    </>}
  </article>;
}

export function DailySummaries({request,onOpen,admin}: { request:Request;onOpen:(target:string)=>void;admin:boolean }) {
  const [rows,setRows] = useState<Summary[]>();
  const [error,setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    request('/daily-summaries',{signal:controller.signal}).then(data => { if (!controller.signal.aborted) setRows(data); })
      .catch(err => { if (!controller.signal.aborted) setError(errorText(err)); });
    return () => controller.abort();
  },[request]);
  return <section className="panel full-panel"><div className="panel-heading"><h2>End-of-day summaries</h2>
    </div>
    {admin && <LeadershipBrief request={request} onOpen={onOpen}/>}
    {error && <p className="auth-error" role="alert">{error}</p>}
    {!error && !rows && <p role="status">Loading summaries…</p>}
    {rows?.length===0 && <p>No summaries have been generated for your scope.</p>}
    <div className="monitoring-list">{rows?.map(row => <article className="portfolio-card" key={row.id}>
      <h3>{row.reporting_day} · {row.role==='admin'?'Workspace':'Managed projects'}</h3>
      <p>Cutoff <time dateTime={row.cutoff}>{new Date(row.cutoff).toLocaleString()}</time></p>
      <dl className="monitoring-counts">{Object.entries(countLabels).map(([key,label]) =>
        <div key={key}><dt>{label}</dt><dd>{row.counts[key]}</dd></div>)}</dl>
      {row.actions.length ? <ul>{row.actions.map(action => <li key={action.task_id}>
        <button className="task-edit-link" onClick={() => onOpen(`task:${action.task_id}`)}>{action.action} · {action.title}</button>
      </li>)}</ul> : <p>No action required.</p>}
    </article>)}</div>
  </section>;
}

const thresholds = [
  ['blocker_hours','Unresolved blocker'],['review_hours','Pending review'],['overdue_hours','Critical overdue task']
] as const;
const times = [
  ['morning','Morning priorities'],['afternoon','Afternoon work reminder'],['manager_eod','Manager EOD'],['admin_eod','Admin EOD']
] as const;
type PriorityThresholds = Record<string,Partial<Record<typeof thresholds[number][0],number>>>;
function PriorityOverrides({ values,onChange }: { values:PriorityThresholds;onChange:(value:PriorityThresholds)=>void }) {
  return <details><summary>Priority-specific escalation hours</summary>
    {['urgent','high','medium','low'].map(priority => <fieldset key={priority} className="monitoring-fieldset">
      <legend>{priority[0].toUpperCase()+priority.slice(1)}</legend><div className="monitoring-fields">
        {thresholds.map(([key,label]) => <label className="field" key={key}>{label} (hours)
          <input type="number" min={1} max={720} placeholder="Use default" value={values[priority]?.[key] ?? ''}
            onChange={event => {
              const group = { ...values[priority] };
              if (event.target.value==='') delete group[key]; else group[key]=event.target.valueAsNumber;
              onChange({...values,[priority]:group});
            }}/></label>)}
      </div>
    </fieldset>)}
  </details>;
}

type Preferences = { in_app:boolean; email:boolean; workspace_in_app:boolean; workspace_email:boolean; email_configured:boolean };
const ruleLabels = { eod:'End-of-day summaries',reminders:'Scheduled reminders',escalations:'Escalations',events:'Task event notifications' };
type WorkspaceSettings = {
  rules_enabled: Record<keyof typeof ruleLabels,boolean>;
  enabled:boolean; in_app:boolean; email:boolean; email_configured:boolean; timezone:string; working_days:number[];
  morning:string; afternoon:string; manager_eod:string; admin_eod:string; due_soon_days:number;
  blocker_hours:number; review_hours:number; overdue_hours:number; urgent_immediate:boolean; priority_thresholds:PriorityThresholds;
};
type ProjectRule = { manager_configurable:boolean; blocker_hours:number|null; review_hours:number|null; overdue_hours:number|null; urgent_immediate:boolean|null; priority_thresholds:PriorityThresholds };
const weekdays = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];

export function NotificationSettings({ request,admin,project }: {
  request:Request; admin:boolean;project?:{id:string;name:string;status:string;can_manage:boolean};
}) {
  const [preferences,setPreferences] = useState<Preferences>();
  const [workspace,setWorkspace] = useState<WorkspaceSettings>();
  const [rules,setRules] = useState<ProjectRule>();
  const [notice,setNotice] = useState('');
  const [error,setError] = useState('');
  const [saving,setSaving] = useState('');
  const projectPath = project?.can_manage ? `/projects/${project.id}/notification-rules` : null;

  useEffect(() => {
    const controller = new AbortController();
    request('/notification-preferences',{signal:controller.signal}).then(data => {
      if (!controller.signal.aborted) setPreferences(data);
    }).catch(err => { if (!controller.signal.aborted) setError(errorText(err)); });
    if (admin) request('/monitoring/settings',{signal:controller.signal}).then(data => {
      if (!controller.signal.aborted) setWorkspace(data);
    }).catch(err => { if (!controller.signal.aborted) setError(errorText(err)); });
    return () => controller.abort();
  },[request,admin]);

  useEffect(() => {
    setRules(undefined);
    if (!projectPath) return;
    const controller = new AbortController();
    request(projectPath,{signal:controller.signal}).then(data => {
      if (!controller.signal.aborted) setRules(data);
    }).catch(err => { if (!controller.signal.aborted) setError(errorText(err)); });
    return () => controller.abort();
  },[request,projectPath]);

  async function save(path:string,values:unknown,apply:(data:any)=>void) {
    setSaving(path);
    setNotice('');
    setError('');
    try { apply(await request(path,put(values))); setNotice('Settings saved.'); }
    catch (err) { setError(errorText(err)); }
    finally { setSaving(''); }
  }

  return <section className="panel full-panel">
    <div className="panel-heading"><h2>Notification settings</h2></div>
    {error && <p role="alert" className="auth-error">{error}</p>}{notice && <p role="status">{notice}</p>}
    {preferences && <form onSubmit={event => {
      event.preventDefault();
      void save('/notification-preferences',preferences,data => setPreferences({...preferences,...data}));
    }}><fieldset className="monitoring-fieldset" disabled={!!saving}><legend>My delivery preferences</legend>
      <label><input type="checkbox" checked={preferences.in_app} onChange={event => setPreferences({...preferences,in_app:event.target.checked})}/> In-app notifications</label>
      <label><input type="checkbox" checked={preferences.email} onChange={event => setPreferences({...preferences,email:event.target.checked})}/> Email notifications</label>
      {!preferences.workspace_email && <p>Email delivery is disabled for this workspace.</p>}
      <button className="button button-primary">Save preferences</button>
    </fieldset></form>}
    {workspace && <form onSubmit={event => {
      event.preventDefault();
      void save('/monitoring/settings',workspace,data => {
        setWorkspace(data);
        if (preferences) setPreferences({...preferences,workspace_email:data.email,workspace_in_app:data.in_app});
      });
    }}><fieldset className="monitoring-fieldset" disabled={!!saving}><legend>Workspace schedule and escalation</legend>
      <label><input type="checkbox" checked={workspace.enabled} onChange={e => setWorkspace({...workspace,enabled:e.target.checked})}/> Automated monitoring</label>
      {(Object.keys(ruleLabels) as (keyof typeof ruleLabels)[]).map(key => <label key={key}>
        <input type="checkbox" checked={workspace.rules_enabled[key]}
          onChange={e => setWorkspace({...workspace,rules_enabled:{...workspace.rules_enabled,[key]:e.target.checked}})}/> {ruleLabels[key]}
      </label>)}
      <label><input type="checkbox" checked={workspace.in_app} onChange={e => setWorkspace({...workspace,in_app:e.target.checked})}/> Enable in-app delivery</label>
      <label><input type="checkbox" disabled={!workspace.email_configured && !workspace.email} checked={workspace.email}
        onChange={e => setWorkspace({...workspace,email:e.target.checked})}/> Enable email delivery</label>
      {!workspace.email_configured && <p>Configure the email webhook and tracker URL to enable email delivery.</p>}
      <label className="field">Workspace time zone<input required value={workspace.timezone} placeholder="Asia/Kolkata"
        onChange={e => setWorkspace({...workspace,timezone:e.target.value})}/></label>
      <div className="monitoring-days" aria-label="Working days">{weekdays.map((label,index) =>
        <label key={label}><input type="checkbox" checked={workspace.working_days.includes(index+1)} onChange={e => {
          const days = new Set(workspace.working_days);
          if (e.target.checked) days.add(index+1); else days.delete(index+1);
          setWorkspace({...workspace,working_days:[...days].sort()});
        }}/>{label}</label>)}</div>
      <div className="monitoring-fields">{times.map(([key,label]) =>
        <label className="field" key={key}>{label}<input required type="time" value={workspace[key].slice(0,5)}
          onChange={e => setWorkspace({...workspace,[key]:e.target.value})}/></label>)}
        <label className="field">Due-soon window (days)<input required type="number" min={0} max={30}
          value={workspace.due_soon_days} onChange={e => setWorkspace({...workspace,due_soon_days:e.target.valueAsNumber})}/></label>
        {thresholds.map(([key,label]) => <label className="field" key={key}>{label} (hours)
          <input required type="number" min={1} max={720} value={workspace[key]} onChange={e => setWorkspace({...workspace,[key]:e.target.valueAsNumber})}/>
        </label>)}
      </div>
      <label><input type="checkbox" checked={workspace.urgent_immediate} onChange={e => setWorkspace({...workspace,urgent_immediate:e.target.checked})}/>
        Escalate urgent blockers and overdue tasks immediately</label>
      <PriorityOverrides values={workspace.priority_thresholds} onChange={priority_thresholds => setWorkspace({...workspace,priority_thresholds})}/>
      <button className="button button-primary">Save workspace settings</button>
    </fieldset></form>}
    {project && rules && <form key={project.id} onSubmit={event => {
      event.preventDefault();
      if (projectPath) void save(projectPath,rules,setRules);
    }}><fieldset className="monitoring-fieldset" disabled={!!saving || project.status==='archived' || !admin && !rules.manager_configurable}>
      <legend>{project.name} escalation rules</legend>
      {admin && <label><input type="checkbox" checked={rules.manager_configurable}
        onChange={e => setRules({...rules,manager_configurable:e.target.checked})}/> Allow project managers to configure escalation</label>}
      <div className="monitoring-fields">{thresholds.map(([key,label]) =>
        <label className="field" key={key}>{label} (hours)<input type="number" min={1} max={720}
          placeholder="Workspace default" value={rules[key] ?? ''} onChange={e => setRules({...rules,[key]:e.target.value===''?null:e.target.valueAsNumber})}/></label>)}</div>
      <label className="field">Immediate urgent escalation<select value={rules.urgent_immediate===null?'':String(rules.urgent_immediate)}
        onChange={e => setRules({...rules,urgent_immediate:e.target.value===''?null:e.target.value==='true'})}>
        <option value="">Workspace default</option><option value="true">Enabled</option><option value="false">Disabled</option>
      </select></label>
      <PriorityOverrides values={rules.priority_thresholds} onChange={priority_thresholds => setRules({...rules,priority_thresholds})}/>
      {(admin || rules.manager_configurable) && <button className="button button-primary">Save project rules</button>}
    </fieldset>
    {!admin && !rules.manager_configurable && <p>The workspace admin controls these project rules.</p>}
    </form>}
  </section>;
}
