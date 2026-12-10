#!/usr/bin/env bash
# Keeps the runner alive: refreshes the runner's own checkout to origin/main, runs it, restarts after a crash.
RAAH_HOME="${RAAH_HOME:-/home/admin1/webtools/raah}"
RUNNER_WT="${RUNNER_WT:-$(dirname "$RAAH_HOME")/raah-worktrees/_runner}"
export RAAH_HOME
mkdir -p "$RAAH_HOME/ops/agents/logs"
while true; do
  git -C "$RAAH_HOME" fetch -q origin 2>/dev/null
  if [ ! -d "$RUNNER_WT" ]; then git -C "$RAAH_HOME" worktree add -q --detach "$RUNNER_WT" origin/main; fi
  git -C "$RUNNER_WT" checkout -q --detach origin/main 2>/dev/null
  python3 "$RUNNER_WT/ops/agents/runner.py" 2>&1 | tee -a "$RAAH_HOME/ops/agents/logs/console.log"
  echo "$(date -u +%FT%TZ) runner exited, restarting in 30 s" | tee -a "$RAAH_HOME/ops/agents/logs/runner.log"
  sleep 30
done
