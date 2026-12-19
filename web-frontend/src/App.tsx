import { accessLabel, withAccess, type AccountAccess } from './accountAccess';
import { requestJson } from './apiResponse';
import { accessKey, cachedProfile, normalizeProfile, workKey, type Profile, announceAccessChange, watchAccess } from './accessSync';
import { navigation, pageLabels } from './navigation';
import { DailySummaries, NotificationInbox, NotificationSettings } from './Monitoring';
import ActivityFeed from './ActivityFeed';
import TaskWorkflow, { type WorkflowTask } from './TaskWorkflow';
import DailyWork from './DailyWork';
import DashboardProgress from './DashboardProgress';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  LogOut, ArrowRight, Bell,
  Check, CheckCheck, Clock3, Command,
  ListTodo, Plus, Search,
  X, Zap, Layers3, CircleDot,
  Ellipsis, UserRoundPlus,
  BriefcaseBusiness, AlertCircle, RefreshCw, Eye, EyeOff, Menu, PanelLeftClose, PanelLeftOpen
} from 'lucide-react';

let API = '';
export function configureApi(origin: string) { API = origin; }
const TOKEN_KEY = 'humora_session_token';


type Project = {
  id: string; name: string; project_key: string; description?: string; status: string;
  project_type?: keyof typeof projectTypes | null;
  start_date?: string; target_date?: string; total_tasks: number; completed_tasks: number;
  blocked_tasks: number; overdue_tasks: number; pending_tasks: number; review_tasks: number;
  can_manage: boolean; primary_manager_id?: string; primary_manager_name?: string; primary_manager_access?: AccountAccess;
};
const projectStatuses = { planning: 'Planning', active: 'Active', on_hold: 'On hold', completed: 'Completed', archived: 'Archived' };
const projectTypes = { internal: 'Internal', client: 'Client' };
const projectLabel = (project: Project) => project.project_type ? projectTypes[project.project_type] : project.project_key;
const taskStatuses = { todo: 'To do', in_progress: 'In progress', in_review: 'In review', blocked: 'Blocked', changes_required: 'Changes required', done: 'Done', cancelled: 'Cancelled' };
const dateOnly = (value?: string | null) => value?.slice(0, 10) || '';
const projectStatus = (value: string) => projectStatuses[value as keyof typeof projectStatuses] ?? value;
type Task = WorkflowTask & { project_id: string; manager_id?: string; id: string; title: string; description?: string; status: string; priority: string; progress: number; assignee_id?: string; assignee_name?: string; topic_title?: string; node_id?: string; due_date?: string };
type Member = { id: string; user_id: string; full_name: string; email: string; role: string; project_visibility?: boolean; reporting_manager_id?: string; access_status?: AccountAccess };
const isProjectManager = (member: Member) => ['owner', 'project_manager'].includes(member.role);
type Node = { id: string; description?: string; parent_id?: string; node_type: string; title: string; task_count: number; completed_tasks: number };

