import { workspaceId } from './core';
import { pool } from './db';
import { generateLeadershipBrief, type LeadershipBrief } from './github-brief';

const demoRepository = 'octocat/Hello-World';

type Commit = { sha: string; author: string; timestamp: string; subject: string };
type GitHubCommit = {
  sha: string;
  author: { login: string } | null;
  commit: { author: { name: string }; committer: { date: string }; message: string };
};
type PullRequest = { number: number; title: string; merged_at: string; merge_sha: string };
type GitHubPull = {
  number: number; title: string; merged_at: string | null; updated_at: string; merge_commit_sha: string;
};
export type GitHubSummary = {
  reporting_day: string;
  repository: string;
  cutoff: Date;
  commits: Commit[];
  pull_requests: PullRequest[];
  status: 'legacy' | 'pending' | 'generated' | 'no_activity';
  brief: LeadershipBrief | null;
  attempts: number;
};

function repositoryPath(repository: string) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repository) || /\/\.{1,2}$/.test(repository)) {
    throw new Error('GITHUB_EOD_REPOSITORY must be in owner/repo format');
  }
  return repository;
}

export async function fetchGitHubCommits(repository: string, start: Date, end: Date, token?: string) {
  const url = new URL(`https://api.github.com/repos/${repositoryPath(repository)}/commits`);
  url.search = new URLSearchParams({
    since: start.toISOString(),
    until: new Date(+end + 1000).toISOString(),
    per_page: '100'
  }).toString();

  const commits = new Map<string, Commit>();
  for (let page = 1; ; page++) {
    url.searchParams.set('page', String(page));
    const response = await githubPage(url, token);
    const items = await response.json() as GitHubCommit[];
    for (const item of items) {
      const timestamp = item.commit.committer.date;
      const time = Date.parse(timestamp);
      if (time > +start && time <= +end) {
        commits.set(item.sha, {
          sha: item.sha,
          author: item.author?.login ?? item.commit.author.name,
          timestamp,
          subject: item.commit.message.split(/\r?\n/, 1)[0]
        });
      }
    }
    if (!response.headers.get('link')?.includes('rel="next"')) break;
  }
  return [...commits.values()].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

async function githubPage(url: URL, token?: string) {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) throw new Error(`GitHub request failed for ${url.pathname} (${response.status})`);
  return response;
}

async function fetchMergedPullRequests(repository: string, start: Date, end: Date, token?: string) {
  const url = new URL(`https://api.github.com/repos/${repositoryPath(repository)}/pulls`);
  url.search = 'state=closed&sort=updated&direction=desc&per_page=100';
  const pulls: PullRequest[] = [];
  for (let page = 1; ; page++) {
    url.searchParams.set('page', String(page));
    const response = await githubPage(url, token);
    const items = await response.json() as GitHubPull[];
    for (const item of items) {
      if (Date.parse(item.updated_at) <= +start) return pulls;
      if (!item.merged_at) continue;
      const merged = Date.parse(item.merged_at);
      if (merged > +start && merged <= +end) {
        pulls.push({ number: item.number, title: item.title, merged_at: item.merged_at, merge_sha: item.merge_commit_sha });
      }
    }
    if (!response.headers.get('link')?.includes('rel="next"')) return pulls;
  }
}

const retryIntervals = [5, 30, 120];
const maxAttempts = retryIntervals.length + 1;

export async function generateGitHubEod(now = new Date()) {
  if (process.env.GITHUB_EOD_ENABLED !== 'true') return;
  const db = await pool.connect();
  let locked = false;
  try {
    const { rows: [lock] } = await db.query<{ acquired: boolean }>(
      'SELECT pg_try_advisory_lock(hashtext($1)::bigint) AS acquired', [`github-eod:${workspaceId}`]);
    locked = lock.acquired;
    if (!locked) return;

    const { rows: [window] } = await db.query<{ day: string; start: Date; cutoff: Date }>(
      `WITH local_day AS (
         SELECT ($2::timestamptz AT TIME ZONE timezone)::date AS day, timezone, admin_eod
         FROM monitoring_settings WHERE workspace_id=$1
       )
       SELECT day::text, ((day - 1) + admin_eod) AT TIME ZONE timezone AS start,
         (day + admin_eod) AT TIME ZONE timezone AS cutoff
       FROM local_day
       WHERE (day + admin_eod) AT TIME ZONE timezone <= $2::timestamptz
         AND NOT EXISTS (
           SELECT 1 FROM github_eod_summaries WHERE workspace_id=$1 AND reporting_day=day
         )`, [workspaceId, now]);

    if (window) {
      const repository = process.env.GITHUB_EOD_REPOSITORY || demoRepository;
      const token = process.env.GITHUB_EOD_TOKEN;
      const [commits, pulls] = await Promise.all([
        fetchGitHubCommits(repository, window.start, window.cutoff, token),
        fetchMergedPullRequests(repository, window.start, window.cutoff, token)
      ]);
      const status = commits.length || pulls.length ? 'pending' : 'no_activity';
      await db.query(
        `INSERT INTO github_eod_summaries (workspace_id, reporting_day, repository, cutoff, commits, pull_requests, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (workspace_id, reporting_day) DO NOTHING`,
        [workspaceId, window.day, repository, window.cutoff, JSON.stringify(commits), JSON.stringify(pulls), status]);
    }

    if (!process.env.LLM_API_KEY) return;
    const { rows: [summary] } = await db.query<GitHubSummary>(
      `SELECT *, reporting_day::text FROM github_eod_summaries
       WHERE workspace_id=$1 AND status='pending' AND attempts < $2
         AND (next_attempt_at IS NULL OR next_attempt_at <= $3)
       ORDER BY reporting_day DESC LIMIT 1`, [workspaceId, maxAttempts, now]);
    if (!summary) return;

    const params = [workspaceId, summary.reporting_day];
    const delay = retryIntervals[summary.attempts] ?? null;
    await db.query(
      `UPDATE github_eod_summaries SET attempts=attempts+1, next_attempt_at=$3::timestamptz + $4::int * interval '1 minute'
       WHERE workspace_id=$1 AND reporting_day=$2`, [...params, now, delay]);
    let brief: LeadershipBrief;
    try {
      brief = await generateLeadershipBrief(summary);
    } catch (error) {
      console.error(error instanceof Error && /^Groq request failed \(\d+\)$/.test(error.message)
        ? error.message : 'Groq leadership brief generation failed');
      return;
    }
    await db.query(
      `UPDATE github_eod_summaries SET status='generated', brief=$3, next_attempt_at=NULL
       WHERE workspace_id=$1 AND reporting_day=$2`, [...params, JSON.stringify(brief)]);
  } finally {
    try {
      if (locked) await db.query('SELECT pg_advisory_unlock(hashtext($1)::bigint)', [`github-eod:${workspaceId}`]);
      db.release();
    } catch (error) {
      db.release(true);
      throw error;
    }
  }
}
