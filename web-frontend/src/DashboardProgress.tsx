import { withAccess, type AccountAccess } from './accountAccess';
import { Folder, CircleCheck, Clock, TriangleAlert, Layers, CalendarDays, ListTodo, ChartNoAxesCombined } from 'lucide-react';
import { useState } from 'react';
import { dateRange, inRange, presets, trendBuckets, type Period } from './dashboardDates';
import type { WorkflowTask } from './TaskWorkflow';

type DashboardTask = WorkflowTask & {
  project_id:string; assignee_name?:string; assignee_access?:AccountAccess; workspace_day?:string; created_day?:string;
  completion_days?:string[]; extension_pending?:boolean; pending_action?:string;
};
const colors = ['#8163ed','#30a8e3','#798391','#b9c1cc','#097f70','#b95c2e'];
const shortDate = (day:string, weekday=false) => new Date(day+'T00:00:00').toLocaleDateString(undefined,
  weekday ? {weekday:'short'} : {month:'short',day:'numeric'});

function Ring({values,label}:{values:number[];label:string}) {
  const total = values.reduce((a,b)=>a+b,0);
  let offset = 0;
  return <svg className="ring" viewBox="0 0 42 42" role="img" aria-label={label}>
    <circle cx="21" cy="21" r="16" fill="none" stroke="#e5e7eb" strokeWidth="8"/>
    {values.map((value,i)=>{
      const start = offset;
      const part = total ? 100*value/total : 0;
      offset += part;
      return part > 0 && <circle key={i} cx="21" cy="21" r="16" fill="none" stroke={colors[i]}
        strokeWidth="8" transform="rotate(-90 21 21)" pathLength="100"
        strokeDasharray={Math.max(part*.96,part-.48)+' 100'} strokeDashoffset={-start}/>;
    })}
  </svg>;
}

function Trend({buckets}:{buckets:ReturnType<typeof trendBuckets>}) {
  const days=buckets.map(b=>b.start);
  const created=buckets.map(b=>b.created);
  const done=buckets.map(b=>b.done);
  const caption=(i:number)=>days[i]===buckets[i].end ? shortDate(days[i]) : shortDate(days[i])+' – '+shortDate(buckets[i].end);
  const top = Math.max(4,Math.ceil(Math.max(...created,...done)/4)*4);
  const step=360/Math.max(days.length-1,1);
  const x = (i:number)=>days.length===1 ? 212 : 32+i*step;
  const y = (n:number)=>130-112*n/top;
  return <svg className="trend" viewBox="0 0 420 158" role="img"
    aria-label={days.map((_,i)=>caption(i)+': '+done[i]+' completed, '+created[i]+' created').join('. ')}>
    {[0,1,2,3,4].map(i=><g key={i}><text x="20" y={y(i*top/4)+4} textAnchor="end">{i*top/4}</text>
      <line x1="32" x2="392" y1={y(i*top/4)} y2={y(i*top/4)} stroke="#e5e7eb"/></g>)}
    {days.map((day,i)=><text key={day} x={x(i)} y="151" textAnchor="middle">{shortDate(day)}</text>)}
    {[created,done].map((values,j)=>{
      const stroke=colors[1-j];
      const line=values.map((n,i)=>i ? `C${x(i)-step/2} ${y(values[i-1])} ${x(i)-step/2} ${y(n)} ${x(i)} ${y(n)}` : `M${x(i)} ${y(n)}`).join(' ');
      return <g key={j}>
        {days.length>1 && <path d={line+' L392 130 H32 Z'} fill={stroke} opacity=".08"/>}
        <path d={line} stroke={stroke} fill="none" strokeWidth="2"/>
        {values.map((v,i)=><circle key={i} cx={x(i)} cy={y(v)} r="4" fill={stroke} stroke="white" strokeWidth="1.5">
          <title>{caption(i)+' · '+v+(j?' completed':' created')}</title></circle>)}
      </g>;
    })}
  </svg>;
}

