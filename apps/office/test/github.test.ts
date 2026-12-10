import { describe, expect, it } from 'vitest';
import { fetchGithub, parseDecision } from '../src/github.js';

describe('github', () => {
  it('parses a decision-needed issue body', () => {
    const d = parseDecision({
      number: 7,
      title: 'Decision needed: SMS',
      html_url: 'u',
      state: 'open',
      labels: [{ name: 'decision-needed' }],
      body: '## Question\nWhich SMS?\n\n## Context\nx\n\n## Options\n1. **MSG91**: cheap\n2. **Twilio**: global\n\n## Recommendation\nMSG91 because cheap.\n\n## Blocking\n#5',
    });
    expect(d.question).toBe('Which SMS?');
    expect(d.options).toEqual(['**MSG91**: cheap', '**Twilio**: global']);
    expect(d.recommendation).toBe('MSG91 because cheap.');
  });
  it('reports a missing token instead of throwing', async () => {
    const s = await fetchGithub('o/r', undefined);
    expect(s.ok).toBe(false);
    expect(s.error).toMatch(/token/);
  });
  it('builds CI, PR, issue and decision state from the API', async () => {
    const routes: Record<string, unknown> = {
      '/actions/runs?branch=main&per_page=5': {
        workflow_runs: [
          { id: 1, name: 'CI', status: 'completed', conclusion: 'success', html_url: 'ci', updated_at: 't' },
        ],
      },
      '/actions/runs/1/jobs': { jobs: [{ name: 'Schema tests', conclusion: 'success' }] },
      '/pulls?state=open&per_page=30': [
        {
          number: 9,
          title: 'F-04: Tenancy',
          head: { ref: 'feat/F-04-x' },
          html_url: 'pr',
          body: 'Closes #5',
        },
      ],
      '/issues?state=open&per_page=100': [
        { number: 5, title: 'F-04: Tenancy', html_url: 'i5', labels: [{ name: 'week-1' }], state: 'open' },
        { number: 6, title: 'F-05: Auth', html_url: 'i6', labels: [{ name: 'week-1' }], state: 'open' },
        {
          number: 7,
          title: 'Decision needed: x',
          html_url: 'i7',
          labels: [{ name: 'decision-needed' }],
          state: 'open',
          body: '## Question\nq',
        },
        { number: 9, title: 'PR', html_url: 'pr', labels: [], state: 'open', pull_request: {} },
      ],
      '/issues?state=closed&per_page=10&sort=updated': [],
    };
    const fake = (async (url: string) => {
      const path = url.replace('https://api.github.com/repos/o/r', '');
      return {
        ok: path in routes,
        status: path in routes ? 200 : 404,
        json: async () => routes[path],
      } as Response;
    }) as unknown as typeof fetch;
    const s = await fetchGithub('o/r', 't', fake);
    expect(s.ok).toBe(true);
    expect(s.ci.conclusion).toBe('success');
    expect(s.ci.jobs).toHaveLength(1);
    expect(s.prs.map((p) => p.number)).toEqual([9]);
    expect(s.issues.open).toBe(3);
    expect(s.issues.inReview.map((i) => i.number)).toEqual([5]);
    expect(s.issues.backlog.map((i) => i.number)).toEqual([6]);
    expect(s.decisions.map((d) => d.number)).toEqual([7]);
  });
});
