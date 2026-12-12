import { LayoutDashboard, FolderKanban, ListTodo, ChartNoAxesCombined, Users, Settings2 } from 'lucide-react';

export function navigation(admin:boolean, manages:boolean) {
  const manager = admin || manages;
  return [
    {label:'Dashboard', icon:LayoutDashboard, pages:['Dashboard']},
    {label:'Projects', icon:FolderKanban, pages:['Projects','Overview','Modules']},
    {label:'Tasks', icon:ListTodo, pages:['Tasks','Board']},
    {label:'Reports', icon:ChartNoAxesCombined, pages:manager ? ['Daily work','EOD summaries','Activity'] : ['Daily work']},
    ...(manager ? [{label:'People & Access', icon:Users, pages:admin ? ['Access','Team'] : ['Team']}] : []),
    {label:'Settings', icon:Settings2, pages:['Notification settings']}
  ];
}

export const pageLabels:Record<string,string> = {
  Tasks:'List', Board:'Kanban', Projects:'All projects', Access:'Workspace access', Team:'Project team'
};
