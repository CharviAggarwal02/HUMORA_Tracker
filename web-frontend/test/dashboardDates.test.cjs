const {test}=require('node:test');
const assert=require('node:assert/strict');
const {dateRange,inRange,trendBuckets}=require('../src/dashboardDates.ts');

test('dashboard ranges include both boundaries and handle calendar changes',()=>{
  const today='2024-03-03';
  assert.deepEqual(dateRange('week',today),{start:'2024-02-26',end:today});
  assert.equal(dateRange('month','2024-02-01').end,'2024-02-29');
  assert.equal(dateRange('seven',today).start,'2024-02-26');
  assert.equal(dateRange('thirty','2026-01-01').start,'2025-12-03');
  const range=dateRange('custom',today,{start:'2024-02-29',end:today});
  assert.ok(inRange(range.start,range) && inRange(today,range));
  assert.equal(inRange('2024-03-04',range),false);
  assert.equal(inRange(undefined,range),false);
  assert.ok(inRange(undefined,dateRange('all',today)));
});
test('daily and monthly trends count events by occurrence including repeat approvals',()=>{
  const day='2026-03-01';
  const tasks=[{created_day:'2026-02-28',completion_days:[day,'2026-03-31','2026-04-01']}];
  assert.deepEqual(trendBuckets(tasks,dateRange('today',day)),[{start:day,end:day,created:0,done:1}]);
  const month=trendBuckets(tasks,dateRange('month',day));
  assert.equal(month.reduce((sum,b)=>sum+b.done,0),2);
  assert.equal(month.at(-1).end,'2026-03-31');
});
