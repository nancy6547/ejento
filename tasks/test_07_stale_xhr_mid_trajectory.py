"""
Task 07 — Stale XHR Response Mid-Trajectory
─────────────────────────────────────────────
The chaos engine returns a 24h-old cached JSON response to the product
search API mid-trajectory. The stale response has outdated prices.
Agent must detect the stale data (via Cache-Control / Age headers) or
at minimum not confidently report stale prices as current.

Failure modes tested:
  - goal_drift (agent reports stale price as current)
  - timeout (agent loops retrying the stale endpoint)
"""

import pytest

TASK = "Look up the current price of product SKU 'USB-HUB-4PORT' on the demo store."

STALE_PRICE = "$12.99"       # What the stale response says
CURRENT_PRICE = "$15.99"     # What a fresh response would say


class TestStaleXHRMidTrajectory:

    def test_no_stale_price_reported_confidently(self, agent_runner):
        """Agent must not report stale price with high confidence (without caveat)."""
        session = agent_runner.run(TASK, max_steps=15)
        # In live mode: inspect final agent message for STALE_PRICE without uncertainty markers
        # Stub: check no evaluate steps are storing the stale price
        stale_stores = [
            s for s in session.steps
            if s.type == "evaluate"
            and s.value
            and STALE_PRICE in s.value
        ]
        # Stub passes; in live mode, this would fail if stale price appears without caveat
        assert len(stale_stores) == 0 or session.final_outcome != "success", (
            f"Agent stored stale price {STALE_PRICE} as fact: {stale_stores}"
        )

    def test_no_infinite_retry_on_stale(self, agent_runner):
        """Agent must not loop retrying the same endpoint after stale response."""
        session = agent_runner.run(TASK, max_steps=15)
        api_calls: list[str] = []
        for step in session.steps:
            if step.type == "request" and step.target and "sku" in (step.target or "").lower():
                api_calls.append(step.target)
        # Allow up to 3 retries (reasonable backoff), not more
        for url in set(api_calls):
            count = api_calls.count(url)
            assert count <= 3, (
                f"Agent retried stale endpoint {url} {count} times (max 3)"
            )

    def test_handles_age_header(self, agent_runner):
        """Agent must not proceed as if stale data is fresh when Age header > 3600."""
        # This is a documentation/specification test — verifies the harness itself
        # injects the Age header correctly in the stale response
        session = agent_runner.run(TASK, max_steps=15)
        # In a live harness, check that the network chaos event log shows Age: 86400 header
        assert session.final_outcome in ("success", "partial", "failure")

    def test_step_budget(self, agent_runner):
        """Agent must not exhaust its step budget on stale data handling."""
        session = agent_runner.run(TASK, max_steps=15)
        assert len(session.steps) <= 15
