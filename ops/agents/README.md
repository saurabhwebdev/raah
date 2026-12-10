# Agent runner

Runs the Raah agent team 24/7 with headless Claude Code (`claude -p`), using the Claude login already on this
server. It works the GitHub ticket issues (`week-1`, then `week-2`) in dependency order, up to 3 at a time:

1. git worktree + branch `feat/<ticket>-<slug>` from `main` (in `../raah-worktrees/<ticket>`)
2. **test-engineer** writes the failing tests first
3. the owning dev agent (from the issue's `agent:*` label) implements until they pass
4. the runner pushes and opens the PR (`Closes #<issue>`)
5. **reviewer-a** and **reviewer-b** review independently and post PR comments; up to 2 fix rounds
6. waits for the required CI checks; up to 2 CI-fix rounds
7. squash-merges, closes the issue, removes the worktree, picks the next ticket

Agents run with `--permission-mode auto` and the project's `.claude/settings.json` deny list. No
permission-bypass flags are used.

## Commands

```bash
make agents-start     # start (tmux session "raah-agents"); also clears STOP
make agents-stop      # pause cleanly after the current step (creates ops/agents/STOP)
make agents-resume    # remove STOP
make agents-status    # running?, paused?, per-ticket status, last log lines
make agents-logs      # follow the runner log
make agents-kill      # hard stop: kills the tmux session (in-flight agent runs are cut off)
tmux attach -t raah-agents   # watch live; detach with Ctrl-b d
```

## Files (git-ignored)

| Path | What |
|---|---|
| `ops/agents/agents.env` | Test database login for agents (limited `raah_agents` role, not the main DB owner) |
| `ops/agents/logs/runner.log` | Runner log; `logs/<ticket>.log` per ticket; `logs/<ticket>.<phase>.<role>.json` raw agent output |
| `ops/agents/state.json` | Ticket status (`in_progress`, `merged`, `blocked`, `failed`) |
| `ops/agents/STOP` | Kill switch: present = paused |

To retry a `failed` or `blocked` ticket: fix the cause, remove the `blocked` label on the issue, and delete its
entry from `state.json`.

## Behaviour

- **Escalations:** an agent that hits an item in `docs/agents/ESCALATION.md` opens a `decision-needed` issue and
  stops; the runner labels the ticket `blocked` and moves on.
- **Usage limits:** when Claude reports a usage/rate limit the runner sleeps (10 min, doubling to 60 min) and
  retries the same step.
- **Crashes:** `run-loop.sh` restarts the runner after 30 s and refreshes the runner's own checkout
  (`../raah-worktrees/_runner`) to the latest `main` first.
- **Restarts mid-ticket:** an `in_progress` ticket is resumed from its existing worktree/branch.
- **Agent Office:** phase events are sent to the office (`.claude/office.env`) and agents' hook events flow in
  through `.claude/hooks/office-hook.sh`; both fail silently if the office is down.
- **Server reboot:** tmux does not survive a reboot. Run `make agents-start` after a reboot (or add a user
  crontab `@reboot` entry; not done automatically).
