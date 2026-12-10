export type Dept = 'product' | 'build' | 'quality' | 'release';

export interface DeptDef {
  id: Dept;
  name: string;
}
export const DEPTS: DeptDef[] = [
  { id: 'product', name: 'Product' },
  { id: 'build', name: 'Build' },
  { id: 'quality', name: 'Quality' },
  { id: 'release', name: 'Release' },
];

export interface AgentDef {
  role: string;
  label: string;
  dept: Dept;
  initials: string;
}
export const AGENTS: AgentDef[] = [
  { role: 'orchestrator', label: 'Orchestrator', dept: 'product', initials: 'OR' },
  { role: 'product-manager', label: 'Product manager', dept: 'product', initials: 'PM' },
  { role: 'india-distribution-expert', label: 'Distribution expert', dept: 'product', initials: 'DE' },
  { role: 'ux-designer', label: 'UX designer', dept: 'product', initials: 'UX' },
  { role: 'docs-writer', label: 'Docs writer', dept: 'product', initials: 'DW' },
  { role: 'support', label: 'Support', dept: 'product', initials: 'SU' },
  { role: 'architect', label: 'Architect', dept: 'build', initials: 'AR' },
  { role: 'backend-dev', label: 'Backend developer', dept: 'build', initials: 'BE' },
  { role: 'web-dev', label: 'Web developer', dept: 'build', initials: 'WE' },
  { role: 'mobile-dev', label: 'Mobile developer', dept: 'build', initials: 'MO' },
  { role: 'optimisation-engineer', label: 'Routing engineer', dept: 'build', initials: 'RO' },
  { role: 'integrations-dev', label: 'Integrations developer', dept: 'build', initials: 'IN' },
  { role: 'devops', label: 'DevOps', dept: 'build', initials: 'DO' },
  { role: 'qa-lead', label: 'QA lead', dept: 'quality', initials: 'QA' },
  { role: 'test-engineer', label: 'Test engineer', dept: 'quality', initials: 'TE' },
  { role: 'performance', label: 'Performance', dept: 'quality', initials: 'PF' },
  { role: 'reviewer-a', label: 'Reviewer A', dept: 'quality', initials: 'RA' },
  { role: 'reviewer-b', label: 'Reviewer B', dept: 'quality', initials: 'RB' },
  { role: 'red-team', label: 'Red team', dept: 'quality', initials: 'RT' },
  { role: 'security', label: 'Security', dept: 'quality', initials: 'SE' },
  { role: 'release-guardian', label: 'Release guardian', dept: 'release', initials: 'RG' },
];
export const ROLE_SET = new Set(AGENTS.map((a) => a.role));
export const REVIEW_ROLES = new Set(['reviewer-a', 'reviewer-b', 'red-team', 'security']);
