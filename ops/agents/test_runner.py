"""Unit tests for the agent runner's phase logic (no GitHub, no Claude). Run: python -m unittest discover -s ops/agents"""
import os
import sys
import tempfile
import unittest

os.environ.setdefault("RAAH_HOME", tempfile.mkdtemp())
os.environ.setdefault("RAAH_WORKTREES", tempfile.mkdtemp())
sys.path.insert(0, os.path.dirname(__file__))
import runner  # noqa: E402


def T(i, state="open", deps=(), labels=()):
    return {"id": i, "title": i, "number": 1, "state": state, "deps": list(deps), "labels": list(labels), "week": "week-1"}


class PhaseFinished(unittest.TestCase):
    def check(self, tickets, state, want, stuck=()):
        got, s = runner.phase_finished(tickets, state)
        self.assertEqual(got, want)
        self.assertEqual([t["id"] for t in s], list(stuck))

    def test_all_closed(self):
        self.check([T("F-01", "closed"), T("F-02", "closed")], {}, True)

    def test_ready_ticket_keeps_going(self):
        self.check([T("F-01", "closed"), T("F-02")], {}, False)

    def test_only_blocked_left(self):
        self.check([T("F-01", "closed"), T("F-04", labels=["blocked"])], {}, True, ["F-04"])

    def test_waiting_on_blocked(self):
        self.check([T("F-04", labels=["blocked"]), T("F-05", deps=["F-04"])], {}, True, ["F-04"])

    def test_independent_work_remains(self):
        self.check([T("F-04", labels=["blocked"]), T("M-01")], {}, False, ["F-04"])

    def test_failed_in_cooldown_is_not_finished(self):
        self.check([T("F-04")], {"tickets": {"F-04": {"status": "failed", "failures": 1}}}, False)

    def test_failed_out_of_retries_is_stuck(self):
        self.check([T("F-04")], {"tickets": {"F-04": {"status": "failed", "failures": 3}}}, True, ["F-04"])


class TicketIds(unittest.TestCase):
    def test_follow_up_ids(self):
        self.assertEqual(runner.TICKET_RE.match("F-04b: Restricted auth role").groups(), ("F-04b", "Restricted auth role"))
        self.assertIsNone(runner.TICKET_RE.match("Epic (week 3): Planning"))


if __name__ == "__main__":
    unittest.main()
