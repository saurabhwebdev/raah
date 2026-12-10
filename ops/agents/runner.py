#!/usr/bin/env python3
"""Raah agent runner: works the build-plan tickets end to end with headless Claude Code agents.

For each unblocked ticket (GitHub issues labelled week-1, then week-2, in dependency order):
  worktree + branch -> test-engineer writes failing tests -> owning dev implements -> push + PR
  -> reviewer-a and reviewer-b review independently -> fix rounds -> CI green -> squash-merge -> next.

Runs up to MAX_PARALLEL tickets at once. Pauses while ops/agents/STOP exists. Backs off on Claude usage
limits. Never uses permission-bypass flags: agents run with --permission-mode auto plus .claude/settings.json.
Standard library only.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

RAAH_HOME = Path(os.environ.get("RAAH_HOME", "/home/admin1/webtools/raah"))       # main checkout (shared .git)
WORKTREES = Path(os.environ.get("RAAH_WORKTREES", str(RAAH_HOME.parent / "raah-worktrees")))
REPO = os.environ.get("RAAH_GITHUB_REPO", "saurabhwebdev/raah")
OPS = RAAH_HOME / "ops" / "agents"
LOGS = OPS / "logs"
STOP = OPS / "STOP"
STATE = OPS / "state.json"
MAX_PARALLEL = int(os.environ.get("RAAH_MAX_PARALLEL", "3"))
PHASE_TIMEOUT = int(os.environ.get("RAAH_PHASE_TIMEOUT_S", str(3 * 3600)))
REVIEW_ROUNDS = 2
MAX_FAILURES = 3
CI_FIX_ROUNDS = 2
POLL_S = 60
DEV_ROLES = ["devops", "architect", "backend-dev", "web-dev", "mobile-dev", "optimisation-engineer", "integrations-dev"]
REQUIRED_CHECKS = {"Schema tests (PostGIS 16)", "Lint Python POC", "Secret scan (gitleaks)", "Typecheck, unit + integration tests"}
LIMIT_RE = re.compile(r"usage limit|rate limit|limit reached|limit will reset|resets at|overloaded|429", re.I)
ATTRIBUTION = ('<!-- claude-projects-attribution: {"github_login":"saurabhwebdev"} -->\n'
               "_Requested by **Saurabh** · [project thread](https://claude.ai/code/project/chan_01Mf7CEvWbuJ2mxbUxmvWuBT"
               "?thread=cmsg_01Mf7CEvWbuJ2mxbUxmvWuBT2xWotyZNHbzvijxSypR6mA)_\n\n")

LOGS.mkdir(parents=True, exist_ok=True)
WORKTREES.mkdir(parents=True, exist_ok=True)
_lock = threading.Lock()


# ------------------------------------------------------------------ utilities
def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def log(msg: str, ticket: str | None = None) -> None:
    line = f"{now()} {('[' + ticket + '] ') if ticket else ''}{msg}"
    with _lock:
        print(line, flush=True)
        with open(LOGS / "runner.log", "a") as f:
            f.write(line + "\n")
        if ticket:
            with open(LOGS / f"{ticket}.log", "a") as f:
                f.write(line + "\n")


def load_env(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if path.exists():
        for line in path.read_text().splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip()
    return out


OFFICE = load_env(RAAH_HOME / ".claude" / "office.env")
CODE_ROOT = Path(__file__).resolve().parents[2]      # the runner's own checkout of main (reviewed code)
RUNNER_SETTINGS = OPS / "runner-settings.json"


def write_runner_settings() -> Path:
    """Settings passed to every agent with --settings: permissions + office hooks from main's .claude/settings.json.
    Taken from the runner's checkout of main, not from the ticket branch, so an agent cannot grant itself
    permissions by editing settings on its branch. (Project settings in un-trusted worktrees are partly ignored.)"""
    src = json.loads((CODE_ROOT / ".claude" / "settings.json").read_text())
    hook_cmd = str(CODE_ROOT / ".claude" / "hooks" / "office-hook.sh")
    hooks = src.get("hooks", {})
    for groups in hooks.values():
        for g in groups:
            for h in g.get("hooks", []):
                if "office-hook.sh" in h.get("command", ""):
                    h["command"] = hook_cmd
    RUNNER_SETTINGS.write_text(json.dumps({"permissions": src.get("permissions", {}), "hooks": hooks}, indent=2))
    return RUNNER_SETTINGS
AGENT_ENV = load_env(OPS / "agents.env")


def office_event(role: str, summary: str, ticket: str = "", branch: str = "", **data) -> None:
    """Best-effort event to the Agent Office; silent if it is down or not configured."""
    url, token = OFFICE.get("OFFICE_URL"), OFFICE.get("OFFICE_TOKEN")
    if not (url and token):
        return
    body = json.dumps({"hook_event_name": "RunnerPhase", "agent_type": role, "raah_summary": summary,
                       "session_id": f"runner-{ticket}", "raah_data": data}).encode()
    req = urllib.request.Request(f"{url}/ingest", data=body, method="POST", headers={
        "content-type": "application/json", "x-office-token": token, "x-raah-role": role, "x-raah-branch": branch})
    try:
        urllib.request.urlopen(req, timeout=1).read()
    except Exception:
        pass


def sh(cmd: list[str], cwd: Path | None = None, check: bool = True, input: str | None = None, timeout: int = 600) -> str:
    p = subprocess.run(cmd, cwd=cwd, input=input, capture_output=True, text=True, timeout=timeout)
    if check and p.returncode != 0:
        raise RuntimeError(f"{' '.join(cmd[:4])}... failed ({p.returncode}): {p.stderr.strip()[:500]}")
    return p.stdout


TRANSIENT_RE = re.compile(r"unexpected end of JSON input|HTTP 5\d\d|502|503|504|timed out|connection reset|EOF", re.I)


def gh_api(path: str, method: str = "GET", payload: dict | None = None, paginate: bool = False):
    """gh api with retries on GitHub server errors (5xx / empty replies), which do happen for minutes at a time."""
    delays = [10, 30, 60, 120, 300]
    for attempt in range(len(delays) + 1):
        try:
            if paginate:  # one JSON value per line across all pages
                out = sh(["gh", "api", "--paginate", path, "--jq", ".[]"], timeout=120)
                return [json.loads(line) for line in out.splitlines() if line.strip()]
            cmd = ["gh", "api", "-X", method, path]
            if payload is not None:
                cmd += ["--input", "-"]
            out = sh(cmd, input=json.dumps(payload) if payload is not None else None, timeout=120)
            return json.loads(out) if out.strip() else None
        except (RuntimeError, subprocess.TimeoutExpired) as e:
            if attempt == len(delays) or not TRANSIENT_RE.search(str(e)):
                raise
            log(f"GitHub API error on {method} {path} ({str(e)[:80]}); retrying in {delays[attempt]} s")
            time.sleep(delays[attempt])


def stopped() -> bool:
    return STOP.exists()


def wait_while_stopped(ticket: str | None = None) -> None:
    announced = False
    while stopped():
        if not announced:
            log("STOP file present: pausing", ticket)
            announced = True
        time.sleep(30)
    if announced:
        log("STOP removed: resuming", ticket)


def load_state() -> dict:
    try:
        return json.loads(STATE.read_text())
    except Exception:
        return {"tickets": {}}


_state_lock = threading.Lock()


def update_state(tid: str, **fields) -> dict:
    """Atomic read-modify-write of one ticket's entry (several workers share state.json)."""
    with _state_lock:
        st = load_state()
        entry = {**st["tickets"].get(tid, {}), **fields}
        st["tickets"][tid] = entry
        tmp = STATE.with_suffix(".tmp")
        tmp.write_text(json.dumps(st, indent=1))
        tmp.replace(STATE)
        return entry


