# Agent Office: Raah HQ command centre

One screen that answers, in five seconds: **does anything need me, is the build healthy, how far along are
we, and what is each agent doing right now.**

![Command centre, demo mode, 1920x1080](screenshot-demo-1920.png)

## What you see

- **Top:** Raah HQ, live indicator, Demo switch, clock (IST).
- **Four KPI tiles:** **Needs you** (open `decision-needed` issues; red when above 0), **Build health** (CI on
  `main`, with the time of the last run), **Progress** (week 1-2 tickets merged out of the plan, with a bar),
  **Today** (tickets merged, test runs, agent runs, list-price usage).
- **Flow board (main area):** ticket cards moving left to right through *Up next, Writing tests, Building,
  In review, Checks, Merged today*. Each card: ticket id and title, the agents on it, time in the stage and a
  short status ("Reviewer B asked for changes"). Cards animate between stages (off with reduced motion).
- **The team (right):** 21 agents grouped by department (Product, Build, Quality, Release). Each has an
  initials avatar, a status pill (Working, Testing, Reviewing, Waiting on you, Idle) and one plain-English
  line ("Writing tests for F-03 Migrations"). Active agents come first; idle ones collapse into "+N idle".
- **Needs your decision:** when a `decision-needed` issue is open, its question, options and recommendation
  sit at the top of the team column with a button to answer it on GitHub.
- **Activity:** the latest events as sentences ("Reviewer A approved PR #37 · F-02 Dev environment").
- **Click** a card, an agent or the Needs-you tile for details: recent actions, files changed, test
  results, links to the issue and PR.
- **Demo mode** replays a scripted day, clearly labelled "Demo data"; demo events are never stored.

One status colour set is used everywhere: blue working, violet testing, amber reviewing, red needs you,
grey idle, green done. Pills always carry text, so nothing depends on colour alone.

More screenshots: `screenshot-live-1440.png`, `screenshot-demo-1366.png`.

## How it works

| Part | Where |
|---|---|
| Event server (Fastify, WebSocket, static UI) | `src/server.ts`; plain-English translation and stage mapping in `src/humanize.ts`, run as the `office` service in `docker-compose.yml` (127.0.0.1:4300) |
| Hook events from Claude Code agents | `.claude/hooks/office-hook.sh`, wired in `.claude/settings.json` (SessionStart, UserPromptSubmit, Pre/PostToolUse, PostToolUseFailure, SubagentStart/Stop, Stop, Notification, SessionEnd). 1 s timeout, always exits 0. |
| Phase events from the agent runner | `ops/agents/runner.py` posts to `/ingest` |
| GitHub data | polled every 45 s with the server's `gh` login (hosts.yml mounted read-only; the token is not in the repo or image) |
| Storage | `office` schema in the raah Postgres (`migrations/`), events kept 30 days. Hook events store tool, file path and command only, never file contents. |
| UI | `public/` (plain HTML/CSS/JS, no build step; Inter variable font self-hosted in `public/fonts`, SIL OFL) |

## Open it

The page needs the access token `OFFICE_TOKEN` from `.env` (git-ignored, on the server). From a laptop:

```bash
ssh -L 4300:127.0.0.1:4300 <user>@<server>
# then open http://localhost:4300/?token=<OFFICE_TOKEN>   (sets a cookie for 30 days)
```

## Web access (through the server's Caddy)

`https://raah-office.103-67-236-35.sslip.io` (sslip.io resolves to this server; Caddy gets the HTTPS certificate).
Two locks: Caddy basic auth (user `saurabh`, password `OFFICE_BASIC_AUTH_PASSWORD` in the git-ignored `.env`) and the
office token (`/?token=<OFFICE_TOKEN>` once; a cookie remembers it for 30 days). The office itself stays bound to
127.0.0.1:4300; Caddy proxies to it, adds noindex and security headers, and passes WebSockets through.

The Caddy site block lives in `ops/caddy/raah-office.caddy` (git-ignored because it contains the password hash).
`/etc/caddy/Caddyfile` is root-owned, so adding it needs sudo:

```bash
sudo cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak.$(date +%s)
sudo tee -a /etc/caddy/Caddyfile < ops/caddy/raah-office.caddy > /dev/null
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy          # graceful reload, other sites keep running
ops/caddy/check-sites.sh             # compares every other site's status with the saved baseline
```

## Run / develop

```bash
docker compose -p raah up -d --build office     # build + run (needs OFFICE_TOKEN and GH_HOSTS_FILE in .env)
docker compose -p raah logs -f office
pnpm --filter @raah/office test                 # unit + server + hook-script tests
```

Hooks read `OFFICE_URL` / `OFFICE_TOKEN` from the environment or from the git-ignored `.claude/office.env`.
