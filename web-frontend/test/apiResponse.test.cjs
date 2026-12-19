const {test}=require('node:test');
const assert=require('node:assert/strict');
const {requestJson}=require('../src/apiResponse.ts');

test('a transient empty proxy response recovers on the next read',async t=>{
  let calls=0;
  t.mock.method(global,'fetch',async()=>++calls===1?new Response('',{status:500}):Response.json([]));
  assert.deepEqual(await requestJson('/api/tasks',{},()=>{}),[]);
  assert.equal(calls,2);
});
test('empty authentication errors still clear the session',async t=>{
  let expired=false;
  t.mock.method(global,'fetch',async()=>new Response('',{status:401}));
  await assert.rejects(requestJson('/api/auth/me',{},()=>{expired=true}),/sign in/);
  assert.equal(expired,true);
});
test('malformed writes never retry or expose raw parsing errors',async t=>{
  const fetch=t.mock.method(global,'fetch',async()=>new Response('{"id":'));
  await assert.rejects(requestJson('/api/tasks',{method:'POST'},()=>{}),/did not confirm/);
  assert.equal(fetch.mock.callCount(),1);
});
test('no-content deletion and JSON API errors are handled separately',async t=>{
  t.mock.method(global,'fetch',async(_,options)=>options.method==='DELETE'?
    new Response(null,{status:204}):Response.json({error:'Project access denied'},{status:403}));
  assert.equal(await requestJson('/api/project',{method:'DELETE'},()=>{}),null);
  await assert.rejects(requestJson('/api/project',{},()=>{}),/Project access denied/);
});