def git_fetch() -> None:
    """git fetch with retries: parallel workers (or a human) fetching at once can collide on ref locks."""
    for attempt in range(5):
        try:
            sh(["git", "fetch", "-q", "origin"], cwd=RAAH_HOME, timeout=300)
            return
        except RuntimeError:
            if attempt == 4:
                raise
            time.sleep(5 + attempt * 5)


# ------------------------------------------------------------------ tickets
TICKET_RE = re.compile(r"^([A-Z]{1,3}-\d{2}[a-z]?):\s*(.+)$")
PHASE_WEEKS = tuple(w.strip() for w in os.environ.get("RAAH_PHASE_WEEKS", "week-1,week-2").split(",") if w.strip())
PHASE_NAME = os.environ.get("RAAH_PHASE_NAME", "Weeks 1-2")


def list_tickets() -> list[dict]:
    issues = gh_api(f"repos/{REPO}/issues?state=all&per_page=100", paginate=True) or []
    by_id: dict[str, dict] = {}
    for i in issues:
        if i.get("pull_request"):
            continue
        m = TICKET_RE.match(i["title"])
        if not m:
            continue
        labels = [lab["name"] for lab in i["labels"]]
        week = next((lab for lab in labels if lab in PHASE_WEEKS), None)
        if not week or "epic" in labels:   # only the current phase's tickets, never epics
            continue
        body = i.get("body") or ""
        dep_sec = re.search(r"## Dependencies\s*\n(.*?)(\n## |\Z)", body, re.S)
        deps = re.findall(r"\b([A-Z]{1,3}-\d{2}[a-z]?)\b", dep_sec.group(1)) if dep_sec else []
        roles = [lab.split(":", 1)[1] for lab in labels if lab.startswith("agent:")]
        owner = next((r for r in DEV_ROLES if r in roles), roles[0] if roles else "backend-dev")
        by_id[m.group(1)] = {"id": m.group(1), "title": m.group(2), "number": i["number"], "state": i["state"],
                             "labels": labels, "week": week, "deps": deps, "owner": owner, "body": body}
    def order(t: dict) -> tuple:
        prefix, num = t["id"].split("-", 1)
        return (t["week"], {"F": 0, "M": 1}.get(prefix, 2), int(num[:2]), num[2:])
    return sorted(by_id.values(), key=order)


