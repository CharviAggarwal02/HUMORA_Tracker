const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateLeadershipBrief } = require('../dist/github-brief');
const { renderGitHubPdf, renderGitHubReport } = require('../dist/github-report');

const summary = {
  reporting_day: '2026-12-15',
  repository: 'example/tracker',
  cutoff: new Date('2026-12-15T12:45:00Z'),
  commits: [{ sha: 'abcdef123', subject: 'Resolve checkout error (#42)', author: 'developer', timestamp: '2026-12-15T12:00:00Z' }],
  pull_requests: [{ number: 42, title: 'Checkout fix', merged_at: '2026-12-15T12:00:00Z', merge_sha: 'abcdef123' }],
  status: 'generated',
  brief: { organization_head: ['Checkout fix merged.'], admin: ['Checkout fix merged in PR #42.'], follow_ups: 0 },
  attempts: 1
};

test('Groq receives grouped PR evidence and rejects an overlong organization head view', async t => {
  const keys = {
    LLM_PROVIDER: 'groq',
    LLM_API_KEY: 'mock-key',
    LLM_MODEL: 'openai/gpt-oss-120b',
    LLM_BASE_URL: 'https://api.groq.com/openai/v1'
  };
  for (const [key, value] of Object.entries(keys)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  let brief = summary.brief;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer mock-key');
    const payload = JSON.parse(options.body);
    assert.equal(payload.model, keys.LLM_MODEL);
    const evidence = JSON.parse(payload.messages[1].content);
    assert.equal(evidence.commit_groups[0].group, 'PR #42');
    assert.equal(evidence.pull_requests[0].number, 42);
    return Response.json({ choices: [{ message: { content: JSON.stringify(brief) } }] });
  });
  assert.deepEqual(await generateLeadershipBrief(summary), summary.brief);
  brief = { ...brief, organization_head: ['One', 'Two', 'Three', 'Four'] };
  await assert.rejects(generateLeadershipBrief(summary), /invalid leadership brief/);
});

test('leadership brief exports are valid document containers with PDF source links', async () => {
  const [pdf, docx] = await Promise.all([renderGitHubPdf([summary]), renderGitHubReport([summary])]);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pdf.includes(Buffer.from('https://github.com/example/tracker/pull/42')));
  assert.equal(docx.readUInt32LE(0), 0x04034b50);
});
