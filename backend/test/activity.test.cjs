const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../dist/db');
const { describeActivity } = require('../dist/activity');

test('activity names the assigned person and uses You only for the actor', async t => {
  const id = '10000000-0000-4000-8000-000000000001';
  t.mock.method(pool,'query',async () => ({rows:[{id,full_name:'Sam'}]}));
  const actor = {actor_id:'admin', actor_name:'Asha'};
  const rows = [
    {...actor,action:'roles_changed',entity_type:'user',entity_id:id,previous_values:{roles:[]},new_values:{roles:['project_manager']}},
    {...actor,action:'primary_manager_membership',new_values:{user_id:id}},
    {...actor,action:'task_reassigned',task_title:'Review',new_values:{assignee_id:id}}
  ];
  const results = await describeActivity(rows,'admin');
  assert.deepEqual(results.map(row => row.message),[
    'You assigned Sam as a project manager',
    'You assigned Sam as primary manager',
    'You assigned “Review” to Sam'
  ]);
  assert.ok(results.every(row => !('new_values' in row || 'previous_values' in row)));
  assert.equal((await describeActivity(rows,id))[1].message,'Asha assigned Sam as primary manager');
});