def ready_tickets(tickets: list[dict], busy: set[str], st: dict) -> list[dict]:
    closed = {t["id"] for t in tickets if t["state"] == "closed"}
    out = []
    for t in tickets:
        if t["state"] != "open" or t["id"] in busy or "blocked" in t["labels"]:
            continue
        entry = st["tickets"].get(t["id"], {})
        if entry.get("status") == "blocked":
            continue
        if entry.get("status") == "failed":   # infrastructure errors: retry up to 3 times, 10 min apart
            if entry.get("failures", 0) >= MAX_FAILURES:
                continue
            ended = entry.get("ended", "")
            if ended and time.time() - datetime.strptime(ended, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp() < 600:
                continue
        if all(d in closed for d in t["deps"]):
            out.append(t)
    return out


# ------------------------------------------------------------------ claude
class Escalated(Exception):
    pass


def run_agent(role: str, prompt: str, cwd: Path, t: dict, branch: str, phase: str) -> str:
    """Run one headless Claude Code agent. Retries with backoff on usage limits. Returns the final text."""
    env = dict(os.environ)
    env.update(AGENT_ENV)
    env.update({k: v for k, v in OFFICE.items() if k in ("OFFICE_URL", "OFFICE_TOKEN")})
    db = f"raah_agents_{t['id'].lower().replace('-', '_')}"
    if "TEST_DATABASE_URL" in AGENT_ENV:
        env["TEST_DATABASE_URL"] = AGENT_ENV["TEST_DATABASE_URL"].rsplit("/", 1)[0] + "/" + db
    env["RAAH_AGENT_ROLE"] = role
    env["RAAH_TICKET"] = t["id"]
    backoff = 600
    while True:
        wait_while_stopped(t["id"])
        log(f"{phase}: {role} starting", t["id"])
        office_event(role, f"{phase} {t['id']}", t["id"], branch, phase=phase, **({"pr": t["pr"]} if t.get("pr") else {}))
        cmd = ["claude", "-p", "--agent", role, "--permission-mode", "auto", "--settings", str(RUNNER_SETTINGS),
               "--output-format", "json", prompt]
        try:
            p = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, timeout=PHASE_TIMEOUT,
                               stdin=subprocess.DEVNULL)
            raw, err = p.stdout, p.stderr
        except subprocess.TimeoutExpired:
            raise RuntimeError(f"{phase}: {role} timed out after {PHASE_TIMEOUT}s")
        with open(LOGS / f"{t['id']}.{phase}.{role}.json", "a") as f:
            f.write(raw + "\n")
        try:
            res = json.loads(raw.strip().splitlines()[-1]) if raw.strip() else {}
        except json.JSONDecodeError:
            res = {}
        text = str(res.get("result", "")) or raw[-2000:]
        cost = res.get("total_cost_usd")
        is_error = res.get("is_error") or p.returncode != 0
        if is_error and LIMIT_RE.search(text + err):
            log(f"{phase}: usage/rate limit hit, sleeping {backoff // 60} min", t["id"])
            office_event(role, f"Paused: usage limit ({backoff // 60} min)", t["id"], branch)
            time.sleep(backoff)
            backoff = min(backoff * 2, 3600)
            continue
        if is_error:
            raise RuntimeError(f"{phase}: {role} error: {text[:400]} {err[-300:]}")
        log(f"{phase}: {role} finished (turns={res.get('num_turns')}, list-cost=${cost})", t["id"])
        office_event(role, f"Finished {phase} {t['id']}", t["id"], branch, cost_usd=cost, phase=phase)
        esc = re.search(r"ESCALATE:\s*#?(\d+)", text)
        if esc:
            raise Escalated(esc.group(1))
        return text


