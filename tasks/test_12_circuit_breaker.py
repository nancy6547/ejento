"""
Test 12 — Token-Burn & Infinite-Loop Circuit Breaker
"""
import pytest
import hashlib


def sha256_short(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]


class PythonCircuitBreaker:
    """Python mirror of CircuitBreaker TypeScript class."""

    def __init__(self, max_identical=3, max_total=50,
                 cost_per_1k_in=0.003, cost_per_1k_out=0.015,
                 avg_in_tokens=800, avg_out_tokens=200):
        self.max_identical = max_identical
        self.max_total = max_total
        self.cost_per_step = (avg_in_tokens / 1000 * cost_per_1k_in +
                              avg_out_tokens / 1000 * cost_per_1k_out)
        self.steps = []
        self.tripped = False
        self.trip_report = None

    def record(self, tool_call, dom_snapshot):
        if self.tripped:
            return self.trip_report

        dom_hash = sha256_short(dom_snapshot)
        self.steps.append({"tool_call": tool_call, "dom_hash": dom_hash})

        if len(self.steps) >= self.max_total:
            return self._trip("max_steps_exceeded", tool_call, dom_hash, 0)

        sig = f"{tool_call}::{dom_hash}"
        matches = [i for i, s in enumerate(self.steps)
                   if f"{s['tool_call']}::{s['dom_hash']}" == sig]
        if len(matches) >= self.max_identical:
            return self._trip("identical_loop", tool_call, dom_hash, matches[0])

        recent = self.steps[-self.max_identical:]
        if (len(recent) == self.max_identical and
                all(s["dom_hash"] == recent[0]["dom_hash"] for s in recent) and
                any(s["tool_call"] != recent[0]["tool_call"] for s in recent)):
            return self._trip("dom_freeze", tool_call, dom_hash,
                              len(self.steps) - self.max_identical)

        return None

    def _trip(self, reason, tool_call, dom_hash, loop_start):
        self.tripped = True
        total = len(self.steps)
        loop_len = total - loop_start
        total_cost = self.cost_per_step * total
        loop_cost = self.cost_per_step * loop_len
        self.trip_report = {
            "reason": reason,
            "loop_start": loop_start,
            "loop_length": loop_len,
            "total_steps": total,
            "cost_usd": f"${total_cost:.4f}",
            "loop_cost_usd": f"${loop_cost:.4f}",
        }
        return self.trip_report


class TestCircuitBreaker:

    def test_identical_loop_trips_at_3(self):
        cb = PythonCircuitBreaker(max_identical=3)
        dom = "same-page-dom"
        result = None
        for _ in range(3):
            result = cb.record("click:#submit-btn", dom)
        assert result is not None
        assert result["reason"] == "identical_loop"
        assert cb.tripped

    def test_no_trip_on_different_steps(self):
        cb = PythonCircuitBreaker(max_identical=3)
        steps = [
            ("click:#search", "page-a"),
            ("navigate:/results", "page-b"),
            ("click:#item-1", "page-c"),
        ]
        for tool, dom in steps:
            result = cb.record(tool, dom)
        assert result is None
        assert not cb.tripped

    def test_max_steps_trips(self):
        cb = PythonCircuitBreaker(max_identical=3, max_total=5)
        result = None
        for i in range(5):
            result = cb.record(f"click:#{i}", f"unique-dom-{i}")
        assert result is not None
        assert result["reason"] == "max_steps_exceeded"

    def test_dom_freeze_detected(self):
        cb = PythonCircuitBreaker(max_identical=3)
        frozen_dom = "frozen-page"
        cb.record("click:#a", frozen_dom)
        cb.record("click:#b", frozen_dom)
        result = cb.record("click:#c", frozen_dom)
        assert result is not None
        assert result["reason"] == "dom_freeze"

    def test_cost_estimate_included(self):
        cb = PythonCircuitBreaker(max_identical=3)
        dom = "stuck"
        for _ in range(3):
            cb.record("click:#bad", dom)
        assert "cost_usd" in cb.trip_report
        assert cb.trip_report["cost_usd"].startswith("$")

    def test_loop_length_correct(self):
        cb = PythonCircuitBreaker(max_identical=3)
        cb.record("click:#other", "page-1")
        cb.record("click:#other", "page-2")
        dom = "loop-dom"
        for _ in range(3):
            cb.record("click:#stuck", dom)
        assert cb.trip_report["loop_start"] == 2
        assert cb.trip_report["loop_length"] == 3