async function api(path: string, init?: RequestInit, download = false) {
  const token = sessionStorage.getItem(TOKEN_KEY);
  const data = await requestJson(`${API}/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init?.headers || {}) }
  }, () => {
    if (token && sessionStorage.getItem(TOKEN_KEY) === token) {
      sessionStorage.removeItem(TOKEN_KEY);
      window.dispatchEvent(new Event('humora-session-ended'));
    }
  }, download);
  if (['/auth/me','/auth/login'].includes(path)) return normalizeProfile(data);
  return data;
}

type Role = 'admin' | 'reporter' | 'project_manager';
type AuthUser = { id: string; full_name: string; email: string; workspace_roles: Role[]; can_create_projects?: boolean };
type ManagedAccount = AuthUser & { access_granted: boolean; disabled: boolean; password_viewable: boolean };
const roleLabels: Record<Role, string> = { admin: 'Admin', reporter: 'Contributor', project_manager: 'Project Manager' };

const initials = (name = '') => name.split(' ').filter(Boolean).slice(0, 2).map(x => x[0]).join('').toUpperCase();
const palette = ['lavender', 'mint', 'peach', 'blue', 'pink'];

function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('humora-theme');
    return saved === 'light' || saved === 'dark' ? saved :
      window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('humora-theme', theme);
  }, [theme]);
  const [myTasks,setMyTasks] = useState(false);
  const [query,setQuery] = useState('');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [workRevision,setWorkRevision] = useState('');
  const currentAccess = useRef<Profile | null>(null);
  const loadVersion = useRef(0);
  const [checkingSession, setCheckingSession] = useState(() => !!sessionStorage.getItem(TOKEN_KEY));
  const [resetToken,setResetToken] = useState(() => location.hash.startsWith('#reset=') ? location.hash.slice(7) : undefined);
  const [authMode, setAuthMode] = useState<'login' | 'forgot' | 'reset'>(resetToken === undefined ? 'login' : 'reset');
  const [confirmation,setConfirmation] = useState('');
  const [authNotice,setAuthNotice] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [notificationLink, setNotificationLink] = useState(() => new URLSearchParams(window.location.search).get('notification') || undefined);
  const [active, setActive] = useState(() => notificationLink ? 'Notifications' : 'Dashboard');
  const [unread, setUnread] = useState(0);
  const [selectedDay, setSelectedDay] = useState('');
  const [workView, setWorkView] = useState<'mine' | 'managed'>('managed');
  const [workspaceTasks, setWorkspaceTasks] = useState<Task[]>([]);
  const [workflow, setWorkflow] = useState<Task | null>(null);
  const [invitation, setInvitation] = useState(() => location.hash.match(/^#invite=([a-f0-9]{64})$/)?.[1]);
  const clearInvitation = () => {
    history.replaceState(null, '', location.pathname);
    setInvitation(undefined);
    setAuthError('');
  };
  const [taskManager, setTaskManager] = useState('');
  const [deadlineReason, setDeadlineReason] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState('');
  const [loadedProjectId, setLoadedProjectId] = useState('');
  const [reviewId, setReviewId] = useState<string>();
  const [accounts, setAccounts] = useState<ManagedAccount[]>([]);
  const [accountForm, setAccountForm] = useState<'create' | ManagedAccount | null>(null);
  const project = projects.find(item => item.id === projectId);
  const isAdmin = authUser?.workspace_roles.includes('admin');
  const [tasks, setTasks] = useState<Task[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [nodes, setNodes] = useState<Node[]>([]);
  const [loading, setLoading] = useState(true);
  const canManageWorkspace = isAdmin || !!authUser?.can_create_projects && authUser.workspace_roles.includes('project_manager');
  const hasManagedProjects = isAdmin || projects.some(item => item.can_manage);
  const canEditProject = !loading && !!project?.can_manage && loadedProjectId === projectId;
  const canManage = canEditProject && project?.status !== 'archived';
  const [projectForm, setProjectForm] = useState<{ existing?: Project } | null>(null);
  const [projectFilter, setProjectFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [taskDue, setTaskDue] = useState('');
  const [error, setError] = useState('');
  const [modal, setModal] = useState<'task' | 'module' | 'member' | 'remove-member' | null>(null);
  const [search, setSearch] = useState('');
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDescription, setTaskDescription] = useState('');
  const [taskPriority, setTaskPriority] = useState('medium');
  const [taskAssignee, setTaskAssignee] = useState('');
  const [taskNode, setTaskNode] = useState('');
  const [editingNode, setEditingNode] = useState<Node | null>(null);
  const [nodeType, setNodeType] = useState('module');
  const [memberEmail, setMemberEmail] = useState('');
  const [editingMember, setEditingMember] = useState<Member | null>(null);
  const [memberRole, setMemberRole] = useState('member');
  const targetMember = editingMember || members.find(member => member.email?.toLowerCase() === memberEmail.trim().toLowerCase());
  const removingMember = modal === 'remove-member';
  const needsManagerTransfer = !!targetMember && (removingMember || memberRole !== 'project_manager') &&
    (targetMember.user_id === project?.primary_manager_id ||
      members.some(member => member.reporting_manager_id === targetMember.user_id) ||
      tasks.some(task => task.manager_id === targetMember.user_id));
  const needsAssigneeTransfer = !!targetMember && (removingMember || memberRole === 'viewer') &&
    tasks.some(task => task.assignee_id === targetMember.user_id);
  const unavailableAccounts = new Set(accounts.filter(account => account.disabled || !account.access_granted).map(account => account.id));
  const replacementMembers = members.filter(member => member.user_id !== targetMember?.user_id &&
    !accessLabel(member.access_status) && (needsManagerTransfer ? isProjectManager(member) : member.role !== 'viewer'));
  const managerCandidates = needsManagerTransfer ? accounts.filter(account => account.id !== targetMember?.user_id &&
    !unavailableAccounts.has(account.id) && account.workspace_roles.includes('project_manager') &&
    !replacementMembers.some(member => member.user_id === account.id)) : [];
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    localStorage.removeItem('humora_auth_user');
    // Pasting a reset link into an already open tab can change only its fragment.
    const openReset = () => {
      if (location.hash.startsWith('#reset=')) location.reload();
    };
    window.addEventListener('hashchange',openReset);
    const endSession = () => {
      setMobileNavOpen(false);
      currentAccess.current = null;
      setWorkRevision('');
      loadVersion.current++;
      setAuthUser(null);
      setActive('Dashboard');
      setMyTasks(false);
      setQuery('');
      setSearch('');
      setWorkspaceTasks([]);
      setUnread(0);
      setWorkflow(null);
      setWorkView('managed');
      setSelectedDay('');
      setProjectForm(null);
      setProjects([]);
      setLoadedProjectId('');
      setAccounts([]);
      setAccountForm(null);
      setTasks([]);
      setMembers([]);
      setNodes([]);
      setModal(null);
    };
    window.addEventListener('humora-session-ended', endSession);
    if (resetToken !== undefined) {
      history.replaceState(null,'',location.pathname);
      setCheckingSession(false);
    } else if (invitation) setCheckingSession(false);
    else if (sessionStorage.getItem(TOKEN_KEY)) {
      api('/auth/me').then(result => setAuthUser(result.user))
        .catch(e => setAuthError(e.message)).finally(() => setCheckingSession(false));
    }
    return () => {
      window.removeEventListener('hashchange',openReset);
      window.removeEventListener('humora-session-ended',endSession);
    };
  }, []);

  const load = async (selected = projectId, background?: {profile:Profile & {user:AuthUser}; signal:AbortSignal}) => {
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (!token) return;
    const version = ++loadVersion.current;
    const stale = () => version !== loadVersion.current || sessionStorage.getItem(TOKEN_KEY) !== token || background?.signal.aborted;
    if (!background) {
      setError('');
      setLoading(true);
    }
    const get = (path:string) => api(path,{signal:background?.signal});
    try {
      const [list, profile]: [Project[], Profile & {user:AuthUser}] = await Promise.all([
        get('/projects'), background?.profile ?? get('/auth/me')
      ]);
      if (stale()) return;
      const previous = cachedProfile(currentAccess.current);
      const previousIds = new Set(previous?.project_roles.map(p=>p.project_id));
      const retained = profile.project_roles.filter(p=>previousIds.has(p.project_id));
      if (previous && accessKey(previous) !== accessKey({...profile,project_roles:retained})) {
        setWorkflow(null);
        setModal(null);
        setProjectForm(null);
        setWorkspaceTasks([]);
        setMembers([]);
        setProjects([]);
        setAccounts([]);
        setNodes([]);
        setTasks([]);
      }
      setAuthUser(profile.user);
      if (!profile.user.workspace_roles.includes('admin') && active === 'Access') setActive('Overview');
      const id = (list.find(p => p.id === selected) || list[0])?.id;
      const [accountList, membersData, nodesData, scopeTasks] = await Promise.all([
        profile.user.workspace_roles.includes('admin') ? get('/users') : [],
        id ? get(`/projects/${id}/members`) : [],
        id ? get(`/projects/${id}/tree`) : [],
        get('/tasks')
      ]);
      if (stale()) return;
      currentAccess.current = profile;
      setProjects(list);
      setAccounts(accountList);
      setProjectId(id || '');
      setLoadedProjectId(id || '');
      setTasks(scopeTasks.filter((task:Task)=>task.project_id === id));
      setWorkRevision(workKey(profile));
      setWorkflow(open => open ? scopeTasks.find((task:Task)=>task.id===open.id) ?? null : null);
      setMembers(membersData);
      setNodes(nodesData);
      setWorkspaceTasks(scopeTasks);
    } catch (e) {
      if (!stale() && !background) {
        setError(e instanceof Error ? e.message : 'Unable to connect to API');
      }
    } finally { if (!stale() && !background) setLoading(false); }
  };

  useEffect(() => {
    if (!authUser || loading || saving) return;
    const controller = new AbortController();
    const { signal } = controller;
    const stop = watchAccess(async () => {
      const version = loadVersion.current;
      const profile = await api('/auth/me',{signal});
      if (signal.aborted || version !== loadVersion.current) return;
      const previous = cachedProfile(currentAccess.current);
      if (!previous || accessKey(previous) !== accessKey(profile)) {
        await load(projectId);
      } else if (workRevision !== workKey(profile)) {
        await load(projectId,{profile,signal});
      } else if (active === 'Access' && isAdmin) {
        const users = await api('/users',{signal});
        if (!signal.aborted && version === loadVersion.current) setAccounts(users);
      }
    });
    return () => { controller.abort(); stop(); };
  },[authUser?.id,loading,saving,active,projectId,isAdmin,workRevision]);

  useEffect(() => { if (authUser) load(); }, [authUser?.id]);

  useEffect(() => {
    if (!authUser) return;
    const controller = new AbortController();
    const refresh = () => api('/notifications', { signal:controller.signal }).then(data => {
      if (!controller.signal.aborted) setUnread(data.unread);
    }).catch(() => {});
    void refresh();
    const timer = window.setInterval(refresh,60_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  },[authUser?.id,workRevision]);

  const openMonitoringTarget = async (target:string) => {
    if (isAdmin && target.startsWith('access:')) {
      setReviewId(target.slice(7));
      setActive('Access');
      await load();
      return;
    }
    if (target.startsWith('task:')) {
      const id = target.slice(5);
      try {
        const task: Task = await api(`/tasks/${encodeURIComponent(id)}`);
        setWorkflow(task);
      } catch (err) { setError(err instanceof Error ? err.message : 'Task unavailable'); }
      return;
    }
    setWorkView(target==='mine'?'mine':'managed');
    setActive('Dashboard');
  };

  const updateRoles = async (user: AuthUser, role: 'reporter' | 'project_manager' | 'can_create_projects', checked: boolean) => {
    setSaving(true);
    setError('');
    const settings = { reporter: user.workspace_roles.includes('reporter'), project_manager: user.workspace_roles.includes('project_manager'), can_create_projects: !!user.can_create_projects, [role]: checked };
    try {
      const updated: ManagedAccount = await api(`/users/${user.id}/roles`, { method: 'PATCH', body: JSON.stringify(settings) });
      announceAccessChange();
      setAccounts(previous => previous.map(account => account.id === updated.id ? updated : account));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update roles');
    } finally { setSaving(false); }
  };

  const saveAccount = (updated: ManagedAccount) => {
    setAccounts(previous => previous.some(account => account.id === updated.id)
      ? previous.map(account => account.id === updated.id ? updated : account)
      : [...previous, updated]);
    announceAccessChange();
  };

  const updateAccountAccess = async (account: ManagedAccount, settings: { access_granted: boolean } | { disabled: boolean }) => {
    setSaving(true);
    setError('');
    try {
      saveAccount(await api(`/users/${account.id}`, { method: 'PATCH', body: JSON.stringify(settings) }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update account access');
    } finally { setSaving(false); }
  };

  const completed = tasks.filter(t => t.status === 'done').length;
  const activeTotal = tasks.filter(task => task.status !== 'cancelled').length;
  const progress = activeTotal ? Math.round(completed / activeTotal * 100) : 0;
  const inProgress = tasks.filter(t => t.status === 'in_progress').length;
  const overdue = project?.overdue_tasks || 0;
  const modules = nodes.filter(n => n.node_type === 'module');
  const inTasks = active === 'Tasks' || active === 'Board';
  const personalList = inTasks && myTasks;
  const visibleTasks = personalList ? workspaceTasks : tasks;
  const filteredTasks = useMemo(() => visibleTasks.filter(t =>
    (!personalList || t.assignee_id === authUser?.id) &&
    (!selectedDay || dateOnly(t.due_date) === selectedDay) &&
    `${t.title} ${t.topic_title || ''} ${t.assignee_name || ''}`.toLowerCase().includes(search.toLowerCase())
  ), [visibleTasks, personalList, authUser?.id, search, selectedDay]);

  const openTaskForm = (task?: Task) => {
    setError('');
    setEditingTask(task ?? null);
    setTaskTitle(task?.title ?? '');
    setTaskDescription(task?.description ?? '');
    setTaskPriority(task?.priority ?? 'medium');
    setTaskAssignee(task?.assignee_id ?? '');
    setTaskNode(task?.node_id ?? '');
    setTaskDue(dateOnly(task?.due_date));
    setTaskManager(task?.manager_id ?? '');
    setDeadlineReason('');
    setModal('task');
  };

  const saveTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim() || saving) return;
    setError('');
    setSaving(true);
    try {
      await api(editingTask ? `/tasks/${editingTask.id}` : '/tasks', {
        method: editingTask ? 'PATCH' : 'POST', body: JSON.stringify({
        ...(editingTask ? { version: editingTask.version, reason: deadlineReason } : { project_id: projectId }),
        title: taskTitle.trim(), description: taskDescription, priority: taskPriority,
        ...(!editingTask || taskDue !== dateOnly(editingTask.due_date) ? { due_date: taskDue } : {}),
        ...(!editingTask || taskAssignee !== (editingTask.assignee_id ?? '') ? { assignee_id: taskAssignee } : {}),
        ...(taskManager ? { manager_id: taskManager } : {}), node_id: taskNode || null
      })});
      announceAccessChange();
      setModal(null); setTaskTitle(''); setTaskDescription(''); setTaskDue(''); setTaskAssignee(''); setTaskNode('');
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save task'); }
    finally { setSaving(false); }
  };

  const openNodeForm = (node?: Node) => {
    setEditingNode(node ?? null);
    setNodeType(node?.node_type ?? 'module');
    setError('');
    setModal('module');
  };

  const saveNode = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setSaving(true);
    try {
      await api(editingNode ? `/nodes/${editingNode.id}` : '/nodes', {
        method: editingNode ? 'PATCH' : 'POST',
        body: JSON.stringify({ ...values, project_id: projectId, node_type: nodeType, parent_id: values.parent_id || null })
      });
      setModal(null);
      announceAccessChange();
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to save the node'); }
    finally { setSaving(false); }
  };

  const openMemberForm = (member: Member | null, remove = false) => {
    setError('');
    setEditingMember(member);
    setMemberEmail(member?.email || '');
    setMemberRole(member ? (isProjectManager(member) ? 'project_manager' : member.role) : 'member');
    setModal(remove ? 'remove-member' : 'member');
  };

  const saveMember = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const replacement_user_id = values.get('replacement_user_id') || undefined;
    const memberPath = `/projects/${projectId}/members`;
    setSaving(true);
    setError('');
    try {
      if (removingMember && editingMember) {
        await api(`${memberPath}/${editingMember.user_id}`, {
          method: 'DELETE', body: JSON.stringify({ replacement_user_id })
        });
      } else {
        await api(memberPath, {
          method: 'POST',
          body: JSON.stringify({
            ...(editingMember ? { user_id: editingMember.user_id } : { email: memberEmail }),
            role: memberRole,
            project_visibility: values.get('project_visibility') === 'on',
            reporting_manager_id: values.get('reporting_manager_id') || null,
            replacement_user_id
          })
        });
      }
      announceAccessChange();
      setModal(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update project team');
    } finally { setSaving(false); }
  };

  const selectProject = (id: string) => {
    setModal(null);
    setTaskNode('');
    setTaskAssignee('');
    setSearch('');
    if (active === 'Projects') setActive('Overview');
    load(id);
  };

  const saveProject = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    const values = Object.fromEntries(new FormData(event.currentTarget));
    const id = projectForm?.existing?.id;
    try {
      const saved: Project = await api(id ? `/projects/${id}` : '/projects', {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify({ ...values, primary_manager_id: values.primary_manager_id || undefined, start_date: values.start_date || null, target_date: values.target_date || null })
      });
      setProjectForm(null);
      setActive('Overview');
      setTaskNode('');
      setTaskAssignee('');
      announceAccessChange();
      await load(saved.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save project');
    } finally { setSaving(false); }
  };

  function switchAuth(mode:'login'|'forgot') {
    setAuthMode(mode);
    setAuthError('');
    setAuthNotice('');
    setAuthPassword('');
    setConfirmation('');
    setShowPassword(false);
    setResetToken(undefined);
  }

  const submitAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError('');
    setAuthNotice('');
    try {
      if (authMode === 'forgot') {
        await api('/auth/forgot-password',{method:'POST',body:JSON.stringify({email:authEmail})});
        switchAuth('login');
        setAuthNotice('Password reset requested.');
        return;
      }
      if (authMode === 'reset') {
        if (authPassword !== confirmation) throw new Error('The passwords do not match.');
        await api('/auth/reset-password',{method:'POST',body:JSON.stringify({token:resetToken,password:authPassword})});
        sessionStorage.removeItem(TOKEN_KEY);
        switchAuth('login');
        setAuthNotice('Your password has been reset. Sign in with your new password.');
        return;
      }
      const result = await api('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: authEmail, password: authPassword, invitation })
      });
      sessionStorage.setItem(TOKEN_KEY, result.token);
      if (invitation) announceAccessChange();
      setAuthUser(result.user);
      setAuthPassword('');
      if (invitation) clearInvitation();
    } catch (e) {
      setAuthError(e instanceof Error ? e.message : 'Authentication failed');
    } finally {
      setAuthLoading(false);
    }
  };

  const logout = async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch (e) {
      if (sessionStorage.getItem(TOKEN_KEY)) {
        setError(e instanceof Error ? e.message : 'Could not sign out');
        return;
      }
    }
    sessionStorage.removeItem(TOKEN_KEY);
    window.dispatchEvent(new Event('humora-session-ended'));
  };

  const navItems = navigation(!!isAdmin, !!hasManagedProjects);
  const section = navItems.find(item => item.pages.includes(active));
  const now = new Date();
  const workspaceDay = currentAccess.current?.project_roles[0]?.workspace_day ||
    new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const projectPage = ['Overview','Modules','Tasks','Board','Daily work','Team'].includes(active);
  const choices = active === 'Team' ? projects.filter(item => item.can_manage) : projects;

  function navigate(page:string) {
    if (!inTasks || !['Tasks','Board'].includes(page)) {
      setSearch('');
      setMyTasks(false);
    }
    setMobileNavOpen(false);
    setActive(page);
    if (page === 'Access') {
      setReviewId(undefined);
      void load();
    }
    if (page === 'Team' && !project?.can_manage) {
      const managed = projects.find(item => item.can_manage);
      if (managed) void load(managed.id);
    }
  }

  useEffect(() => {
    if (!loading && !section && active !== 'Notifications') setActive('Dashboard');
  },[loading,active,section?.label]);

  if (checkingSession) return <main className="auth-form-panel">Checking session…</main>;

  if (!authUser) {
    return (
      <div className="auth-shell">
        <section className="auth-brand-panel">
          <div className="auth-brand"><div className="brand-mark"><Command size={19}/></div><span>HUMORA</span></div>
          <div className="auth-brand-copy">
            <div className="section-kicker">ONE WORKSPACE. EVERY MILESTONE.</div>
            <h1>Turn plans into<br/><span>progress.</span></h1>
            <p>Bring projects, priorities, tasks and teammates into one clear workspace.</p>
          </div>

        </section>
        <main className="auth-form-panel">
          <div className="auth-card">
            <div className="auth-mobile-brand"><div className="brand-mark"><Command size={19}/></div><b>HUMORA.</b></div>
            <div className="section-kicker">{authMode === 'login' ? 'WELCOME BACK' : 'ACCOUNT RECOVERY'}</div>
            <h2>{{login:'Sign in to your workspace',forgot:'Forgot password?',reset:'Choose a new password'}[authMode]}</h2>
            <p className="auth-subtitle">{{login:'Enter your details to continue.',forgot:'Workspace admins can request a reset link. If you use a staff account, contact your admin.',reset:'Use at least 8 characters. Changing your password signs you out on all devices.'}[authMode]}</p>
            {authNotice && <p role="status" className="auth-notice">{authNotice}</p>}
            {invitation && <div className="auth-switch">Use your invited email to accept. <button type="button" onClick={clearInvitation}>Skip invitation</button></div>}
            {authError && <div role="alert" className="auth-error"><AlertCircle size={16}/><span>{authError}</span></div>}
            <form key={authMode} onSubmit={submitAuth}>
              {authMode!=='reset' && <Field label="Email address"><input required autoComplete="email" type="email"  value={authEmail} onChange={e=>setAuthEmail(e.target.value)} placeholder="you@company.com"/></Field>}
              {authMode!=='forgot' && <>
                  <Field label={authMode==='reset'?'New password':'Password'}>
                    <div className="password-field">
                      <input required autoComplete={authMode==='login'?'current-password':'new-password'} maxLength={1024} type={showPassword ? 'text' : 'password'} minLength={8} value={authPassword} onChange={e=>setAuthPassword(e.target.value)} placeholder={authMode !== 'login' ? 'At least 8 characters' : 'Enter your password'}/>
                      <button type="button" aria-label={showPassword ? 'Hide password' : 'View password'} onClick={()=>setShowPassword(v=>!v)}>{showPassword?<EyeOff size={17}/>:<Eye size={17}/>}</button>
                    </div>
                  </Field>
                {authMode==='reset' && <Field label="Confirm new password"><input type="password" required minLength={8} maxLength={1024} autoComplete="new-password" value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></Field>}
              </>}
              {authMode==='login' && <button className="forgot-link" type="button" disabled={authLoading} onClick={()=>switchAuth('forgot')}>Forgot password?</button>}
              <button className="button button-primary auth-submit" type="submit" disabled={authLoading}>
                {authLoading ? 'Please wait…' : {login:'Sign in',forgot:'Send reset link',reset:'Reset password'}[authMode]}<ArrowRight size={16}/>
              </button>
            </form>
            <div className="auth-switch">
              {authMode === 'login' ? 'Need an account? Contact your workspace admin.' :
                <button type="button" disabled={authLoading} onClick={()=>switchAuth('login')}>Back to sign in</button>}
              {authMode==='reset' && authError && <button type="button" disabled={authLoading} onClick={()=>switchAuth('forgot')}>Request another link</button>}
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className={`app-shell${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
      <header className="mobile-header">
        <div className="auth-brand"><div className="brand-mark"><Command size={19}/></div>HUMORA</div>
        <button type="button" className="button button-quiet" aria-expanded={mobileNavOpen}
          aria-controls="workspace-sidebar" onClick={() => setMobileNavOpen(open => !open)}>
          {mobileNavOpen ? <X size={18}/> : <Menu size={18}/>} Menu
        </button>
      </header>
      <aside id="workspace-sidebar" className={`sidebar${mobileNavOpen ? ' mobile-nav-open' : ''}`}>
        <div className="brand"><div className="brand-mark"><Command size={19}/></div><span>HUMORA</span>
          <button type="button" className="icon-button sidebar-toggle" title="Hide sidebar" aria-label="Hide sidebar"
            aria-controls="workspace-sidebar" aria-expanded={!sidebarCollapsed} onClick={() => setSidebarCollapsed(true)}>
            <PanelLeftClose size={18}/>
          </button>
        </div>
        <nav aria-label="Workspace">
          {navItems.map(item => {
            const Icon = item.icon;
            return <button key={item.label} aria-label={item.label} aria-current={section === item ? 'page' : undefined}
              title={item.label} className={`nav-link ${section === item ? 'active' : ''}`}
              onClick={() => navigate(item.pages[0])}>
              <Icon size={18}/><span>{item.label}</span>
            </button>;
          })}
        </nav>
        <div className="sidebar-bottom">
          <button className="profile-row" aria-label={authUser.full_name + ' · Sign out'} onClick={logout} title="Sign out"><div className="avatar avatar-lavender">{initials(authUser.full_name)}</div><span><b>{authUser.full_name}</b><small>{authUser.workspace_roles.map(role => roleLabels[role]).join(' · ') || 'Member'} · Sign out</small></span><LogOut size={16}/></button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          {sidebarCollapsed && <button type="button" className="icon-button sidebar-reopen" title="Show sidebar"
            aria-label="Show sidebar" aria-controls="workspace-sidebar" aria-expanded={false} onClick={() => setSidebarCollapsed(false)}>
            <PanelLeftOpen size={18}/>
          </button>}
          <div className="global-search" onKeyDown={e => { if (e.key==='Escape') setQuery(''); }}
            onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setQuery(''); }}>
            <Search size={16}/><input aria-label="Search tasks and projects" type="search" placeholder="Search tasks, projects or people…" value={query} onChange={e=>setQuery(e.target.value)}/>
            {query.trim() && <div className="search-results">
              {projects.filter(p=>p.name.toLowerCase().includes(query.trim().toLowerCase())).map(p=>
                <button key={p.id} onClick={()=>{setQuery('');navigate('Overview');void load(p.id);}}>{p.name}<small>Project</small></button>)}
              {workspaceTasks.filter(t=>[t.title,t.assignee_name,t.manager_name,t.topic_title].join(' ').toLowerCase().includes(query.trim().toLowerCase())).map(t=>
                <button key={t.id} onClick={()=>{setQuery('');setWorkflow(t);}}>{t.title}<small>{t.project_name} · {withAccess(t.assignee_name || 'Unassigned', t.assignee_access)}</small></button>)}
              <span>No matching results</span>
            </div>}
          </div>
          <div className="top-actions">
            <button type="button" className="button button-quiet theme-switch"
              onClick={()=>setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</button>
            <div className="workspace-calendar">
              <input className="header-date" type="date" aria-label="Workspace calendar"
                value={selectedDay || workspaceDay} onChange={event => setSelectedDay(event.target.value)}/>
              {selectedDay && <button type="button" className="text-button" onClick={() => setSelectedDay('')}>Clear date</button>}
            </div>
            <details className="quick" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open=false;}}
              onKeyDown={e=>{if(e.key==='Escape') e.currentTarget.open=false;}}>
              <summary className="button button-primary"><Plus size={15}/>Quick actions</summary>
              <div onClick={e=>{e.currentTarget.parentElement?.removeAttribute('open');}}>
                {canManageWorkspace && <button onClick={()=>setProjectForm({})}>Create project</button>}
                {canManage && <button onClick={()=>openTaskForm()}>Create task in {project?.name}</button>}
                <button onClick={()=>navigate('Daily work')}>Daily work</button>
                <button onClick={()=>{navigate('Tasks');setMyTasks(true);setSearch('');}}>My tasks</button>
              </div>
            </details>
            <button className="icon-button" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
              onClick={() => { setNotificationLink(undefined); navigate('Notifications'); }}><Bell size={17}/>{unread>0 && <i/>}</button>
            <button className="icon-button" title="Refresh workspace" aria-label="Refresh workspace" disabled={loading} onClick={() => load()}><RefreshCw size={16}/></button>
          </div>
        </header>

        <div className="page-content">
          {active !== 'Dashboard' && <h1 className="page-title">{section?.label || 'Notifications'}</h1>}
          {(projectPage || active === 'Notification settings' || (section?.pages.length ?? 0)>1) &&
            <div className="view-tools">
              {section && section.pages.length > 1 && <div className="view-switch" role="group" aria-label={section.label + ' views'}>
                {section.pages.map(page => <button key={page} aria-pressed={active === page}
                  onClick={() => navigate(page)}>{pageLabels[page] || page}</button>)}
              </div>}
          {(projectPage || (active === 'Notification settings' && hasManagedProjects)) &&
                <select aria-label="Project" value={personalList ? 'mine' : projectId} disabled={loading || !choices.length} onChange={e => {
                  if (e.target.value==='mine') { setMyTasks(true);return; }
                  setMyTasks(false);
                  selectProject(e.target.value);
                }}>
                  {inTasks && <option value="mine">My tasks · All projects</option>}
                  {!choices.length && <option value="">No projects available</option>}
                  {choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>}
              {section?.label === 'Tasks' && <label className="task-search"><Search size={16}/><input type="search" aria-label="Search tasks" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search tasks or people"/></label>}
            </div>}
          {error && <div className="error-banner"><AlertCircle size={17}/><span>{error}</span><button onClick={() => load()}><RefreshCw size={15}/> Retry</button><button className="dismiss" onClick={() => setError('')}><X size={16}/></button></div>}
          {active === 'Notifications' && <NotificationInbox request={api} onOpen={target => { void openMonitoringTarget(target); }}
            onUnread={setUnread} selected={notificationLink}/>}
          {active === 'EOD summaries' && hasManagedProjects && <DailySummaries request={api} admin={!!isAdmin} onOpen={target => { void openMonitoringTarget(target); }}/>}
          {active === 'Notification settings' && <NotificationSettings request={api} admin={!!isAdmin} project={project}/>}
          {active === 'Dashboard' && (() => {
            const managed = !!hasManagedProjects && workView === 'managed';
            const queue = workspaceTasks.filter(task => managed ? task.can_manage : task.assignee_id === authUser.id);
            const hour = new Date().getHours();
            return <>
              <div className="dashboard-title">
                <div><h1>Good {hour<12?'morning':hour<17?'afternoon':'evening'}, {authUser.full_name.trim().split(/\s+/)[0]}</h1>
                  <p>Overview · {managed ? isAdmin ? 'Workspace' : 'Managed projects' : 'My tasks'}</p></div>
                {hasManagedProjects && <select aria-label="Dashboard scope" value={workView} onChange={e=>setWorkView(e.target.value==='mine'?'mine':'managed')}>
                  <option value="managed">{isAdmin?'All projects':'Managed projects'}</option><option value="mine">My tasks</option>
                </select>}
              </div>
              {!loading && !projects.length && !canManageWorkspace && <p role="status">No projects assigned yet. Your admin or project manager can add you to a project.</p>}
              <DashboardProgress workspaceDay={workspaceDay} selectedDay={selectedDay} onClearDay={() => setSelectedDay('')} milestones={(managed ? projects.filter(p=>p.can_manage) : projects)
                .filter(p=>p.status!=='archived' && p.status!=='completed' && p.target_date)
                .map(p=>({id:p.id,name:p.name,date:dateOnly(p.target_date)}))}
                onProject={id=>{navigate('Overview');void load(id);}} onTasks={()=>navigate('Tasks')} tasks={queue} statusLabels={taskStatuses} loading={loading} onOpen={setWorkflow}/>
            </>;
          })()}
          {active === 'Activity' && hasManagedProjects && <ActivityFeed revision={workRevision} request={api} admin={!!isAdmin}
            key={JSON.stringify([authUser.id,isAdmin,projects.filter(p => p.can_manage).map(p => p.id)])}/>}
          {active === 'Projects' && <section className="panel full-panel">
            <div className="panel-heading"><h2>Projects</h2><div className="welcome-actions">

              {canManageWorkspace && <button className="button button-primary" onClick={() => { setError(''); setProjectForm({}); }}><Plus size={16}/> Create project</button>}
            </div></div>
            {projects.length > 0 && <div className="portfolio-filters">
              <Field label="Find a project"><input value={projectFilter} onChange={event => setProjectFilter(event.target.value)} placeholder="Name, key, or description"/></Field>
              <Field label="Status"><select value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
                <option value="">All statuses</option>
                {Object.entries(projectStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></Field>
            </div>}
            <div className="portfolio-grid">{projects.filter(item =>
              (!statusFilter || item.status === statusFilter) &&
              `${item.name} ${projectLabel(item)} ${item.project_key} ${item.description || ''}`.toLowerCase().includes(projectFilter.trim().toLowerCase())
            ).map(item => {
              const percent = item.total_tasks ? Math.round(item.completed_tasks * 100 / item.total_tasks) : 0;
              return <article className="portfolio-card" key={item.id}>
                <div className="portfolio-card-header"><span className="role-tag">{projectLabel(item)}</span><span className="project-status">{projectStatus(item.status)}</span></div>
                <h3>{item.name}</h3>
                {item.description && <p>{item.description}</p>}
                {item.primary_manager_name && accessLabel(item.primary_manager_access) && <p>Primary manager · {withAccess(item.primary_manager_name, item.primary_manager_access)}</p>}
                <div className="progress-track" role="progressbar" aria-label={`${item.name} completion`} aria-valuenow={percent}><span style={{width: `${percent}%`}}/></div>
                <p>{item.completed_tasks} of {item.total_tasks} done · {item.blocked_tasks} blocked · {item.overdue_tasks} overdue</p>
                {item.target_date && <p>Target {dateOnly(item.target_date)}</p>}
                <button className="button button-outline" disabled={loading} onClick={() => selectProject(item.id)}>Open project <ArrowRight size={15}/></button>
              </article>;
            })}</div>
            {!projects.length && <EmptyState text={loading ? 'Loading projects…' : 'No projects are available to your account.'}/>}
          </section>}
          {active === 'Access' && isAdmin && <section className="panel full-panel">
            <div className="panel-heading"><h2>Workspace access</h2>
              <button className="button button-primary" disabled={saving || loading} onClick={() => setAccountForm('create')}><UserRoundPlus size={16}/> Create user</button>
            </div>
            <div className="team-grid">{[...accounts].sort((a,b) => Number(b.id === reviewId) - Number(a.id === reviewId)).map(account => <div className="team-card" key={account.id}>
              {account.id === reviewId && <span className="role-tag">Selected account</span>}
              <h3>{account.full_name}</h3><p>{account.email}</p>
              {account.workspace_roles.includes('admin') ? <span className="role-tag">Admin</span> :
                (['reporter', 'project_manager'] as const).map(role => <div key={role}>
                  <label><input type="checkbox" checked={account.workspace_roles.includes(role)} disabled={saving || loading}
                    onChange={event => updateRoles(account, role, event.target.checked)}/> {roleLabels[role]}</label>
                </div>)}
              {account.workspace_roles.includes('project_manager') && <label><input type="checkbox"
                checked={!!account.can_create_projects} disabled={saving || loading}
                onChange={event => updateRoles(account, 'can_create_projects', event.target.checked)}/> Can create projects</label>}
              {!account.workspace_roles.includes('admin') && <>
                <p>{account.disabled ? 'Disabled' : account.access_granted ? 'Access granted' : 'Access revoked'}</p>
                <div className="account-actions">
                  <button className="button button-outline" disabled={saving || loading} onClick={() => setAccountForm(account)}>Manage password</button>
                  <button className="button button-quiet" disabled={saving || loading} onClick={() => updateAccountAccess(account, { access_granted: !account.access_granted })}>{account.access_granted ? 'Revoke access' : 'Grant access'}</button>
                  <button className="button button-quiet" disabled={saving || loading} onClick={() => updateAccountAccess(account, { disabled: !account.disabled })}>{account.disabled ? 'Enable user' : 'Disable user'}</button>
                </div>
              </>}
            </div>)}</div>
          </section>}
          {projectPage && !project && <section className="panel full-panel">
            <div className="panel-heading"><h2>Projects</h2><button className="button button-quiet" disabled={loading} onClick={() => load()}><RefreshCw size={16}/> Refresh</button></div>
            <EmptyState text={loading ? 'Loading projects…' : 'No projects are available to your account.'}/>
          </section>}
          {projectPage && project && <>
          {active === 'Overview' && <>
          <section className="welcome-row">
            <div><div className="eyebrow">{projectLabel(project)} · {projectStatus(project.status)}</div>
              <h1>{project.name}</h1>
              {project.description && <p className="intro">{project.description}</p>}
              {project.primary_manager_name && accessLabel(project.primary_manager_access) && <p>Primary manager · {withAccess(project.primary_manager_name, project.primary_manager_access)}</p>}
            </div>
            <div className="welcome-actions">{canEditProject && <button className="button button-quiet" onClick={() => { setError(''); setProjectForm({ existing: project }); }}>Edit project</button>}<button className="button button-quiet" disabled={loading} onClick={() => load()}><RefreshCw size={16}/> Refresh</button>{canManage && <button className="button button-primary" onClick={() => openTaskForm()}><Plus size={17}/> Create task</button>}</div>
          </section>

          <section className="project-strip">
            <div className="project-symbol"><BriefcaseBusiness size={21}/></div>
            <div className="project-name"><span>PROJECT SCHEDULE</span><b>{dateOnly(project.start_date) || 'No start date'} → {dateOnly(project.target_date) || 'No target date'}</b></div>
            <div className="project-status"><span className="status-dot"/> {projectStatus(project.status)}</div>
            <div className="strip-progress"><div className="strip-progress-label"><span>Overall progress</span><b>{progress}%</b></div><div className="progress-track"><span style={{ width: `${progress}%` }}/></div></div>
            <div className="project-team"><div className="avatar-stack">{members.slice(0,4).map((m,i)=><div key={m.id} className={`avatar avatar-${palette[i % palette.length]}`} title={m.full_name}>{initials(m.full_name)}</div>)}</div>{canManage && <button aria-label="Add member" className="add-mini" onClick={() => setModal('member')}><Plus size={15}/></button>}</div>
          </section>

            <section className="stats-grid">
              <StatCard title="Total tasks" value={String(activeTotal).padStart(2,'0')} note="Across all modules" icon={<ListTodo size={18}/>} tone="blue" trend="Live count"/>
              <StatCard title="In progress" value={String(inProgress).padStart(2,'0')} note="Currently being worked on" icon={<Zap size={18}/>} tone="amber" trend="Active"/>
              <StatCard title="Completed" value={String(completed).padStart(2,'0')} note="Successfully delivered" icon={<CheckCheck size={18}/>} tone="green" trend={`${progress}% complete`}/>
              <StatCard title="Overdue" value={String(overdue).padStart(2,'0')} note="Needs attention" icon={<Clock3 size={18}/>} tone="rose" trend={overdue ? 'Review needed' : 'On track'}/>
            </section>

            <section className="content-grid">
              <div className="panel tasks-panel">
                <div className="panel-heading"><div><div className="section-kicker">STAY IN MOTION</div><h2>Task overview</h2></div><button className="text-button" onClick={() => navigate('Tasks')}>View all <ArrowRight size={15}/></button></div>
                <div className="task-table">
                  <div className="table-head"><span>TASK</span><span>ASSIGNEE</span><span>PRIORITY</span><span>STATUS</span></div>
                  {filteredTasks.slice(0,5).map(task => <TaskRow key={task.id} task={task} members={members} onStatus={() => setWorkflow(task)}/>)}
                  {!filteredTasks.length && <EmptyState text="No tasks found."/>}
                </div>
              </div>
              <div className="panel modules-panel">
                <div className="panel-heading"><div><div className="section-kicker">BUILD IN LAYERS</div><h2>Module progress</h2></div><button className="icon-button small"><Ellipsis size={18}/></button></div>
                <div className="module-list">
                  {modules.slice(0,5).map((m,i) => {
                    const pct = m.task_count ? Math.round(m.completed_tasks / m.task_count * 100) : 0;
                    return <div className="module-item" key={m.id}><div className={`module-glyph glyph-${i%4}`}><Layers3 size={17}/></div><div className="module-info"><div className="module-title-line"><b>{m.title}</b><span>{pct}%</span></div><div className="module-bar"><span style={{width:`${pct}%`}}/></div><small>{m.completed_tasks} of {m.task_count} tasks complete</small></div></div>;
                  })}
                  {!modules.length && <EmptyState text="No modules added yet."/>}
                </div>
                {canManage && <button className="button button-outline full-button" onClick={() => openNodeForm()}><Plus size={16}/> Add node</button>}
              </div>
            </section>
            <section className="bottom-grid">
              <div className="panel team-panel"><div className="panel-heading"><div><div className="section-kicker">PEOPLE MAKE PROGRESS</div><h2>Project team</h2></div>{canEditProject && <button className="text-button" onClick={() => navigate('Team')}>Manage team <ArrowRight size={15}/></button>}</div>
                <div className="team-list">{members.slice(0,4).map((m,i)=><div className="team-member" key={m.id}><div className={`avatar avatar-${palette[i%palette.length]}`}>{initials(m.full_name)}</div><div className="member-info"><b>{withAccess(m.full_name, m.access_status)}</b><small>{m.email}</small></div><span className="role-tag">{m.role.replace('_',' ')}</span></div>)}{!members.length&&<EmptyState text="No teammates have been added."/>}</div>
              </div>
              <div className="panel pulse-panel"><div className="panel-heading"><div><div className="section-kicker">PROJECT HEALTH</div><h2>Delivery pulse</h2></div><span className="pulse-badge"><span/> Live</span></div><div className="pulse-score"><strong>{progress}</strong><span>%</span><div><b>Completion</b><small>Based on completed tasks</small></div></div><div className="pulse-footer"><span><i className="legend-dot done"/>Completed <b>{completed}</b></span><span><i className="legend-dot open"/>Remaining <b>{activeTotal-completed}</b></span></div></div>
            </section>
          </>}

          {active === 'Daily work' && (loading ? <EmptyState text="Loading project…" /> :
            loadedProjectId === projectId && <DailyWork workRevision={workRevision} key={projectId} projectId={projectId} userId={authUser.id}
              tasks={tasks} request={api} canManage={!!canManage} canLog={project.status !== 'archived'}/>)}

          {active === 'Board' && <section className="panel full-panel">
            <div className="panel-heading"><h2>{personalList ? 'My tasks' : 'Task board'}</h2>{canManage && !personalList && <button className="button button-primary" onClick={() => openTaskForm()}><Plus size={16}/> Create task</button>}</div>
            <div className="task-board">{Object.entries(taskStatuses).map(([status, label]) => {
              const column = filteredTasks.filter(task => task.status === status);
              return <section className="board-column" key={status} aria-label={label}>
                <h3>{label} <span>{column.length}</span></h3>
                {column.map(task => <article className="board-task" key={task.id}>
                  <h4>{task.title}</h4>
                  {personalList && <p>{task.project_name}</p>}
                  <p>{withAccess(task.assignee_name || 'Unassigned', task.assignee_access)}{task.due_date && ` · Due ${dateOnly(task.due_date)}`}</p>
                  {task.description && <p>{task.description}</p>}
                  <span className={`priority priority-${task.priority}`}>{task.priority}</span>
                  <div className="tracker-actions"><button className="button button-outline" onClick={() => setWorkflow(task)}>Open task</button></div>
                </article>)}
              </section>;
            })}</div>
          </section>}

          {active === 'Tasks' && <section className="panel full-panel"><div className="panel-heading"><div><div className="section-kicker">WORK QUEUE</div><h2>{personalList ? 'My tasks' : 'Project tasks'}</h2></div>{canManage && !personalList && <button className="button button-primary" onClick={() => openTaskForm()}><Plus size={16}/> Create task</button>}</div><div className="task-table"><div className="table-head"><span>TASK</span><span>ASSIGNEE</span><span>PRIORITY</span><span>STATUS</span></div>{filteredTasks.map(t=><TaskRow key={t.id} task={t} members={members} onStatus={() => setWorkflow(t)}/>)}{!filteredTasks.length && <EmptyState text="No matching tasks."/>}</div></section>}

          {active === 'Modules' && <section className="panel full-panel"><div className="panel-heading"><div><div className="section-kicker">PRODUCT STRUCTURE</div><h2>Modules & topics</h2></div>{canManage && <button className="button button-primary" onClick={() => openNodeForm()}><Plus size={16}/> Add node</button>}</div><div className="module-cards">{nodes.map((n,i)=><div className="module-card" key={n.id}><div className={`module-glyph glyph-${i%4}`}><Layers3 size={18}/></div><span className="node-type">{n.node_type}</span><h3>{canManage ? <button className="task-edit-link" onClick={() => openNodeForm(n)}>{n.title}</button> : n.title}</h3><p>{n.completed_tasks} of {n.task_count} tasks complete</p><div className="module-bar"><span style={{width:`${n.task_count ? n.completed_tasks/n.task_count*100 : 0}%`}}/></div></div>)}</div></section>}

          {active === 'Team' && canEditProject && <section className="panel full-panel">
            <div className="panel-heading"><h2>Project team</h2>
              {canManage && <button className="button button-primary" onClick={() => openMemberForm(null)}><UserRoundPlus size={16}/> Add member</button>}
            </div>
            <TeamHierarchy members={members} primaryManagerId={project.primary_manager_id}/>
            <div className="team-grid">{members.map((member, index) => {
              const primary = member.user_id === project.primary_manager_id;
              const editable = canManage && (isAdmin || (!primary && !isProjectManager(member)));
              return <div className="team-card" key={member.id}>
                <div className={`avatar avatar-${palette[index % palette.length]}`}>{initials(member.full_name)}</div>
                <h3>{withAccess(member.full_name, member.access_status)}</h3><p>{member.email}</p>
                <span className="role-tag">{primary ? 'Primary manager' : isProjectManager(member) ? 'Delegated manager' : member.role === 'member' ? 'Contributor' : member.role}</span>
                {editable && <div className="account-actions">
                  <button className="button button-quiet" disabled={saving} onClick={() => openMemberForm(member)}>Edit</button>
                  <button className="button button-quiet" disabled={saving} onClick={() => openMemberForm(member, true)}>Remove</button>
                </div>}
              </div>;
            })}</div>
          </section>}
          </>}

        </div>
      </main>

      {active === 'Access' && isAdmin && accountForm && <AccountDialog
        account={accountForm === 'create' ? undefined : accountForm}
        onClose={() => setAccountForm(null)} onSave={saveAccount}/>}
      {(canManageWorkspace || canEditProject) && projectForm && <div className="modal-backdrop"><div className="modal" role="dialog" aria-modal="true" aria-label={projectForm.existing ? 'Edit project' : 'Create project'}>
        <div className="modal-head"><h2>{projectForm.existing ? 'Edit project' : 'Create project'}</h2><button className="icon-button" aria-label="Close" disabled={saving} onClick={() => setProjectForm(null)}><X size={18}/></button></div>
        {error && <div className="auth-error" role="alert">{error}</div>}
        <form onSubmit={saveProject}>
          <div className="form-two">
            <Field label="Project name"><input autoFocus required name="name" maxLength={180} defaultValue={projectForm.existing?.name}/></Field>
            <Field label="Project type"><select required name="project_type" defaultValue={projectForm.existing?.project_type ?? ''}>
              <option value="" disabled>Select a type</option>
              {Object.entries(projectTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></Field>
          </div>
          <Field label="Description"><textarea name="description" defaultValue={projectForm.existing?.description || ''}/></Field>
          <Field label="Status"><select name="status" defaultValue={projectForm.existing?.status || 'planning'}>
            {Object.entries(projectStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></Field>
          <div className="form-two">
            <Field label="Start date"><input type="date" name="start_date" defaultValue={dateOnly(projectForm.existing?.start_date)}/></Field>
            <Field label="Target date"><input type="date" name="target_date" defaultValue={dateOnly(projectForm.existing?.target_date)}/></Field>
          </div>
          {isAdmin && <Field label="Primary manager"><select name="primary_manager_id" required defaultValue={projectForm.existing?.primary_manager_id || ''}>
            <option value="">Select a manager</option>
            {accounts.filter(account => (!unavailableAccounts.has(account.id) && account.workspace_roles.includes('project_manager')) || account.id === projectForm.existing?.primary_manager_id).map(account =>
              <option value={account.id} key={account.id}>{withAccess(account.full_name, account.disabled ? 'disabled' : !account.access_granted ? 'revoked' : 'active')}</option>)}
          </select></Field>}
          <ModalActions onCancel={() => setProjectForm(null)} saving={saving} label="Save project"/>
        </form>
      </div></div>}
      {workflow && <TaskWorkflow workRevision={workRevision} key={workflow.id} task={workflow} userId={authUser.id} admin={!!isAdmin}
        onEdit={canManage && workflow.project_id === projectId ? () => {
          const latest = tasks.find(t => t.id === workflow.id);
          if (latest) { setWorkflow(null);openTaskForm(latest); }
        } : undefined}
        request={api} otherTasks={workspaceTasks.filter(task => task.project_id === workflow.project_id)} onClose={() => setWorkflow(null)} onChange={() => { announceAccessChange(); void load(); }}/>}
      {canManage && modal && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !saving) setModal(null); }}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="task-modal-title">
        <div className="modal-head"><div><div className="section-kicker">HUMORA WORKSPACE</div><h2 id="task-modal-title">{modal === 'task' ? (editingTask ? 'Edit task' : 'Create a task') : modal === 'module' ? (editingNode ? 'Edit hierarchy node' : 'Add a hierarchy node') : removingMember ? 'Remove team member' : editingMember ? 'Edit team member' : 'Add a teammate'}</h2></div>{canManage && <button className="icon-button" aria-label="Close" disabled={saving} onClick={() => setModal(null)}><X size={18}/></button>}</div>
        {error && <div className="auth-error" role="alert">{error}</div>}
        {modal === 'task' && <form onSubmit={saveTask}><Field label="Task title"><input autoFocus required maxLength={220} value={taskTitle} onChange={e=>setTaskTitle(e.target.value)} placeholder="e.g. Design employee directory"/></Field><Field label="Description"><textarea value={taskDescription} onChange={e=>setTaskDescription(e.target.value)} placeholder="What needs to be done?"/></Field><div className="form-two"><Field label="Priority"><select value={taskPriority} onChange={e=>setTaskPriority(e.target.value)}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="urgent">Urgent</option></select></Field><Field label="Assign to"><select required={!editingTask || !!editingTask.assignee_id} value={taskAssignee} onChange={e=>setTaskAssignee(e.target.value)}><option value="">Select an assignee</option>{members.filter(member => member.role !== 'viewer' &&
          (!accessLabel(member.access_status) || member.user_id === editingTask?.assignee_id)).map(member =>
          <option key={member.user_id} value={member.user_id} disabled={!!accessLabel(member.access_status) && taskAssignee !== member.user_id}>{withAccess(member.full_name, member.access_status)}</option>)}</select></Field></div><Field label="Module / topic"><select value={taskNode} onChange={e=>setTaskNode(e.target.value)}><option value="">Not linked</option>{nodes.map(n=><option key={n.id} value={n.id}>{n.title} · {n.node_type}</option>)}</select></Field><Field label="Responsible manager"><select value={taskManager} onChange={event => setTaskManager(event.target.value)}>
          <option value="">{editingTask ? 'Keep current manager' : 'Use reporting manager'}</option>{members.filter(member => isProjectManager(member) &&
            (!accessLabel(member.access_status) || member.user_id === editingTask?.manager_id)).map(member =>
            <option key={member.user_id} value={member.user_id} disabled={!!accessLabel(member.access_status) && taskManager !== member.user_id}>{withAccess(member.full_name, member.access_status)}</option>)}
        </select></Field><Field label="Due date"><input required={!editingTask || !!editingTask.due_date} type="date" value={taskDue} onChange={e => setTaskDue(e.target.value)}/></Field>
        {editingTask && taskDue !== dateOnly(editingTask.due_date) && <Field label="Deadline change reason"><textarea required maxLength={2000} value={deadlineReason} onChange={event => setDeadlineReason(event.target.value)}/></Field>}<ModalActions onCancel={()=>setModal(null)} saving={saving} label={editingTask ? 'Save task' : 'Create task'}/></form>}
        {modal === 'module' && <form onSubmit={saveNode}>
          <Field label="Name"><input name="title" autoFocus required maxLength={180} defaultValue={editingNode?.title}/></Field>
          <Field label="Description"><textarea name="description" defaultValue={editingNode?.description}/></Field>
          {!editingNode && <Field label="Node type"><select value={nodeType} onChange={event => setNodeType(event.target.value)}>
            <option value="module">Module</option><option value="submodule">Submodule</option><option value="topic">Topic</option>
          </select></Field>}
          {!editingNode && nodeType !== 'module' && <Field label="Parent"><select name="parent_id" required key={nodeType} defaultValue="">
            <option value="">Select a parent</option>{nodes.filter(node => node.node_type === (nodeType === 'submodule' ? 'module' : 'submodule'))
              .map(node => <option value={node.id} key={node.id}>{node.title}</option>)}
          </select></Field>}
          <ModalActions onCancel={() => setModal(null)} saving={saving} label="Save node"/>
        </form>}
        {(modal === 'member' || removingMember) && <form onSubmit={saveMember}>
          {editingMember ? <p>{editingMember.full_name} · {editingMember.email}</p> :
            <Field label="Registered email address"><input required type="email" value={memberEmail} onChange={event => setMemberEmail(event.target.value)} placeholder="priya@company.com"/></Field>}
          {!removingMember && <>
            <Field label="Project role"><select value={memberRole} onChange={event => setMemberRole(event.target.value)}>
              <option value="member">Contributor</option><option value="viewer">Viewer</option>
              {['developer', 'designer', 'qa', 'analyst'].includes(memberRole) && <option value={memberRole}>{memberRole}</option>}
              {isAdmin && <option value="project_manager">Project manager</option>}
            </select></Field>
            <label><input type="checkbox" name="project_visibility" defaultChecked={editingMember?.project_visibility}/> Can view other tasks in this project</label>
            {memberRole !== 'viewer' && memberRole !== 'project_manager' && <Field label="Reporting manager">
              <select name="reporting_manager_id" defaultValue={editingMember?.reporting_manager_id || ''}>
                <option value="">Use project primary manager</option>
                {members.filter(member => member.user_id !== targetMember?.user_id && isProjectManager(member) &&
                  (!accessLabel(member.access_status) || member.user_id === targetMember?.reporting_manager_id)).map(member =>
                  <option key={member.user_id} value={member.user_id} disabled={!!accessLabel(member.access_status) && member.user_id !== editingMember?.reporting_manager_id}>{withAccess(member.full_name, member.access_status)}</option>)}
              </select>
            </Field>}
          </>}
          {(needsManagerTransfer || needsAssigneeTransfer) && <>
            <Field label={needsManagerTransfer ? 'Replacement manager' : 'Replacement assignee'}>
              <select required name="replacement_user_id" defaultValue="">
                <option value="">Select a replacement</option>
                {replacementMembers.map(member => <option key={member.user_id} value={member.user_id}>{member.full_name}</option>)}
                {managerCandidates.map(account => <option key={account.id} value={account.id}>{account.full_name} · Make project manager</option>)}
              </select>
            </Field>
            {needsManagerTransfer && <p>Transfers manager responsibilities, including primary ownership and reporting lines where applicable.{needsAssigneeTransfer && ' Assigned tasks also transfer.'}</p>}
            {!replacementMembers.length && !managerCandidates.length && <p>{needsManagerTransfer ?
              'Give another active account the Project Manager workspace role or enable an existing project manager first.' :
              'Add another working teammate before transferring tasks.'}</p>}
          </>}
          <ModalActions onCancel={() => setModal(null)} saving={saving} label={removingMember ? 'Remove member' : editingMember ? 'Save member' : 'Add teammate'}/>
        </form>}
      </div></div>}
    </div>
  );
}

function TeamHierarchy({ members, primaryManagerId }: { members: Member[]; primaryManagerId?: string }) {
  const primary = members.find(member => member.user_id === primaryManagerId);
  const managers = members.filter(member => member !== primary && isProjectManager(member));
  const contributors = members.filter(member => member !== primary && !isProjectManager(member) && member.role !== 'viewer');
  const viewers = members.filter(member => member !== primary && member.role === 'viewer');
  const managerIds = new Set(managers.map(member => member.user_id));
  const directReports = contributors.filter(member => !member.reporting_manager_id || !managerIds.has(member.reporting_manager_id));

  const person = (member: Member, role: string) => <div className="hierarchy-person">
    <span className="avatar avatar-mint mini-avatar" aria-hidden="true">{initials(member.full_name)}</span>
    <div><strong>{member.full_name}</strong><small>{withAccess(role, member.access_status)}</small></div>
  </div>;

  return <section className="team-hierarchy" aria-label="Team hierarchy">
    <h3>Team hierarchy</h3>
    {primary ? person(primary, 'Primary manager') : <p>No primary manager assigned</p>}
    {(directReports.length > 0 || managers.length > 0) && <ul className="hierarchy-branches">
      {directReports.map(member => <li key={member.id}>{person(member, 'Contributor')}</li>)}
      {managers.map(manager => {
        const reports = contributors.filter(member => member.reporting_manager_id === manager.user_id);
        return <li key={manager.id}>
          {person(manager, 'Delegated manager')}
          {reports.length > 0 && <ul className="hierarchy-branches">
            {reports.map(report => <li key={report.id}>{person(report, 'Contributor')}</li>)}
          </ul>}
        </li>;
      })}
    </ul>}
    {viewers.length > 0 && <ul className="hierarchy-viewers" aria-label="Project viewers">
      {viewers.map(member => <li key={member.id}>{person(member, 'Viewer')}</li>)}
    </ul>}
  </section>;
}

function StatCard({title,value,note,icon,tone,trend}:{title:string;value:string;note:string;icon:React.ReactNode;tone:string;trend:string}) {
  return <div className="stat-card"><div className="stat-top"><span>{title}</span><div className={`stat-icon ${tone}`}>{icon}</div></div><div className="stat-value">{value}</div><div className="stat-bottom"><span>{note}</span><em className={tone}>{trend}</em></div></div>;
}
function TaskRow({task,members,onStatus}:{task:Task;members:Member[];onStatus?:()=>void}) {
  const name = task.assignee_name || members.find(m=>m.user_id===task.assignee_id)?.full_name;
  return <div className="task-row"><div className="task-title-cell"><span aria-hidden="true" className={`task-check ${task.status==='done'?'checked':''}`}>{task.status==='done'?<Check size={12}/>:null}</span><div><button className="task-edit-link" onClick={onStatus}>{task.title}</button><small>{[task.topic_title || task.project_name, task.due_date && "Due " + dateOnly(task.due_date), task.progress + "%"].filter(Boolean).join(" · ")}</small></div></div><div className="assignee-cell">{name?<><span className="avatar avatar-mint mini-avatar">{initials(name)}</span><span>{withAccess(name.split(' ')[0], task.assignee_access)}</span></>:<span className="unassigned">Unassigned</span>}</div><div><span className={`priority priority-${task.priority}`}>{task.priority}</span></div><div><button className={`status status-${task.status}`} onClick={onStatus} disabled={!onStatus}><span/>{taskStatuses[task.status as keyof typeof taskStatuses]}</button></div></div>;
}
function Field({label,children}:{label:string;children:React.ReactNode}) { return <label className="field"><span>{label}</span>{children}</label>; }
function AccountDialog({ account, onClose, onSave }: {
  account?: ManagedAccount; onClose: () => void; onSave: (account: ManagedAccount) => void;
}) {
  const [password, setPassword] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = account ? 'Manage password' : 'Create user';

  async function reveal() {
    if (!account) return;
    setBusy(true);
    setError('');
    try {
      const result = await api(`/users/${account.id}/password/reveal`, { method: 'POST' });
      setPassword(result.password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not view password');
    } finally { setBusy(false); }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    setPassword(undefined);
    try {
      const updated = await api(account ? `/users/${account.id}` : '/users', {
        method: account ? 'PATCH' : 'POST', body: JSON.stringify(data)
      });
      onSave(updated);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save account');
    } finally { setBusy(false); }
  }

  return <div className="modal-backdrop"><div className="modal" role="dialog" aria-modal="true" aria-label={title}>
    <div className="modal-head"><h2>{title}</h2><button className="icon-button" disabled={busy} aria-label="Close" onClick={onClose}><X size={18}/></button></div>
    {error && <div className="auth-error" role="alert">{error}</div>}
    {account && <>
      <p>{account.full_name} · {account.email}</p>
      {account.password_viewable ? <div className="account-actions">
        <button className="button button-outline" disabled={busy} onClick={() => password === undefined ? void reveal() : setPassword(undefined)}>{password === undefined ? 'View password' : 'Hide password'}</button>
        {password !== undefined && <Field label="Current password"><input value={password} readOnly autoComplete="off"/></Field>}
      </div> : <p>Set a new password to make it viewable here.</p>}
    </>}
    <form onSubmit={submit}>
      {!account && <>
        <Field label="Full name"><input name="full_name" autoFocus required maxLength={160}/></Field>
        <Field label="Email address"><input name="email" type="email" required maxLength={255}/></Field>
      </>}
      <Field label={account ? 'New password' : 'Password'}><input name="password" type="password" autoComplete="new-password" required minLength={8} maxLength={1024}/></Field>
      <ModalActions onCancel={onClose} saving={busy} label={account ? 'Change password' : 'Create user'}/>
    </form>
  </div></div>;
}

function ModalActions({onCancel,saving,label}:{onCancel:()=>void;saving:boolean;label:string}) { return <div className="modal-actions"><button type="button" className="button button-quiet" disabled={saving} onClick={onCancel}>Cancel</button><button type="submit" className="button button-primary" disabled={saving}>{saving?'Saving…':label}</button></div>; }
function EmptyState({text}:{text:string}) { return <div className="empty-state"><CircleDot size={20}/><span>{text}</span></div>; }

export default App;