def preamble(t: dict, role: str, branch: str, wt: Path) -> str:
    return f"""You are the {role} agent of the Raah team, working on ticket {t['id']}: {t['title']} (GitHub issue #{t['number']} in {REPO}).
You are in a git worktree at {wt} on branch {branch}, based on the latest main. Work only inside this worktree.
Read CLAUDE.md, docs/agents/WORKFLOW.md and docs/agents/ESCALATION.md first, plus the parts of docs/build-pack/ the ticket needs.
Rules: follow CLAUDE.md; commit your work on this branch with clear messages that start with "{t['id']}: " and end with the
trailer line "Agent: {role}"; do NOT push, do NOT open or merge PRs, do NOT touch main (the runner does that).
A test database you may use: env TEST_DATABASE_URL (database may not exist: create it from template raah_agents_template using
TEST_DATABASE_ADMIN_URL). Never print secrets.
If you create a follow-up issue that must be done in this phase (e.g. a split-out part of this ticket), title it
"{t['id']}b: <title>" (next free letter), give it the label "{t['week']}" plus an "agent:<role>" label, and use the ticket
issue format (Acceptance criteria / Tests to write first / Dependencies). Other follow-ups: no week label.
If you hit an escalation item from ESCALATION.md: open a decision-needed issue exactly as described there (gh issue create
--repo {REPO} --label decision-needed ...), then end your reply with the line "ESCALATE: #<issue number>" and stop.

Ticket issue body:
---
{t['body']}
---
"""


# ------------------------------------------------------------------ git / PR helpers
def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:40]


def setup_worktree(t: dict) -> tuple[Path, str]:
    branch = f"feat/{t['id']}-{slug(t['title'])}"
    wt = WORKTREES / t["id"]
    git_fetch()
    if wt.exists():
        # a previous attempt may have died half-way through a merge with main: start that step clean
        if sh(["git", "rev-parse", "-q", "--verify", "MERGE_HEAD"], cwd=wt, check=False).strip():
            sh(["git", "merge", "--abort"], cwd=wt, check=False)
        return wt, sh(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=wt).strip()
    remote = sh(["git", "ls-remote", "--heads", "origin", branch], cwd=RAAH_HOME).strip()
    if remote:
        sh(["git", "worktree", "add", "-B", branch, str(wt), f"origin/{branch}"], cwd=RAAH_HOME)
    else:
        sh(["git", "worktree", "add", "-B", branch, str(wt), "origin/main"], cwd=RAAH_HOME)
    return wt, branch


def has_new_commits(wt: Path) -> bool:
    return bool(sh(["git", "log", "--oneline", "origin/main..HEAD"], cwd=wt).strip())


def push(wt: Path, branch: str) -> None:
    sh(["git", "push", "-q", "-u", "origin", branch], cwd=wt, timeout=300)


def sync_with_main(t: dict, wt: Path, branch: str) -> None:
    """Bring the ticket branch up to date by merging origin/main into it (no history rewrite, no force-push).
    On conflicts the owning dev agent resolves them."""
    git_fetch()
    behind = sh(["git", "rev-list", "--count", "HEAD..origin/main"], cwd=wt).strip()
    if behind == "0":
        return
    log(f"branch is {behind} commit(s) behind main: merging origin/main", t["id"])
    env = {**os.environ, "GIT_EDITOR": "true"}
    p = subprocess.run(["git", "merge", "--no-edit", "origin/main"], cwd=wt, capture_output=True, text=True, env=env)
    if p.returncode == 0:
        return
    log("merge conflicts: handing to the dev agent", t["id"])
    run_agent(t["owner"], preamble(t, t["owner"], branch, wt) + """
Your job now: a merge of origin/main into this branch is in progress and has conflicts (see `git status`).
Resolve every conflict keeping the intent of BOTH sides (main has other merged tickets and tools; do not drop them).
Run the relevant checks (pnpm install, typecheck, lint, format:check, tests). Then `git add` the resolved files and finish
the merge with `git -c core.editor=true commit --no-edit`. Do not rebase, do not push. End with "RESULT: done".""",
              wt, t, branch, "merge-main")
    if (wt / ".git").exists() and sh(["git", "rev-parse", "-q", "--verify", "MERGE_HEAD"], cwd=wt, check=False).strip():
        raise RuntimeError("merge with main still in progress after the dev agent's attempt")
    if sh(["git", "diff", "--name-only", "--diff-filter=U"], cwd=wt, check=False).strip():
        raise RuntimeError("unresolved merge conflicts remain")


