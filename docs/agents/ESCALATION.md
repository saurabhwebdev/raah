# Escalation rules

Agents decide almost everything themselves and log the decision. They **stop and ask Saurabh** only for the
items below.

## Must ask Saurabh

1. Spending money, or any new paid service, account or sign-up (cloud, APIs, SMS/WhatsApp providers, domains).
2. Real customer data, real payments, contracts, or anything a customer will see.
3. Deleting production data, or any change that cannot be undone (destructive migrations on real data,
   force-pushes to shared branches, deleting repos/branches with unmerged work).
4. Security incidents: suspected leak of secrets or customer data, breach, vulnerability being exploited.
5. Product direction changes: anything that changes v1 scope or contradicts a fixed decision in `CLAUDE.md`
   or `docs/build-pack/`.
6. Licence or repository visibility changes, or branch protection settings.
7. Anything that touches other apps, containers, ports, files or services on this server outside `raah`.

## Everything else

Decide, act, and log it in one line in the issue or PR: `Decision: <what> because <why>`.
If unsure between two reasonable options, pick the simpler, reversible one.

## How to ask

Open a GitHub issue:

- Title: `Decision needed: <short question>`
- Labels: `decision-needed`, plus the related `week-N`/`epic` and `agent:<role>` labels.
- Body (exactly these headings, so the pixel office dashboard can parse it later):

```markdown
## Question
One or two sentences.

## Context
Why this came up; links to the ticket/PR.

## Options
1. **Option A**: what it means, cost, risk.
2. **Option B**: ...

## Recommendation
Option X, because ...

## Blocking
Which tickets wait on this (e.g. #12, #15). What the team will do meanwhile.
```

Then label the blocked tickets `blocked`, link them, and carry on with other work. When Saurabh answers,
the orchestrator records the answer in the issue, closes it, removes `blocked`, and updates the build pack.

**Security incidents:** open the issue *without* sensitive details (no secrets, no customer data), title
starting `SECURITY:`, label `decision-needed`, and stop all deploys until Saurabh responds.