export default function DashboardProgress<T extends DashboardTask>({tasks:allTasks,statusLabels,loading,onOpen,milestones=[],onProject,onTasks,workspaceDay,selectedDay,onClearDay}:{
  workspaceDay?:string; selectedDay?:string; onClearDay?:()=>void;
  milestones?:{id:string;name:string;date:string}[]; onProject?:(id:string)=>void; onTasks?:()=>void;
  tasks:T[]; statusLabels:Record<string,string>; loading:boolean; onOpen:(task:T)=>void;
}) {
  const now = new Date();
  const today = workspaceDay || allTasks[0]?.workspace_day ||
    new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0,10);
  const [period,setPeriod]=useState<Period>('all');
  const [custom,setCustom]=useState({start:today,end:today});
  const range=selectedDay ? {start:selectedDay,end:selectedDay} : dateRange(period,today,custom);
  const invalid=range && (!range.start || !range.end || range.start>range.end);
  const controls=<div className="dashboard-dates">
    <label>Date range <select value={selectedDay ? 'selected-day' : period} onChange={e=>{
      setPeriod(e.target.value as Period);
      onClearDay?.();
    }}>
      {selectedDay && <option value="selected-day">Selected day</option>}
      {Object.entries(presets).map(([key,name])=><option key={key} value={key}>{name}</option>)}
    </select></label>
    {!selectedDay && period==='custom' && <>
      <label>From <input type="date" required value={custom.start} onChange={e=>setCustom({...custom,start:e.target.value})}/></label>
      <label>To <input type="date" required min={custom.start} value={custom.end} onChange={e=>setCustom({...custom,end:e.target.value})}/></label>
    </>}
    {range && <button className="text-button" onClick={()=>{setPeriod('all');onClearDay?.();}}>Clear dates</button>}
  </div>;
  if (invalid) return <>{controls}<p role="alert">Choose both dates with the end on or after the start.</p></>;
  const tasks=allTasks.filter(task=>inRange(task.due_date,range));
  const trendRange=range ?? dateRange('seven',today,custom)!;
  const buckets=trendBuckets(allTasks,trendRange);
  const created=buckets.map(b=>b.created);
  const live = tasks.filter(t=>t.status!=='cancelled');
  const open = live.filter(t=>t.status!=='done');
  const finished = live.length-open.length;
  const reviews = open.filter(t=>t.status==='in_review').length;
  const requests = tasks.filter(t=>t.extension_pending).length + tasks.filter(t=>t.pending_action).length;
  const overdue = open.filter(t=>t.overdue).length;
  const blocked = open.filter(t=>t.status==='blocked').length;
  const byDate = (a:T,b:T)=>(a.due_date || '9999').localeCompare(b.due_date || '9999');
  const deadlines = open.filter(t=>t.due_date && t.due_date>=today).sort(byDate);
  const actions = tasks.filter(t=>t.extension_pending || t.pending_action || t.overdue || ['blocked','in_review','changes_required'].includes(t.status)).sort(byDate);
  const projects = new Map<string,{name:string;counts:number[];total:number}>();
  for(const task of live) {
    const p = projects.get(task.project_id) ?? {name:task.project_name || 'Project',counts:[0,0,0],total:0};
    p.counts[task.status==='done'?0:task.status==='in_progress'||task.status==='in_review'?1:2]++;
    p.total++;
    projects.set(task.project_id,p);
  }
  const bars = [...projects.values()].sort((a,b)=>b.total-a.total);
  const statuses = ['done','in_progress','todo','in_review','changes_required','blocked']
    .map(status=>({label:statusLabels[status],count:live.filter(t=>t.status===status).length})).filter(s=>s.count);
  const recent = [...tasks].sort((a,b)=>(b.created_day || '').localeCompare(a.created_day || '')).slice(0,5);
  const upcoming = milestones.filter(item=>item.date>=today && inRange(item.date,range))
    .sort((a,b)=>a.date.localeCompare(b.date)).slice(0,5);
  const trendMax = Math.max(...created,1);
  if (loading && !tasks.length) return <p role="status">Loading dashboard…</p>;
  return <div className="dashboard">
    {controls}
    {range && <small>Current status of tasks due {range.start===range.end?range.start:range.start+' to '+range.end}. Trends use actual creation and completion dates.</small>}
    <div className="kpis">
      <article><i className="kpi-icon"><Folder size={23}/></i><span>Total tasks</span><strong>{live.length}</strong><small>{open.length} open</small>
        <svg className="spark" viewBox="0 0 78 36" role="img" aria-label="New tasks in the trend period">
          <polyline points={created.map((v,i)=>`${i*72/Math.max(1,created.length-1)+3},${32-v*27/trendMax}`).join(' ')} stroke="currentColor" strokeWidth="2" fill="none"/>
          <circle cx={created.length===1?3:75} cy={32-created[created.length-1]*27/trendMax} r="3" fill="currentColor"/>
        </svg></article>
      <article><i className="kpi-icon"><CircleCheck size={23}/></i><span>Completed</span><strong>{finished} <small>/ {live.length}</small></strong>
        <small>{live.length ? Math.round(finished/live.length*100)+'% completion' : 'No tasks yet'}</small>
        <Ring values={[finished,open.length]} label={finished+' completed'}/></article>
      <article><i className="kpi-icon"><Clock size={23}/></i><span>Pending</span><strong>{open.length}</strong><small>{reviews} {reviews===1?'review':'reviews'} · {requests} {requests===1?'request':'requests'}</small></article>
      <article><i className="kpi-icon"><TriangleAlert size={23}/></i><span>Overdue</span><strong>{overdue}</strong><small>{blocked} blocked overall</small></article>
    </div>
    <div className="dash-charts">
      <section><h2><ChartNoAxesCombined size={22}/>Task performance</h2>
        <div className="chart-key"><span>Completed</span><span>Created</span>{selectedDay ? shortDate(selectedDay) : range ? presets[period] : 'Last 7 days'}</div>
        <Trend buckets={buckets}/>
      </section>
      <section><h2><Layers size={22}/>Project progress</h2>
        <div className="reference-progress">{bars.map(p=>{
          const percent=Math.round(100*p.counts[0]/p.total);
          return <div key={p.name} className="reference-progress-row">
            <div><b>{p.name}</b><progress aria-label={p.name+' completion'} value={percent} max={100}/></div>
            <strong>{percent}%</strong>
          </div>;
        })}
        {!bars.length && <p>No project tasks yet.</p>}</div>
      </section>
    </div>
    <div className="dash-charts reference-lower">
      <section><h2><ListTodo size={22}/>Recent tasks {onTasks && <button className="text-button" onClick={onTasks}>View all →</button>}</h2>
        <div className="reference-table">{recent.length ? <table>
          <thead><tr><th>Task</th><th>Project</th><th>Assignee</th><th>Due date</th><th>Status</th></tr></thead>
          <tbody>{recent.map(t=><tr key={t.id}><td><button className="task-edit-link" onClick={()=>onOpen(t)}>{t.title}</button></td>
            <td>{t.project_name}</td><td>{withAccess(t.assignee_name || 'Unassigned', t.assignee_access)}</td><td>{t.due_date ? shortDate(t.due_date) : '—'}</td>
            <td><span className={'status status-'+t.status}>{statusLabels[t.status]}</span></td></tr>)}</tbody>
        </table> : <p>No recent tasks.</p>}</div>
      </section>
      <section><h2><CalendarDays size={22}/>Upcoming milestones</h2>
        {upcoming.map(item=><button className="deadline-item" key={item.id} onClick={()=>onProject?.(item.id)}>
          {item.name} · Target date <time dateTime={item.date}>{shortDate(item.date)}</time></button>)}
        {!upcoming.length && <p>No upcoming project target dates.</p>}
      </section>
    </div>
    <div className="dash-lower">
      <section><h2>Pending actions &amp; approvals</h2>
        <div className="dash-scroll" tabIndex={0}>{actions.length ? <table><thead><tr><th>Task</th><th>Owner</th><th>Action</th><th>Details</th></tr></thead>
          <tbody>{actions.map(t=><tr key={t.id}><td>{t.title}</td><td>{withAccess(t.assignee_name || 'Unassigned', t.assignee_access)}</td>
            <td>{[t.extension_pending && 'Extension',t.pending_action,t.overdue && 'Overdue', ['in_review','blocked','changes_required'].includes(t.status) && statusLabels[t.status]].filter(Boolean).join(' · ')}</td>
            <td><button aria-label={'Open '+t.title} onClick={()=>onOpen(t)}>Open</button></td></tr>)}</tbody></table> : <p>No pending actions.</p>}</div>
      </section>
      <section><h2>Upcoming deadlines</h2>
        <div className="dash-scroll" tabIndex={0}>{deadlines.map(t=><button className="deadline-item" key={t.id} onClick={()=>onOpen(t)}>
          {t.title}<small>{t.due_date===today?'Today':shortDate(t.due_date!)} · {t.project_name}</small></button>)}
          {!deadlines.length && <p>No upcoming deadlines.</p>}</div>
      </section>
      <section><h2>Task status distribution</h2>
        <div className="status-split"><Ring values={statuses.map(s=>s.count)} label="Task status breakdown"/>
          <div>{statuses.map((s,i)=><div key={s.label}><i style={{background:colors[i]}}/>{s.label} ({s.count})</div>)}
          {!live.length && <p>No tasks yet.</p>}</div></div>
      </section>
    </div>
  </div>;
}