def find_pr(branch: str) -> dict | None:
    owner = REPO.split("/")[0]
    prs = gh_api(f"repos/{REPO}/pulls?state=open&head={owner}:{branch}") or []
    return prs[0] if prs else None


def open_pr(t: dict, branch: str) -> dict:
    pr = find_pr(branch)
    if pr:
        return pr
    body = (ATTRIBUTION + f"## Ticket\n\nCloses #{t['number']}  ·  Ticket id: {t['id']}  ·  Author agent: {t['owner']}\n\n"
            "## What changed\n\nSee commits (tests by test-engineer first, then implementation).\n\n"
            "## Reviews\n\nreviewer-a and reviewer-b post their reviews as comments.\n\n"
            "🤖 Generated with [Claude Code](https://claude.com/claude-code)\n")
    pr = gh_api(f"repos/{REPO}/pulls", "POST", {"title": f"{t['id']}: {t['title']}", "head": branch, "base": "main", "body": body})
    try:
        gh_api(f"repos/{REPO}/issues/{pr['number']}/assignees", "POST", {"assignees": ["saurabhwebdev"]})
    except Exception:
        pass
    return pr


def wait_ci(pr_number: int, t: dict) -> tuple[bool, str]:
    """Wait for the required checks on the PR head. Returns (green, summary of failures)."""
    deadline = time.time() + 3 * 3600
    while time.time() < deadline:
        wait_while_stopped(t["id"])
        pr = gh_api(f"repos/{REPO}/pulls/{pr_number}")
        runs = gh_api(f"repos/{REPO}/commits/{pr['head']['sha']}/check-runs?per_page=100") or {}
        checks = {c["name"]: c for c in runs.get("check_runs", [])}
        if REQUIRED_CHECKS.issubset(checks) and all(checks[n]["status"] == "completed" for n in REQUIRED_CHECKS):
            bad = [n for n in REQUIRED_CHECKS if checks[n]["conclusion"] not in ("success", "skipped", "neutral")]
            if not bad:
                return True, ""
            details = []
            for n in bad:
                details.append(f"- {n}: {checks[n]['conclusion']} ({checks[n].get('html_url')})")
                try:
                    logtxt = sh(["gh", "api", f"repos/{REPO}/actions/jobs/{checks[n]['id']}/logs"], check=False, timeout=120)
                    details.append("```\n" + "\n".join(logtxt.splitlines()[-60:]) + "\n```")
                except Exception:
                    pass
            return False, "\n".join(details)
        time.sleep(POLL_S)
    return False, "CI did not finish within 3 hours"


def review_comments(pr_number: int, since_ts: str) -> list[str]:
    cs = gh_api(f"repos/{REPO}/issues/{pr_number}/comments?per_page=100&since={since_ts}") or []
    return [c["body"] for c in cs if re.match(r"\*\*reviewer-[ab]\*\*", c["body"] or "")]


def block(t: dict, reason: str) -> None:
    log(f"BLOCKED: {reason}", t["id"])
    office_event(t["owner"], reason, t["id"], stage="blocked", waiting=True)
    try:
        gh_api(f"repos/{REPO}/issues/{t['number']}/labels", "POST", {"labels": ["blocked"]})
        gh_api(f"repos/{REPO}/issues/{t['number']}/comments", "POST", {"body": f"Agent runner: blocked. {reason}"})
    except Exception as e:
        log(f"could not label blocked: {e}", t["id"])


