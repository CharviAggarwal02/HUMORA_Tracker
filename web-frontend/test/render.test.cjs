const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { buildSync } = require('esbuild');
function render(component, props) {
  const {outputFiles} = buildSync({
    entryPoints:['src/'+component+'.tsx'],bundle:true,platform:'node',packages:'external',write:false
  });
  const mod = {};
  new Function('module','require',outputFiles[0].text)(mod,require);
  return renderToStaticMarkup(React.createElement(mod.exports.default,props));
}
const task={id:'task',title:'Review payroll',project_id:'hr',project_name:'Payroll',status:'in_review',
  assignee_id:'worker',assignee_name:'Sam',workspace_day:'2026-02-10',due_date:'2026-02-11',created_day:'2026-02-09',
  version:1,progress:80,project_status:'active',can_manage:true};
test('dashboard uses dated completions and requests, and excludes cancelled work from current totals',()=>{
  const html=render('DashboardProgress',{tasks:[task,
    {...task,id:'done',status:'done',completion_days:['2026-02-10']},
    {...task,id:'pending',status:'blocked',extension_pending:true},
    {...task,id:'cancelled',status:'cancelled'}],statusLabels:{done:'Done',in_review:'Review',blocked:'Blocked'}});
  assert.match(html,/1 completed, 0 created/);
  assert.match(html,/1 review · 1 request/);
  assert.match(html,/Total tasks<\/span><strong>3</);
  assert.match(html,/1 blocked overall/);
  assert.match(html,/Upcoming deadlines/);
});
test('dashboard without access shows empty states',()=>{
  const html=render('DashboardProgress',{tasks:[],statusLabels:{}});
  assert.match(html,/No project tasks yet/);
  assert.match(html,/No pending actions/);
  assert.doesNotMatch(html,/NaN|undefined|Infinity/);
});
for(const role of ['admin','manager','worker','viewer']) {
  test(role+' drawer actions',()=>{
    const manage=['admin','manager'].includes(role);
    const html=render('TaskWorkflow',{task:{...task,can_manage:manage},userId:role,admin:role==='admin',otherTasks:[]});
    assert.match(html,/<dialog/);
    assert.equal(html.includes('Admin override'),role==='admin');
    assert.equal(html.includes('>Approve<'),manage);
    assert.equal(html.includes('Add comment'),role!=='viewer');
    assert.equal(html.includes('Request deadline extension'),role==='worker');
  });
}
