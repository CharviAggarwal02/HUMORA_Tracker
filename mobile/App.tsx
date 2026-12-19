import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Modal, SafeAreaView, ScrollView,
  StatusBar, StyleSheet, Text, TextInput, TouchableOpacity, View
} from 'react-native';

const API = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:4000/api';
const PROJECT_ID = '20000000-0000-4000-8000-000000000001';

type Task = {
  id: string; title: string; description?: string; status: string; priority: string;
  version: number; progress: number; assignee_id?: string; assignee_name?: string; topic_title?: string; due_date?: string;
};
type Project = {
  id: string; name: string; project_key: string; description?: string; status: string;
  start_date?: string; target_date?: string; total_tasks: number; completed_tasks: number;
  blocked_tasks: number; overdue_tasks: number; can_manage: boolean;
};
type Member = { id: string; user_id: string; full_name: string; email: string; role: string };
type Node = { id: string; parent_id?: string; node_type: string; title: string; task_count: number; completed_tasks: number };

const colors = { navy: '#14213D', blue: '#3157D5', bg: '#F4F6FA', muted: '#758096', green: '#16845B', border: '#E5E9F1', white: '#FFFFFF' };

type Session = {
  token: string;
  user: { id: string; full_name: string; workspace_roles: string[] };
};

async function apiRequest(path: string, options: RequestInit = {}, token?: string, onExpired?: () => void) {
  const response = await fetch(`${API}${path}`, {
    ...options, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) }
  });
  if (response.status === 401) onExpired?.();
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function Pill({ label, color = colors.blue }: { label: string; color?: string }) {
  return <View style={[styles.pill, { backgroundColor: `${color}16` }]}><Text style={[styles.pillText, { color }]}>{label.replace('_',' ').toUpperCase()}</Text></View>;
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const signIn = async () => {
    setSigningIn(true);
    try {
      const result: Session = await apiRequest('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
      setSession(result);
      setPassword('');
    } catch (e) {
      Alert.alert('Sign-in failed', e instanceof Error ? e.message : 'Unable to sign in');
    } finally { setSigningIn(false); }
  };

  if (session) return <Tracker session={session} onSignOut={() => setSession(null)}/>;

  return <SafeAreaView style={styles.safe}>
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Section title="Sign in to HUMORA">
        <Text style={styles.fieldLabel}>EMAIL</Text>
        <TextInput style={styles.input} value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" autoComplete="email"/>
        <Text style={styles.fieldLabel}>PASSWORD</Text>
        <TextInput style={styles.input} value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password"/>
        <TouchableOpacity style={styles.primaryButton} onPress={signIn} disabled={signingIn || !email.trim() || !password}>
          <Text style={styles.primaryButtonText}>{signingIn ? 'Signing in…' : 'Sign in'}</Text>
        </TouchableOpacity>
      </Section>
    </ScrollView>
  </SafeAreaView>;
}

function Tracker({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  const request = (path: string, options?: RequestInit) => apiRequest(path, options, session.token, onSignOut);
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState<Project | null>(null);
  const canManage = !!project?.can_manage && project.status !== 'archived';

  const signOut = async () => {
    try {
      await request('/auth/logout', { method: 'POST' });
      onSignOut();
    } catch (e) {
      Alert.alert('Sign-out failed', e instanceof Error ? e.message : 'Unable to sign out');
    }
  };

  const [tasks, setTasks] = useState<Task[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [nodes, setNodes] = useState<Node[]>([]);
  const [tab, setTab] = useState<'overview'|'tasks'|'modules'|'team'>('overview');
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState<'task'|'member'|'module'|null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignee, setAssignee] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState('medium');
  const [selectedNode, setSelectedNode] = useState('');

  const load = async (selected = project?.id || PROJECT_ID) => {
    setLoading(true);
    try {
      const list: Project[] = await request('/projects');
      const found = list.find(x => x.id === selected) || list[0];
      const [t, m, n] = found ? await Promise.all([
        request(`/tasks?projectId=${found.id}`),
        request(`/projects/${found.id}/members`),
        request(`/projects/${found.id}/tree`)
      ]) : [[], [], []];
      setProjects(list); setProject(found || null); setTasks(t); setMembers(m); setNodes(n);
    } catch (e: any) {
      Alert.alert('Could not load projects', e.message);
    } finally { setLoading(false); }
  };

  useEffect(() => { load(); }, []);
  const done = tasks.filter(t => t.status === 'done').length;
  const total = tasks.filter(task => task.status !== 'cancelled').length;
  const progress = total ? Math.round(done / total * 100) : 0;
  const openTasks = total - done;

  const createTask = async () => {
    if (!title.trim() || !assignee || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      return Alert.alert('Required', 'Enter a title, assignee and due date (YYYY-MM-DD).');
    }
    try {
      await request('/tasks', { method: 'POST', body: JSON.stringify({
        project_id: project?.id, node_id: selectedNode || null, title, description,
        priority, assignee_id: assignee, due_date: dueDate
      })});
      setModal(null); setTitle(''); setDescription(''); setAssignee(''); setDueDate(''); setSelectedNode('');
      await load();
    } catch (e: any) { Alert.alert('Could not create task', e.message); }
  };

  const createMember = async () => {
    if (!description.trim()) return Alert.alert('Required', 'Enter the email of an existing account.');
    try {
      await request(`/projects/${project?.id}/members`, { method: 'POST', body: JSON.stringify({ email: description.trim() }) });
      setModal(null); setTitle(''); setDescription(''); await load();
    } catch (e: any) { Alert.alert('Could not add member', e.message); }
  };

  const createModule = async () => {
    if (!title.trim()) return Alert.alert('Required', 'Enter a module name.');
    try {
      await request('/nodes', { method: 'POST', body: JSON.stringify({
        project_id: project?.id, node_type: 'module', title, description
      })});
      setModal(null); setTitle(''); setDescription(''); await load();
    } catch (e: any) { Alert.alert('Could not create module', e.message); }
  };

  const taskAction = (task: Task) => {
    if (project?.status === 'archived') return undefined;
    const own = task.assignee_id === session.user.id;
    if ((own || canManage) && ['todo','changes_required'].includes(task.status)) return { action: 'start', label: 'Start work' };
    if (own && task.status === 'in_progress') return { action: 'submit', label: 'Submit for review' };
    if (canManage && !own && task.status === 'in_review') return { action: 'approve', label: 'Approve task' };
    return undefined;
  };

  const updateTask = (task: Task) => {
    const transition = taskAction(task);
    if (!transition) return;
    Alert.alert(transition.label, task.title, [
      { text: 'Cancel', style: 'cancel' },
      { text: transition.label, onPress: async () => {
        try {
          await request(`/tasks/${task.id}/transitions`, { method: 'POST',
            body: JSON.stringify({ action: transition.action, version: task.version }) });
          await load();
        } catch (e: any) { Alert.alert('Update failed', e.message); }
      } }
    ]);
  };

  if (loading) return <SafeAreaView style={styles.center}><ActivityIndicator size="large" color={colors.blue}/><Text style={styles.muted}>Loading HUMORA Tracker…</Text></SafeAreaView>;

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="dark-content" backgroundColor={colors.bg}/>
      <View style={styles.header}>
        <View><Text style={styles.brand}>HUMORA <Text style={{color:colors.blue}}>TRACKER</Text></Text><Text style={styles.muted}>{session.user.full_name}</Text></View>
        <Action label="Sign out" onPress={signOut}/>
      </View>
      <ScrollView contentContainerStyle={styles.content}>
        {projects.length > 1 && <Section title="Projects">
          {projects.map(item => <Action key={item.id} label={item.name} onPress={() => { setModal(null); setSelectedNode(''); setAssignee(''); load(item.id); }}/>)}
        </Section>}
        {!project && <Section title="Projects" action="Refresh" onAction={() => load()}>
          <Empty text="No projects are available to your account."/>
        </Section>}
        {project && <>
        <View style={styles.projectCard}>
          <View style={styles.rowBetween}><Pill label={project.status} color={colors.green}/><Text style={styles.projectKey}>{project.project_key}</Text></View>
          <Text style={styles.projectTitle}>{project.name}</Text>
          {project.description && <Text style={styles.projectDesc}>{project.description}</Text>}
          {!!(project.start_date || project.target_date) && <Text style={styles.projectDesc}>
            {project.start_date ? `Start ${project.start_date}` : ''}{project.start_date && project.target_date ? ' · ' : ''}{project.target_date ? `Target ${project.target_date}` : ''}
          </Text>}
          <Text style={styles.projectDesc}>{project.blocked_tasks} blocked · {project.overdue_tasks} overdue</Text>
          <View style={styles.progressMeta}><Text style={styles.whiteSmall}>Overall completion</Text><Text style={styles.whiteSmall}>{progress}%</Text></View>
          <View style={styles.progressTrack}><View style={[styles.progressFill,{width:`${progress}%`}]} /></View>
        </View>

        <View style={styles.stats}>
          <Stat label="TOTAL TASKS" value={String(tasks.length)} />
          <Stat label="OPEN" value={String(openTasks)} />
          <Stat label="COMPLETED" value={String(done)} />
        </View>

        <View style={styles.tabs}>
          {(['overview','tasks','modules','team'] as const).map(t => <TouchableOpacity key={t} onPress={()=>setTab(t)} style={[styles.tab,tab===t&&styles.activeTab]}><Text style={[styles.tabText,tab===t&&styles.activeTabText]}>{t.toUpperCase()}</Text></TouchableOpacity>)}
        </View>

        {tab === 'overview' && <>
          {canManage && <Section title="Quick actions">
            <View style={styles.actionRow}>
              <Action label="+ Task" onPress={()=>{setModal('task');setTitle('');setDescription('');}}/>
              <Action label="+ Module" onPress={()=>{setModal('module');setTitle('');setDescription('');}}/>
              <Action label="+ Member" onPress={()=>{setModal('member');setTitle('');setDescription('');}}/>
            </View>
          </Section>}
          <Section title="Recent tasks" action="View all" onAction={()=>setTab('tasks')}>
            {tasks.slice(0,4).map(t=><TaskCard key={t.id} task={t} onPress={taskAction(t) ? () => updateTask(t) : undefined}/>)}
          </Section>
          <Section title="Module progress" action="View all" onAction={()=>setTab('modules')}>
            {nodes.filter(n=>n.node_type==='module').map(n=><View key={n.id} style={styles.moduleRow}><View style={styles.moduleIcon}><Text>▦</Text></View><View style={{flex:1}}><Text style={styles.itemTitle}>{n.title}</Text><Text style={styles.muted}>{n.completed_tasks}/{n.task_count} tasks complete</Text></View><Text style={styles.percent}>{n.task_count ? Math.round(n.completed_tasks/n.task_count*100):0}%</Text></View>)}
          </Section>
        </>}

        {tab === 'tasks' && <Section title="All tasks" action={canManage ? "+ Add" : undefined} onAction={()=>{setModal('task');setTitle('');setDescription('');}}>
          {tasks.map(t=><TaskCard key={t.id} task={t} onPress={taskAction(t) ? () => updateTask(t) : undefined}/>)}
          {!tasks.length && <Empty text="No tasks yet."/>}
        </Section>}

        {tab === 'modules' && <Section title="Project structure" action={canManage ? "+ Module" : undefined} onAction={()=>{setModal('module');setTitle('');setDescription('');}}>
          {nodes.map(n=><View key={n.id} style={[styles.moduleRow,{paddingLeft:n.node_type==='module'?0:n.node_type==='submodule'?18:34}]}><View style={styles.moduleIcon}><Text>{n.node_type==='module'?'▦':n.node_type==='submodule'?'▤':'•'}</Text></View><View style={{flex:1}}><Text style={styles.itemTitle}>{n.title}</Text><Text style={styles.muted}>{n.node_type} · {n.completed_tasks}/{n.task_count} tasks done</Text></View></View>)}
          {!nodes.length && <Empty text="No modules added yet."/>}
        </Section>}

        {tab === 'team' && <Section title="Project members" action={canManage ? "+ Add member" : undefined} onAction={()=>{setModal('member');setTitle('');setDescription('');}}>
          {members.map(m=><View key={m.id} style={styles.memberRow}><View style={styles.memberAvatar}><Text style={styles.memberAvatarText}>{m.full_name.split(' ').map(x=>x[0]).slice(0,2).join('')}</Text></View><View style={{flex:1}}><Text style={styles.itemTitle}>{m.full_name}</Text><Text style={styles.muted}>{m.email}</Text></View><Pill label={m.role}/></View>)}
          {!members.length && <Empty text="No team members yet."/>}
        </Section>}
        </>}
        <Text style={styles.footer}>HUMORA TRACKER · BUILD 0.1</Text>
      </ScrollView>

      <View style={styles.bottomNav}>{(['overview','tasks','modules','team'] as const).map(t=><TouchableOpacity key={t} onPress={()=>setTab(t)} style={styles.navItem}><Text style={[styles.navIcon,tab===t&&{color:colors.blue}]}>{({overview:'⌂',tasks:'✓',modules:'▦',team:'♙'} as any)[t]}</Text><Text style={[styles.navText,tab===t&&{color:colors.blue}]}>{t}</Text></TouchableOpacity>)}</View>

      <Modal visible={canManage && !!modal} transparent animationType="slide" onRequestClose={()=>setModal(null)}>
        <View style={styles.modalBackdrop}><View style={styles.modalCard}>
          <View style={styles.rowBetween}><Text style={styles.modalTitle}>{modal==='task'?'Create task':modal==='member'?'Add project member':'Add module'}</Text><TouchableOpacity onPress={()=>setModal(null)}><Text style={styles.close}>✕</Text></TouchableOpacity></View>
          {modal !== 'member' && <>
          <Text style={styles.fieldLabel}>{modal==='module'?'MODULE NAME':'TASK TITLE'}</Text>
          <TextInput value={title} onChangeText={setTitle} placeholder={modal==='module'?'e.g. Payroll Management':'e.g. Build employee directory'} style={styles.input}/>
          </>}
          <Text style={styles.fieldLabel}>{modal==='member'?'EMAIL': 'DESCRIPTION'}</Text>
          <TextInput value={description} onChangeText={setDescription} placeholder={modal==='member'?'name@company.com':'Add details…'} style={[styles.input,{height:78}]} multiline/>
          {modal==='task' && <>
            <Text style={styles.fieldLabel}>PRIORITY</Text>
            <View style={styles.actionRow}>{['low','medium','high','urgent'].map(p=><TouchableOpacity key={p} onPress={()=>setPriority(p)} style={[styles.choice,priority===p&&styles.choiceActive]}><Text style={[styles.choiceText,priority===p&&{color:colors.blue}]}>{p}</Text></TouchableOpacity>)}</View>
            <Text style={styles.fieldLabel}>DUE DATE</Text>
            <TextInput value={dueDate} onChangeText={setDueDate} placeholder="YYYY-MM-DD" style={styles.input}/>
            <Text style={styles.fieldLabel}>ASSIGN TO</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>{members.filter(member => member.role !== 'viewer').map(m=><TouchableOpacity key={m.user_id} onPress={()=>setAssignee(assignee===m.user_id?'':m.user_id)} style={[styles.choice,assignee===m.user_id&&styles.choiceActive]}><Text style={styles.choiceText}>{m.full_name}</Text></TouchableOpacity>)}</ScrollView>
            <Text style={styles.fieldLabel}>TOPIC / MODULE</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>{nodes.map(n=><TouchableOpacity key={n.id} onPress={()=>setSelectedNode(n.id)} style={[styles.choice,selectedNode===n.id&&styles.choiceActive]}><Text style={styles.choiceText}>{n.title}</Text></TouchableOpacity>)}</ScrollView>
          </>}
          <TouchableOpacity style={styles.primaryButton} onPress={modal==='task'?createTask:modal==='member'?createMember:createModule}><Text style={styles.primaryButtonText}>{modal==='task'?'Create task':modal==='member'?'Add member':'Create module'}</Text></TouchableOpacity>
        </View></View>
      </Modal>
    </SafeAreaView>
  );
}

function Stat({label,value}:{label:string;value:string}) { return <View style={styles.stat}><Text style={styles.statValue}>{value}</Text><Text style={styles.statLabel}>{label}</Text></View>; }
function Section({title,action,onAction,children}:{title:string;action?:string;onAction?:()=>void;children:any}) { return <View style={styles.section}><View style={styles.rowBetween}><Text style={styles.sectionTitle}>{title}</Text>{action&&<TouchableOpacity onPress={onAction}><Text style={styles.actionText}>{action}</Text></TouchableOpacity>}</View>{children}</View>; }
function Action({label,onPress}:{label:string;onPress:()=>void}) { return <TouchableOpacity onPress={onPress} style={styles.actionButton}><Text style={styles.actionButtonText}>{label}</Text></TouchableOpacity>; }
function TaskCard({task,onPress}:{task:Task;onPress?:()=>void}) { return <TouchableOpacity style={styles.taskCard} onPress={onPress} disabled={!onPress}><View style={{flex:1}}><Text style={styles.itemTitle}>{task.title}</Text><Text style={styles.muted}>{task.topic_title || 'Unlinked task'} · {task.assignee_name || 'Unassigned'}</Text><View style={styles.taskMeta}><Pill label={task.status} color={task.status==='done'?colors.green:colors.blue}/><Pill label={task.priority} color={task.priority==='urgent'?'#C23B48':'#8A6500'}/></View></View>{onPress && <Text style={styles.chevron}>›</Text>}</TouchableOpacity>; }
function Empty({text}:{text:string}) { return <Text style={styles.empty}>{text}</Text>; }

const styles = StyleSheet.create({
  safe:{flex:1,backgroundColor:colors.bg}, center:{flex:1,alignItems:'center',justifyContent:'center',gap:12,backgroundColor:colors.bg},
  header:{paddingHorizontal:20,paddingVertical:14,flexDirection:'row',justifyContent:'space-between',alignItems:'center'},
  brand:{fontSize:19,fontWeight:'900',letterSpacing:1.2,color:colors.navy}, muted:{fontSize:12,color:colors.muted,marginTop:3},
  avatar:{width:38,height:38,borderRadius:19,backgroundColor:'#DCE5FF',alignItems:'center',justifyContent:'center'},avatarText:{fontWeight:'800',color:colors.blue},
  content:{padding:16,paddingBottom:24}, projectCard:{backgroundColor:colors.navy,borderRadius:20,padding:19,marginBottom:14},
  rowBetween:{flexDirection:'row',alignItems:'center',justifyContent:'space-between'},pill:{alignSelf:'flex-start',paddingHorizontal:9,paddingVertical:5,borderRadius:20},pillText:{fontSize:9,fontWeight:'800',letterSpacing:.4},
  projectKey:{color:'#AEB9D1',fontSize:10,fontWeight:'700'},projectTitle:{fontSize:23,fontWeight:'800',color:'white',marginTop:17},projectDesc:{fontSize:12,color:'#C0C9DB',marginTop:5},
  progressMeta:{flexDirection:'row',justifyContent:'space-between',marginTop:22},whiteSmall:{color:'#DCE4F4',fontSize:11},progressTrack:{height:7,backgroundColor:'#344361',borderRadius:10,marginTop:8,overflow:'hidden'},progressFill:{height:7,backgroundColor:'#7EA0FF',borderRadius:10},
  stats:{flexDirection:'row',gap:9,marginBottom:16},stat:{flex:1,backgroundColor:colors.white,borderRadius:14,padding:13,borderWidth:1,borderColor:colors.border},statValue:{fontSize:22,fontWeight:'800',color:colors.navy},statLabel:{fontSize:9,fontWeight:'700',color:colors.muted,marginTop:4},
  tabs:{flexDirection:'row',backgroundColor:'#E9EDF5',padding:4,borderRadius:12,marginBottom:18},tab:{flex:1,paddingVertical:9,alignItems:'center',borderRadius:9},activeTab:{backgroundColor:colors.white},tabText:{fontSize:9,fontWeight:'800',color:colors.muted},activeTabText:{color:colors.blue},
  section:{marginBottom:22},sectionTitle:{fontSize:16,fontWeight:'800',color:colors.navy,marginBottom:12},actionText:{fontSize:12,color:colors.blue,fontWeight:'700'},
  actionRow:{flexDirection:'row',gap:8,flexWrap:'wrap'},actionButton:{backgroundColor:colors.white,borderWidth:1,borderColor:colors.border,borderRadius:12,paddingVertical:12,paddingHorizontal:15},actionButtonText:{color:colors.blue,fontWeight:'800',fontSize:12},
  taskCard:{backgroundColor:colors.white,borderRadius:13,padding:13,marginBottom:9,borderWidth:1,borderColor:colors.border,flexDirection:'row',alignItems:'center'},itemTitle:{fontSize:13,fontWeight:'700',color:colors.navy},taskMeta:{flexDirection:'row',gap:6,marginTop:9},chevron:{fontSize:24,color:colors.muted,marginLeft:8},
  moduleRow:{flexDirection:'row',alignItems:'center',paddingVertical:12,borderBottomWidth:1,borderBottomColor:colors.border,gap:11},moduleIcon:{width:34,height:34,borderRadius:10,backgroundColor:'#EAF0FF',alignItems:'center',justifyContent:'center'},percent:{fontSize:13,fontWeight:'800',color:colors.blue},
  memberRow:{flexDirection:'row',alignItems:'center',gap:10,paddingVertical:12,borderBottomWidth:1,borderBottomColor:colors.border},memberAvatar:{width:38,height:38,borderRadius:19,backgroundColor:'#E9EDF5',alignItems:'center',justifyContent:'center'},memberAvatarText:{fontWeight:'800',color:colors.navy,fontSize:12},
  empty:{color:colors.muted,fontSize:12,paddingVertical:18,textAlign:'center'},footer:{textAlign:'center',color:'#A4ADBC',fontSize:9,letterSpacing:1,marginVertical:12},
  bottomNav:{flexDirection:'row',backgroundColor:colors.white,borderTopWidth:1,borderColor:colors.border,paddingVertical:9,paddingBottom:12},navItem:{flex:1,alignItems:'center',gap:3},navIcon:{fontSize:19,color:colors.muted},navText:{fontSize:9,color:colors.muted,textTransform:'capitalize'},
  modalBackdrop:{flex:1,backgroundColor:'#10182888',justifyContent:'flex-end'},modalCard:{backgroundColor:colors.white,borderTopLeftRadius:22,borderTopRightRadius:22,padding:20,paddingBottom:32},modalTitle:{fontSize:18,fontWeight:'800',color:colors.navy},close:{fontSize:20,color:colors.muted},fieldLabel:{fontSize:10,fontWeight:'800',color:colors.muted,marginTop:17,marginBottom:7,letterSpacing:.6},input:{borderWidth:1,borderColor:colors.border,borderRadius:11,padding:12,fontSize:13,color:colors.navy},choice:{paddingHorizontal:11,paddingVertical:9,borderWidth:1,borderColor:colors.border,borderRadius:10,marginRight:7,marginBottom:4},choiceActive:{borderColor:colors.blue,backgroundColor:'#EEF2FF'},choiceText:{fontSize:11,color:colors.navy},primaryButton:{backgroundColor:colors.blue,borderRadius:12,padding:15,alignItems:'center',marginTop:22},primaryButtonText:{color:'white',fontWeight:'800',fontSize:13}
});