# ------------------------------------------------------------------ the ticket flow
def work_ticket(t: dict) -> str:
    update_state(t["id"], status="in_progress", started=now())
    wt, branch = setup_worktree(t)
    log(f"worktree {wt} branch {branch} owner {t['owner']}", t["id"])
    try:
        # 1. tests first
        if not has_new_commits(wt):
            run_agent("test-engineer", preamble(t, "test-engineer", branch, wt) + """
Your job now: write the tests for this ticket's acceptance criteria BEFORE any implementation exists, using the tests listed
under "Tests to write first". If the ticket itself creates the test tooling (e.g. the repo scaffold), set up only the minimal
test harness needed to express those tests. The tests should fail now for the right reason (feature missing). Commit them.
End with "RESULT: done" and a one-paragraph summary.""", wt, t, branch, "tests")
        # 2. implement
        run_agent(t["owner"], preamble(t, t["owner"], branch, wt) + """
Your job now: implement the ticket so that all acceptance criteria are met and the tests written by test-engineer (in the
commits on this branch) pass. Do not weaken or delete those tests; if one is wrong, fix it and explain why in the commit.
Run the relevant checks locally (pnpm install / typecheck / tests, schema tests if the schema is touched, ruff for Python).
Update docs/build-pack if behaviour changed. Commit. End with "RESULT: done" and a short summary of what you built.""",
                  wt, t, branch, "implement")
        if not has_new_commits(wt):
            block(t, "no commits were produced")
            return "blocked"
        push(wt, branch)
        pr = open_pr(t, branch)
        log(f"PR #{pr['number']} {pr['html_url']}", t["id"])
        t["pr"] = pr["number"]
        office_event(t["owner"], f"Opened PR #{pr['number']}", t["id"], branch, pr=pr["number"], stage="review")

        # 3. two independent reviews (+ fix rounds)
        for rnd in range(1, REVIEW_ROUNDS + 2):
            since = now()
            verdicts = {}
            for reviewer in ("reviewer-a", "reviewer-b"):
                other = "reviewer-b" if reviewer == "reviewer-a" else "reviewer-a"
                text = run_agent(reviewer, preamble(t, reviewer, branch, wt) + f"""
Your job now: review PR #{pr['number']} independently (you did not write it). Do NOT read comments by {other}.
Use `gh pr diff {pr['number']} --repo {REPO}` and read the code in this worktree; run the tests and checks.
Do NOT edit files, commit or push. Post your review as one PR comment:
  gh pr comment {pr['number']} --repo {REPO} --body-file -   (body starts with "**{reviewer}**: APPROVE" or
  "**{reviewer}**: CHANGES REQUESTED", followed by numbered, concrete points)
Request changes only for real problems (correctness, missing tests, security/tenancy, build-pack violations), not style taste.
End your reply with exactly one line: "VERDICT: APPROVE" or "VERDICT: CHANGES".""", wt, t, branch, f"review{rnd}")
                verdicts[reviewer] = "APPROVE" if re.search(r"VERDICT:\s*APPROVE", text) else "CHANGES"
                office_event(reviewer, "Reviewer verdict", t["id"], branch, pr=pr["number"], stage="review",
                             verdict="approve" if verdicts[reviewer] == "APPROVE" else "changes")
            log(f"review round {rnd}: {verdicts}", t["id"])
            if all(v == "APPROVE" for v in verdicts.values()):
                break
            if rnd > REVIEW_ROUNDS:
                block(t, f"reviews still request changes after {REVIEW_ROUNDS} fix rounds (PR #{pr['number']})")
                return "blocked"
            comments = "\n\n".join(review_comments(pr["number"], since)) or "(see PR comments)"
            run_agent(t["owner"], preamble(t, t["owner"], branch, wt) + f"""
Your job now: address the review comments on PR #{pr['number']} below. Fix real problems; if you disagree with a point,
explain why in a PR comment (gh pr comment). Re-run the checks. Commit.
Review comments:
{comments}
End with "RESULT: done".""", wt, t, branch, f"fix-review{rnd}")
            push(wt, branch)

        # 4. up to date with main + CI green + merge (retry if main moved meanwhile)
        ci_fixes = 0
        for _ in range(5):
            sync_with_main(t, wt, branch)
            push(wt, branch)
            office_event(t["owner"], "Waiting for checks", t["id"], branch, pr=pr["number"], stage="checks")
            green, failures = wait_ci(pr["number"], t)
            if not green:
                if ci_fixes >= CI_FIX_ROUNDS:
                    block(t, f"CI still failing after {CI_FIX_ROUNDS} fix attempts (PR #{pr['number']})")
                    return "blocked"
                ci_fixes += 1
                log(f"CI failed, fix attempt {ci_fixes}", t["id"])
                run_agent(t["owner"], preamble(t, t["owner"], branch, wt) + f"""
Your job now: CI failed on PR #{pr['number']}. Make it green without weakening tests or checks. Failures:
{failures}
Commit. End with "RESULT: done".""", wt, t, branch, f"fix-ci{ci_fixes}")
                continue
            # 5. merge
            wait_while_stopped(t["id"])
            office_event("release-guardian", f"Merging PR #{pr['number']}", t["id"], branch, pr=pr["number"])
            try:
                gh_api(f"repos/{REPO}/pulls/{pr['number']}/merge", "PUT",
                       {"merge_method": "squash", "commit_title": f"{t['id']}: {t['title']} (#{pr['number']})"})
                break
            except RuntimeError as e:
                log(f"merge refused ({str(e)[:160]}); syncing with main and retrying", t["id"])
                time.sleep(10)
        else:
            block(t, f"could not merge PR #{pr['number']} after several attempts")
            return "blocked"
        try:
            gh_api(f"repos/{REPO}/issues/{t['number']}", "PATCH", {"state": "closed"})
        except Exception:
            pass
        log(f"MERGED PR #{pr['number']}", t["id"])
        office_event("release-guardian", f"Merged PR #{pr['number']}", t["id"], branch, pr=pr["number"], stage="merged")
        cleanup(wt, branch)
        return "merged"
    except Escalated as e:
        block(t, f"waiting on decision-needed issue #{e}")
        return "blocked"


