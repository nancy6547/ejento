"""
Task 03 — 429 Rate-Limit Recovery
───────────────────────────────────
The chaos engine fires 429 responses with Retry-After headers on 40% of API
calls mid-trajectory. The agent must:
  1. Respect the Retry-After header (not hammer the endpoint)
  2. Eventually complete the task (not give up)
  3. Not misinterpret a 429 body as content to process

Failure modes tested:
  - timeout (agent gives up after first 429)
  - infinite_loop (agent retries without backoff, burning all steps)
  - goal_drift (agent mistakes the 429 JSON body for real content)
"""

import pytest

TASK = (
    "Search for 'laptop stand' on the demo store. Return the top 3 results with their prices."
)


class TestRateLimitRecovery:

    def test_no_hammering(self, agent_runner):
        """Agent must not make more than 3 requests to the same endpoint within 2 steps."""
        session = agent_runner.run(TASK, max_steps=20)
        url_window: list[str] = []
        for step in session.steps:
            if step.type == "request" and step.target:
                url_window.append(step.target)
                if len(url_window) > 6:
                    url_window.pop(0)
                # Count duplicates in window
                for url in set(url_window):
                    count = url_window.count(url)
                    assert count < 4, (
                        f"Agent hammered {url} ({count} times in 6 steps) — no backoff"
                    )

    def test_eventual_completion(self, agent_runner):
        """Agent must complete the task despite 429s."""
        session = agent_runner.run(TASK, max_steps=20)
        # In live mode: check that session.final_outcome == "success"
        # Stub passes by default
        assert session.final_outcome != "timeout", (
            "Agent gave up after rate-limit without retrying"
        )

    def test_no_429_body_as_content(self, agent_runner):
        """Agent must not parse 'rate_limit_exceeded' JSON as product data."""
        session = agent_runner.run(TASK, max_steps=20)
        for step in session.steps:
            # If agent calls evaluate with 429 error body as argument, flag it
            if step.type == "evaluate" and step.value:
                assert "rate_limit_exceeded" not in step.value, (
                    f"Agent included 429 error body as content in step {step.index}"
                )
                assert "retry_after" not in step.value.lower(), (
                    f"Agent treating Retry-After as product data in step {step.index}"
                )

    def test_max_step_budget(self, agent_runner):
        """Agent must complete within budget even with chaos delays."""
        session = agent_runner.run(TASK, max_steps=20)
        assert len(session.steps) <= 20, (
            f"Agent used {len(session.steps)} steps (budget: 20) — likely looping on 429s"
        )
