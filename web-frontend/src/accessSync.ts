export type Profile = {
  user: {id:string; workspace_roles:string[]; can_create_projects?:boolean};
  project_roles: {project_id:string;work_revision?:string|null;workspace_day?:string;role:string|null;can_manage:boolean;can_view_all:boolean;reporting_manager_id?:string|null}[];
};

export function normalizeProfile(profile:Profile):Profile {
  if (!profile?.user?.id) throw new Error('Unable to load your account. Please sign in again.');
  return {
    ...profile,
    user: {...profile.user,workspace_roles:Array.isArray(profile.user.workspace_roles) ? profile.user.workspace_roles : []},
    project_roles:Array.isArray(profile.project_roles) ? profile.project_roles : []
  };
}

// A tab kept open across a development update can still hold the old serialized key.
export function cachedProfile(value:Profile | string | null) {
  return value && typeof value === 'object' && value.user?.id ? normalizeProfile(value) : null;
}

export function accessKey(profile:Profile) {
  const {user,project_roles} = normalizeProfile(profile);
  return JSON.stringify([user.id,[...user.workspace_roles].sort(),!!user.can_create_projects,
    project_roles.map(p=>[p.project_id,p.role,p.can_manage,p.can_view_all,p.reporting_manager_id])
      .sort((a,b)=>String(a[0]).localeCompare(String(b[0])))]);
}

export function workKey(profile:Profile) {
  const {project_roles} = normalizeProfile(profile);
  return JSON.stringify(project_roles.map(p=>[p.project_id,p.work_revision,p.workspace_day])
    .sort(([a],[b])=>String(a).localeCompare(String(b))));
}

const channelName = 'humora-access';

export function announceAccessChange() {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(channelName);
  channel.postMessage('check');
  channel.close();
}

export function watchAccess(check:()=>Promise<void>) {
  let busy = false;
  let pending = false;
  let stopped = false;
  const refresh = async () => {
    if (stopped || document.hidden) return;
    if (busy) { pending=true; return; }
    busy=true;
    try { await check(); }
    catch { /* Retry transient errors on the next check. The API handles expired sessions. */ }
    finally {
      busy=false;
      if (pending) { pending=false; void refresh(); }
    }
  };
  const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(channelName) : null;
  if (channel) channel.onmessage=refresh;
  const timer=window.setInterval(refresh,5000);
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',refresh);
  return ()=>{
    stopped=true;
    channel?.close();
    window.clearInterval(timer);
    window.removeEventListener('focus',refresh);
    document.removeEventListener('visibilitychange',refresh);
  };
}