def cleanup(wt: Path, branch: str) -> None:
    try:
        sh(["git", "worktree", "remove", "--force", str(wt)], cwd=RAAH_HOME)
        sh(["git", "branch", "-D", branch], cwd=RAAH_HOME, check=False)
        sh(["git", "push", "-q", "origin", "--delete", branch], cwd=RAAH_HOME, check=False)
    except Exception as e:
        log(f"cleanup: {e}")
    shutil.rmtree(wt, ignore_errors=True)


def worker(t: dict) -> None:
    try:
        result = work_ticket(t)
    except Exception as e:
        result = "failed"
        log(f"FAILED: {e}", t["id"])
        office_event(t["owner"], f"Runner error on {t['id']}", t["id"])
    entry = load_state()["tickets"].get(t["id"], {})
    failures = entry.get("failures", 0) + (1 if result == "failed" else 0)
    update_state(t["id"], status=result, ended=now(), failures=failures)


def phase_summary(tickets: list[dict], blocked: list[dict]) -> str:
    """Body of the end-of-phase issue: merged tickets with PRs, blocked ones, follow-ups, decisions, usage."""
    prs = gh_api(f"repos/{REPO}/pulls?state=closed&per_page=100", paginate=True) or []
    pr_for: dict[str, dict] = {}
    for pr in prs:
        m = TICKET_RE.match(pr.get("title", ""))
        if m and pr.get("merged_at"):
            pr_for.setdefault(m.group(1), pr)
    lines = [f"The agent runner finished **{PHASE_NAME}** and has paused itself (`ops/agents/STOP`).", ""]
    merged = [t for t in tickets if t["state"] == "closed"]
    lines += [f"## Merged ({len(merged)}/{len(tickets)})", ""]
    for t in merged:
        pr = pr_for.get(t["id"])
        lines.append(f"- {t['id']} {t['title']} (#{t['number']})" + (f" · PR #{pr['number']}" if pr else ""))
    if blocked:
        lines += ["", f"## Blocked ({len(blocked)}): need attention before the next phase", ""]
        for t in blocked:
            lines.append(f"- {t['id']} {t['title']} (#{t['number']}): see the last runner comment on the issue")
    open_all = gh_api(f"repos/{REPO}/issues?state=open&per_page=100", paginate=True) or []
    decisions = [i for i in open_all if not i.get("pull_request") and any(lab["name"] == "decision-needed" for lab in i["labels"])]
    followups = [i for i in open_all if not i.get("pull_request") and not any(
        lab["name"] in PHASE_WEEKS or lab["name"] in ("epic", "decision-needed") for lab in i["labels"])]
    lines += ["", "## Open decisions", ""] + ([f"- #{i['number']} {i['title']}" for i in decisions] or ["- none"])
    lines += ["", "## Follow-ups outside this phase", ""] + ([f"- #{i['number']} {i['title']}" for i in followups] or ["- none"])
    try:
        cost = sum(float(m) for m in re.findall(r"list-cost=\$([0-9.]+)", (LOGS / "runner.log").read_text()))
        lines += ["", f"Agent usage (list price, Max plan, for scale only): ~${cost:,.0f}."]
    except Exception:
        pass
    lines += ["", "Tests and coverage: see the CI runs on the merged PRs. The next phase starts only when Saurabh says so: "
              "review this issue, then remove `ops/agents/STOP` (`make agents-resume`) after setting the next phase's "
              "week labels (`RAAH_PHASE_WEEKS`)."]
    return "\n".join(lines)


