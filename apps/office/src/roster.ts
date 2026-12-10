export type RoomId = 'product' | 'engineering' | 'qa' | 'review' | 'server' | 'desk';

export interface RoomDef {
  id: RoomId;
  name: string;
}
export const ROOMS: RoomDef[] = [
  { id: 'product', name: 'Product' },
  { id: 'engineering', name: 'Engineering' },
  { id: 'qa', name: 'QA lab' },
  { id: 'review', name: 'Review room' },
  { id: 'server', name: 'Server room' },
  { id: 'desk', name: 'Your desk' },
];

export interface AgentDef {
  role: string;
  label: string;
  room: RoomId;
  hair: string;
}
// Hair colours make each sprite recognisable; shirts follow the room colour (drawn on the client).
export const AGENTS: AgentDef[] = [
  { role: 'orchestrator', label: 'Orchestrator', room: 'product', hair: '#2d1b0e' },
  { role: 'product-manager', label: 'Product manager', room: 'product', hair: '#6b3e1f' },
  { role: 'india-distribution-expert', label: 'India distribution expert', room: 'product', hair: '#111111' },
  { role: 'ux-designer', label: 'UX designer', room: 'product', hair: '#b0336a' },
  { role: 'docs-writer', label: 'Docs writer', room: 'product', hair: '#c9a23f' },
  { role: 'support', label: 'Support', room: 'product', hair: '#4a2a5c' },
  { role: 'architect', label: 'Architect', room: 'engineering', hair: '#9a9a9a' },
  { role: 'backend-dev', label: 'Backend dev', room: 'engineering', hair: '#1f1f3a' },
  { role: 'web-dev', label: 'Web dev', room: 'engineering', hair: '#d0622b' },
  { role: 'mobile-dev', label: 'Mobile dev', room: 'engineering', hair: '#3b2416' },
  { role: 'optimisation-engineer', label: 'Optimisation engineer', room: 'engineering', hair: '#2f5d3a' },
  { role: 'integrations-dev', label: 'Integrations dev', room: 'engineering', hair: '#5a3a1a' },
  { role: 'devops', label: 'DevOps', room: 'engineering', hair: '#222a44' },
  { role: 'qa-lead', label: 'QA lead', room: 'qa', hair: '#7a2b2b' },
  { role: 'test-engineer', label: 'Test engineer', room: 'qa', hair: '#e0c070' },
  { role: 'performance', label: 'Performance', room: 'qa', hair: '#30303a' },
  { role: 'reviewer-a', label: 'Reviewer A', room: 'review', hair: '#4b2e14' },
  { role: 'reviewer-b', label: 'Reviewer B', room: 'review', hair: '#141414' },
  { role: 'red-team', label: 'Red team', room: 'review', hair: '#a01818' },
  { role: 'security', label: 'Security', room: 'review', hair: '#2a3a2a' },
  { role: 'release-guardian', label: 'Release guardian', room: 'server', hair: '#5c5c70' },
];
export const ROLE_SET = new Set(AGENTS.map((a) => a.role));
export const REVIEW_ROLES = new Set(['reviewer-a', 'reviewer-b', 'red-team', 'security']);
