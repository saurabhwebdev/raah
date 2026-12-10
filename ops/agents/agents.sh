#!/usr/bin/env bash
# Control the Raah agent runner.  Usage: ops/agents/agents.sh start|stop|resume|status|logs|kill
set -u
RAAH_HOME="${RAAH_HOME:-/home/admin1/webtools/raah}"
OPS="$RAAH_HOME/ops/agents"
SESSION=raah-agents
LOOP="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/run-loop.sh"
case "${1:-status}" in
  start)
    rm -f "$OPS/STOP"
    if tmux has-session -t "$SESSION" 2>/dev/null; then echo "already running (tmux session $SESSION)"; exit 0; fi
    tmux new-session -d -s "$SESSION" "RAAH_HOME=$RAAH_HOME bash $LOOP"
    echo "started in tmux session $SESSION (attach: tmux attach -t $SESSION, detach: Ctrl-b d)";;
  stop)   touch "$OPS/STOP"; echo "STOP set: agents pause after their current step (resume: $0 resume)";;
  resume) rm -f "$OPS/STOP"; echo "resumed";;
  kill)   touch "$OPS/STOP"; tmux kill-session -t "$SESSION" 2>/dev/null && echo "runner process stopped (in-flight agent runs are cut off)";;
  status)
    tmux has-session -t "$SESSION" 2>/dev/null && echo "runner: running (tmux $SESSION)" || echo "runner: not running"
    [ -f "$OPS/STOP" ] && echo "STOP: set (paused)" || echo "STOP: not set"
    [ -f "$OPS/state.json" ] && python3 -c "import json;d=json.load(open('$OPS/state.json'));[print(f'  {k}: {v.get(\"status\")}') for k,v in sorted(d['tickets'].items())]"
    tail -n 5 "$OPS/logs/runner.log" 2>/dev/null;;
  logs)   tail -n 50 -f "$OPS/logs/runner.log";;
  *) echo "usage: $0 start|stop|resume|status|logs|kill"; exit 1;;
esac
