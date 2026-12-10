import { readFileSync } from 'node:fs';
import { emptyGithub, type DecisionInfo, type GithubState, type IssueInfo } from './state.js';

/** Token from GH_TOKEN, or read from the gh CLI's hosts.yml (mounted read-only). Never logged or stored. */
export function loadToken(env = process.env): string | undefined {
  if (env.GH_TOKEN) return env.GH_TOKEN;
  const file = env.GH_HOSTS_FILE;
  if (!file) return undefined;
  try {
    const m = readFileSync(file, 'utf8').match(/oauth_token:\s*(\S+)/);
    return m?.[1];
  } catch {
    return undefined;
  }
}

function section(body: string, heading: string): string {
  const re = new RegExp(`##\\s*${heading}\\s*\\n([\\s\\S]*?)(?=\\n##\\s|$)`, 'i');
  return (body.match(re)?.[1] ?? '').trim();
}

export function parseDecision(issue: {
  number: number;
  title: string;
  html_url: string;
  body?: string | null;
  labels: { name: string }[];
  state: string;
}): DecisionInfo {
  const body = issue.body ?? '';
  const options = section(body, 'Options')
    .split('\n')
    .map((l) => l.replace(/^\s*(\d+\.|[-*])\s*/, '').trim())
    .filter(Boolean);
  return {
    number: issue.number,
    title: issue.title,
    url: issue.html_url,
    labels: issue.labels.map((l) => l.name),
    state: issue.state,
    question: section(body, 'Question') || issue.title,
    options,
    recommendation: section(body, 'Recommendation'),
  };
}

type GhRun = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  updated_at: string;
};
type GhJob = { name: string; conclusion: string | null };
type GhPull = {
  number: number;
  title: string;
  html_url: string;
  body?: string | null;
  draft?: boolean;
  head?: { ref?: string };
};
type GhIssue = {
  number: number;
  title: string;
  html_url: string;
  body?: string | null;
  labels: { name: string }[];
  state: string;
  pull_request?: unknown;
  closed_at?: string | null;
};

export async function fetchGithub(
  repo: string,
  token: string | undefined,
  f: typeof fetch = fetch,
): Promise<GithubState> {
  const st = emptyGithub(repo);
  if (!token) {
    st.error = 'no GitHub token';
    return st;
  }
  const h = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'raah-office',
  };
  const get = async (path: string) => {
    const r = await f(`https://api.github.com/repos/${repo}${path}`, { headers: h });
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
    return r.json();
  };
  try {
    const [runs, pulls, open, closed] = await Promise.all([
      get('/actions/runs?branch=main&per_page=5'),
      get('/pulls?state=open&per_page=30'),
      get('/issues?state=open&per_page=100'),
      get('/issues?state=closed&per_page=10&sort=updated'),
    ]);
    const ciRun =
      (runs.workflow_runs as GhRun[]).find((r) => r.name === 'CI') ?? (runs.workflow_runs as GhRun[])[0];
    if (ciRun) {
      st.ci = {
        status: ciRun.status,
        conclusion: ciRun.conclusion,
        url: ciRun.html_url,
        at: ciRun.updated_at,
        jobs: [],
      };
      try {
        const jobs = await get(`/actions/runs/${ciRun.id}/jobs`);
        st.ci.jobs = (jobs.jobs as GhJob[]).map((j) => ({ name: j.name, conclusion: j.conclusion }));
      } catch {
        /* jobs are optional */
      }
    }
    st.prs = (pulls as GhPull[]).map((p) => ({
      number: p.number,
      title: p.title,
      branch: p.head?.ref ?? '',
      url: p.html_url,
      checks: '',
      draft: !!p.draft,
    }));
    const reviewing = new Set<number>();
    for (const p of pulls as GhPull[])
      for (const m of String(p.body ?? '').matchAll(/(?:closes|fixes)\s+#(\d+)/gi)) reviewing.add(+m[1]);
    const issues = (open as GhIssue[]).filter((i) => !i.pull_request);
    const info = (i: GhIssue): IssueInfo => ({
      number: i.number,
      title: i.title,
      url: i.html_url,
      labels: i.labels.map((l) => l.name),
      state: i.state,
    });
    st.issues.open = issues.length;
    st.decisions = issues
      .filter((i) => i.labels.some((l) => l.name === 'decision-needed'))
      .map(parseDecision);
    const work = issues.filter((i) => i.labels.some((l) => /^week-\d/.test(l.name)));
    st.issues.inReview = work.filter((i) => reviewing.has(i.number)).map(info);
    const byTicket = (a: IssueInfo, b: IssueInfo) => a.title.localeCompare(b.title, 'en', { numeric: true });
    st.issues.backlog = work
      .filter((i) => !reviewing.has(i.number))
      .map(info)
      .sort(byTicket);
    st.issues.closedRecent = (closed as GhIssue[]).filter((i) => !i.pull_request).map(info);
    st.ok = true;
    st.fetchedAt = new Date().toISOString();
  } catch (e) {
    st.error = (e as Error).message;
  }
  return st;
}
