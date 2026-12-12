const dayMs = 86400000;
export const presets = {
  all:'All dates', today:'Today', week:'This week', month:'This month',
  seven:'Last 7 days', thirty:'Last 30 days', custom:'Custom range'
};
export type Period = keyof typeof presets;
export type Range = {start:string;end:string};

function shift(date:string,n:number) {
  return new Date(Date.parse(date)+n*dayMs).toISOString().slice(0,10);
}

export function dateRange(period:Period,today:string,custom:Range):Range|null {
  switch(period) {
    case 'all': return null;
    case 'today': return {start:today,end:today};
    case 'week': {
      const start=shift(today,-((new Date(today).getUTCDay()+6)%7));
      return {start,end:shift(start,6)};
    }
    case 'month': {
      const start=today.slice(0,7)+'-01';
      const next=new Date(start);
      next.setUTCMonth(next.getUTCMonth()+1);
      return {start,end:shift(next.toISOString().slice(0,10),-1)};
    }
    case 'custom': return custom;
    default: return {start:shift(today,period==='seven'?-6:-29),end:today};
  }
}

export function inRange(day:string|undefined,range:Range|null) {
  return !range || (!!day && day>=range.start && day<=range.end);
}

export function trendBuckets(tasks:{created_day?:string;completion_days?:string[]}[],range:Range) {
  const length=Math.round((Date.parse(range.end)-Date.parse(range.start))/dayMs)+1;
  const width=Math.ceil(length/7);
  const buckets=Array.from({length:Math.ceil(length/width)},(_,i)=>({
    start:shift(range.start,i*width),end:shift(range.start,Math.min(length-1,(i+1)*width-1)),created:0,done:0
  }));
  for(const task of tasks) {
    const created=buckets.find(b=>inRange(task.created_day,b));
    if(created) created.created++;
    for(const date of task.completion_days ?? []) {
      const completed=buckets.find(b=>inRange(date,b));
      if(completed) completed.done++;
    }
  }
  return buckets;
}
