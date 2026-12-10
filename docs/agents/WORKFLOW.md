# Agent workflow

How the Raah agent team (`.claude/agents/`) turns the build plan into merged, released code.

## Ticket lifecycle

```
backlog -> spec -> tests first -> code -> review A + review B -> CI green -> merge -> staging -> canary -> prod
```

| Stage | Who | Done when |
|---|---|---|
| Backlog | orchestrator | Issue exists (from `docs/build-pack/07-build-plan.md`), labelled `week-N` or `epic`, dependencies listed |
| Spec | product-manager (+ ux-designer for screens, architect for schema/infra, india-distribution-expert for domain) | Acceptance criteria are testable; edge cases and out-of-scope listed in the issue |
| Tests first | test-engineer | Failing tests committed on the ticket branch; they fail for the right reason |
| Code | backend-dev / web-dev / mobile-dev / optimisation-engineer / integrations-dev / devops | Tests green locally, typecheck + lint clean, docs updated, PR opened with the template |
| Review A | reviewer-a | Approve or numbered change requests (correctness, tests, build pack) |
| Review B | reviewer-b | Approve or numbered change requests (security, tenancy, integrity); written without reading review A |
| CI | GitHub Actions | All jobs green (schema, lint, typecheck, unit, integration, e2e when present, tenant-leak, secret scan, benchmark for planner changes) |
| Merge | release-guardian | Squash-merge after every gate; branch deleted |
| Staging / canary / prod | devops + release-guardian | Staging smoke test passes; canary (one depot) for a day; prod needs Saurabh's approval until decided otherwise |

Staging, canary and production environments do not exist yet (hosting is undecided). Until then the flow
ends at merge.

## How the orchestrator picks work

1. List open issues labelled `week-1`, then `week-2`, then epics (`gh issue list` or `gh api`).
2. Skip issues labelled `blocked` or with an open `decision-needed` dependency.
3. Pick the issue whose listed dependencies are all merged, preferring the critical path
   (F-01 -> F-02 -> F-03 -> F-04 -> F-05 / F-07 / F-09 -> ...).
4. Assign by label `agent:<role>`; keep at most 3 tickets in progress.
5. Epics (weeks 3-8) are broken into ticket issues by product-manager + architect at the end of week 2,
   using what was learned.

## Branches and PRs

- One ticket = one branch = one PR. Branch names: `feat/<ticket-id>-<slug>` (e.g. `feat/F-04-tenancy`),
  `fix/<issue-number>-<slug>`, `chore/<slug>`, `docs/<slug>`.
- PR title: `<ticket-id>: <title>`; body uses `.github/pull_request_template.md` and says `Closes #<issue>`.
- Keep PRs small (aim < 400 changed lines excluding generated files and fixtures).
- Squash-merge only. Never push to `main` directly; never force-push `main`.

## Reviews (two independent)

- Every PR needs two approvals: `reviewer-a` (correctness/tests) and `reviewer-b` (security/tenancy).
- A reviewer must not have written or co-written any commit in the PR. The orchestrator checks commit
  authorship (agent role in the commit trailer `Agent: <role>`).
- Reviewer B writes their review without reading review A.
- Changes requested -> the author fixes on the same branch -> both reviewers re-check what changed.
- GitHub branch protection (required reviews, required checks) is not switched on yet; it is a decision for
  Saurabh. Until then the release-guardian enforces these rules.

## Definition of done

- Acceptance criteria met and checked off in the issue.
- Tests written first; unit + integration (real PostGIS) + e2e where the ticket has UI.
- Tenant-leak suite green; no table without RLS; money in paise; events written for state changes.
- No hard-coded UI strings; no secrets; no TODOs without an issue link.
- Docs updated (`docs/build-pack/`, README, CLAUDE.md as needed).
- Two approving reviews; CI green; merged.

## Hand-offs

- Hand-offs happen in the issue, as a comment: `@role -> @role: what is done, what is next, links`.
  (Roles are written as text, not GitHub @-mentions.)
- Every agent ends its session with a comment on its issue: status, what changed, what is next, blockers.
- Decisions made by an agent are logged in one line in the issue or PR: `Decision: ... because ...`.
- Questions only Saurabh can answer follow `ESCALATION.md`.