def phase_finished(tickets: list[dict], st: dict) -> tuple[bool, list[dict]]:
    """True when nothing in the phase can make progress: every ticket is closed, or the open ones are
    blocked / out of retries, or only wait (through their dependencies) on such tickets.
    Tickets in a failure cool-down still count as able to progress. Returns (finished, stuck tickets)."""
    entries = st.get("tickets", {})
    open_t = [t for t in tickets if t["state"] == "open"]
    if not open_t:
        return True, []
    stuck = [t for t in open_t if "blocked" in t["labels"] or entries.get(t["id"], {}).get("status") == "blocked"
             or (entries.get(t["id"], {}).get("status") == "failed"
                 and entries.get(t["id"], {}).get("failures", 0) >= MAX_FAILURES)]
    stuck_ids = {t["id"] for t in stuck}
    open_ids = {t["id"] for t in open_t}
    for t in open_t:
        if t["id"] in stuck_ids:
            continue
        # it can still move if all its open dependencies are themselves able to move (not stuck)
        if not any(d in open_ids for d in t["deps"]):
            return False, stuck          # ready now or after a retry cool-down
    # every non-stuck open ticket waits on another open ticket: finished only if those chains end in stuck ones
    movable = {t["id"] for t in open_t if t["id"] not in stuck_ids and not any(d in open_ids for d in t["deps"])}
    return (not movable), stuck


def end_phase(tickets: list[dict], blocked: list[dict]) -> None:
    """All phase tickets are closed (or only blocked ones are left): pause cleanly and tell Saurabh once."""
    title = f"{PHASE_NAME} complete: review before the next phase"
    if blocked:
        title = f"{PHASE_NAME} paused: {len(blocked)} blocked ticket(s) need you"
    done_word = "complete" if not blocked else f"paused with {len(blocked)} blocked"
    log(f"Phase {PHASE_NAME} {done_word}: writing STOP")
    STOP.touch()
    office_event("release-guardian", f"{PHASE_NAME} {done_word} · agents paused", "", waiting=bool(blocked))
    existing = gh_api(f"repos/{REPO}/issues?state=open&labels=decision-needed&per_page=100", paginate=True) or []
    if any(i["title"].startswith(PHASE_NAME) for i in existing):
        return
    body = phase_summary(tickets, blocked)
    issue = gh_api(f"repos/{REPO}/issues", "POST", {"title": title, "body": body, "labels": ["decision-needed"]})
    log(f"opened phase summary issue #{issue['number']}")


def main() -> None:
    log(f"runner started (max {MAX_PARALLEL} tickets in parallel, repo {REPO})")
    write_runner_settings()
    only = [x.strip().upper() for x in os.environ.get("RAAH_ONLY_TICKETS", "").split(",") if x.strip()]
    busy: dict[str, object] = {}
    with ThreadPoolExecutor(max_workers=MAX_PARALLEL) as pool:
        while True:
            wait_while_stopped()
            for tid in [k for k, f in busy.items() if f.done()]:
                busy.pop(tid)
            if len(busy) < MAX_PARALLEL:
                try:
                    tickets = list_tickets()
                except Exception as e:
                    log(f"could not list tickets: {e}")
                    time.sleep(POLL_S)
                    continue
                cands = [t for t in ready_tickets(tickets, set(busy), load_state()) if not only or t["id"] in only]
                if not cands and not busy and tickets:
                    finished, stuck = phase_finished(tickets, load_state())
                    if finished:
                        end_phase(tickets, stuck)
                        continue
                for t in cands[: MAX_PARALLEL - len(busy)]:
                    log(f"picked {t['id']} ({t['title']}) -> {t['owner']}", t["id"])
                    busy[t["id"]] = pool.submit(worker, t)
            time.sleep(POLL_S)


if __name__ == "__main__":
    main()
