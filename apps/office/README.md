# Agent Office

A live pixel-art view of the Raah agent team: who is working on what, in which room, with CI, PRs, decisions
waiting for Saurabh, and usage, all on one screen.

![Agent Office (demo mode)](screenshot.png)

## What you see

- **Top bar:** blinking LIVE light, CI status on `main`, tests/checks, open PRs and issues, today's usage
  (list-price cost of the headless Claude runs, for scale; the Max plan is not billed per token), clock,
  and the **Demo** toggle.
- **Six rooms:** Product (whiteboard with the next stories), Engineering (kanban: backlog / in review / done),
  QA lab (big CI lamp), Review room (the current PR on the table), Server room (racks), Your desk (Saurabh,
  with the **decision bell** that rings when a `decision-needed` issue is open).
- **21 agents** at their desks. Monitor colour = status: blue coding, green testing, yellow reviewing,
  pink waiting on Saurabh, grey idle. Speech bubbles show the current action. Agents walk to the review room
  when they open a PR and to the server room when merging.
- **Click an agent:** role, current ticket and branch, test results, files touched, last 20 actions.
  **Click the bell:** decisions with options and the recommendation, linked to GitHub. **Click the CI lamp:**
  jobs and open PRs.
- **Demo mode:** replays a scripted day so the office looks alive; clearly labelled DEMO; demo events are never
  stored and never mix with real activity.

## How it works

| Part | Where |
|---|---|
| Event server (Fastify, WebSocket, static UI) | `src/server.ts`, run as the `office` service in `docker-compose.yml` (127.0.0.1:4300) |
| Hook events from Claude Code agents | `.claude/hooks/office-hook.sh`, wired in `.claude/settings.json` (SessionStart, UserPromptSubmit, Pre/PostToolUse, PostToolUseFailure, SubagentStart/Stop, Stop, Notification, SessionEnd). 1 s timeout, always exits 0. |
| Phase events from the agent runner | `ops/agents/runner.py` posts to `/ingest` |
| GitHub data | polled every 45 s with the server's `gh` login (hosts.yml mounted read-only; the token is not in the repo or image) |
| Storage | `office` schema in the raah Postgres (`migrations/`), events kept 30 days. Hook events store tool, file path and command only, never file contents. |
| UI | `public/` (Canvas 2D, all pixel art drawn in code; Press Start 2P font from Google Fonts) |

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
