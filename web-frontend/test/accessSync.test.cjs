const test=require('node:test');
const assert=require('node:assert/strict');
const { workKey, accessKey,watchAccess,announceAccessChange }=require('../src/accessSync.ts');

test('role, creation permission, membership and reporting changes trigger access reloads',()=>{
  const user={id:'user',workspace_roles:['reporter']};
  const a={project_id:'a',role:'member',can_manage:false,can_view_all:false};
  const b={...a,project_id:'b'};
  const key=(change={},projects=[a,b])=>accessKey({user:{...user,...change},project_roles:projects});
  assert.equal(key(),key({},[b,a]));
  assert.notEqual(key(),key({workspace_roles:['admin']}));
  assert.notEqual(key(),key({can_create_projects:true}));
  assert.notEqual(key(),key({},[a]));
  assert.notEqual(key(),key({},[{...a,reporting_manager_id:'manager'},b]));
  assert.notEqual(key(),key({},[{...a,can_manage:true},b]));
});

test('visible sessions check on timer, focus and peer updates, then stop at logout',{timeout:3000},async()=>{
  global.document=Object.assign(new EventTarget(),{hidden:false});
  let tick,calls=0,received;
  global.window=Object.assign(new EventTarget(),{
    setInterval(fn,ms){assert.equal(ms,5000);tick=fn;return 1;},
    clearInterval(){tick=undefined;}
  });
  const signal=new Promise(resolve=>received=resolve);
  const stop=watchAccess(async()=>{if(++calls===3)received();});
  try {
    await tick();
    document.hidden=true;
    await tick();
    assert.equal(calls,1);
    document.hidden=false;
    window.dispatchEvent(new Event('focus'));
    assert.equal(calls,2);
    announceAccessChange();
    await signal;
    assert.equal(calls,3);
  } finally {
    stop();
    window.dispatchEvent(new Event('focus'));
    assert.equal(tick,undefined);
    delete global.window;
    delete global.document;
  }
  assert.equal(calls,3);
});

test('work updates trigger a data refresh independently of permissions',()=>{
  const user={id:'worker',workspace_roles:['reporter']};
  const a={project_id:'a',role:'member',can_manage:false,can_view_all:false,work_revision:'v1',workspace_day:'2026-01-01'};
  const b={...a,project_id:'b'};
  const state=(change={})=>({user,project_roles:[{...a,...change},b]});
  assert.equal(workKey(state()),workKey({user,project_roles:[b,a]}));
  assert.notEqual(workKey(state()),workKey(state({work_revision:'v2'})));
  assert.notEqual(workKey(state()),workKey(state({workspace_day:'2026-01-02'})));
  assert.equal(accessKey(state()),accessKey(state({work_revision:'v2'})));
});

test('incomplete roles and old cached keys do not break synchronization',()=>{
  const {normalizeProfile,cachedProfile}=require('../src/accessSync.ts');
  const profile={user:{id:'user'}};
  const empty={user:{id:'user',workspace_roles:[]},project_roles:[]};
  assert.deepEqual(normalizeProfile(profile),empty);
  assert.equal(accessKey(profile),accessKey(empty));
  assert.equal(workKey(profile),workKey(empty));
  assert.equal(cachedProfile(accessKey(empty)),null);
  assert.deepEqual(cachedProfile({...profile,project_roles:null}),empty);
  assert.throws(()=>normalizeProfile({}),/Unable to load your account/);
});
