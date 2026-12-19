const assert = require('node:assert/strict');
const test = require('node:test');
const { navigation } = require('../src/navigation.ts');
for(const [role,admin,manages] of [['Admin',true,true],['Manager',false,true],['Contributor',false,false]]) {
  test(role+' destinations',()=>{
    const items=navigation(admin,manages);
    const pages=items.flatMap(i=>i.pages);
    assert.equal(items.length,manages?6:5);
    for (const name of ['Projects','Tasks','Board','Modules','Daily work','Notification settings']) assert.ok(pages.includes(name));
    for (const name of ['EOD summaries','Activity','Team']) assert.equal(pages.includes(name),manages);
    assert.equal(pages.includes('Access'),admin);
    assert.equal(pages.includes('Notifications'),false);
  });
}
