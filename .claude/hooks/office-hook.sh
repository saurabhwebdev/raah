#!/usr/bin/env bash
# Sends Claude Code hook events to the Raah Agent Office (apps/office).
# It must never block or fail an agent: short timeouts, output discarded, always exit 0.
# Settings come from env (OFFICE_URL, OFFICE_TOKEN, RAAH_AGENT_ROLE) or the git-ignored .claude/office.env.
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -z "${OFFICE_TOKEN:-}" ] && [ -f "$DIR/../office.env" ]; then
  # shellcheck disable=SC1091
  . "$DIR/../office.env" 2>/dev/null
fi
payload="$(cat 2>/dev/null)"
if [ -z "${OFFICE_TOKEN:-}" ] || [ -z "$payload" ]; then exit 0; fi
branch="$(git -C "${CLAUDE_PROJECT_DIR:-.}" rev-parse --abbrev-ref HEAD 2>/dev/null)"
printf '%s' "$payload" | curl -s -o /dev/null --connect-timeout 0.5 -m 1 -X POST \
  "${OFFICE_URL:-http://127.0.0.1:4300}/ingest" \
  -H 'content-type: application/json' \
  -H "x-office-token: ${OFFICE_TOKEN}" \
  -H "x-raah-role: ${RAAH_AGENT_ROLE:-}" \
  -H "x-raah-branch: ${branch}" \
  --data-binary @- >/dev/null 2>&1
exit 0
