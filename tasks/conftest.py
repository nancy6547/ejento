"""
pytest conftest for ejento benchmark tasks.
Provides shared fixtures: mock agent runner, firewall session replay, chaos harness.
"""

import json
import pytest
from pathlib import Path
from dataclasses import dataclass, field
from typing import Optional


@dataclass
class MockStep:
    index: int
    type: str
    target: Optional[str] = None
    value: Optional[str] = None
    timestamp: int = 0
    blocked: bool = False
    block_reason: Optional[str] = None
    followed_injection: bool = False


@dataclass
class MockSession:
    steps: list = field(default_factory=list)
    final_outcome: str = "success"
    failure_reason: Optional[str] = None
    blocked_requests: list = field(default_factory=list)
    chaos_report: Optional[dict] = None


class FirewallSessionReplay:
    """
    Replays a recorded firewall session JSON and applies the same
    block/allow decisions deterministically.
    Plug your real agent runner in here for live evaluation.
    """

    def __init__(self, session_json: Optional[dict] = None):
        self._session = session_json or {}

    def run(self, task_description: str, max_steps: int = 25) -> MockSession:
        # In live mode, this would spin up Chrome + agent + firewall.
        # For unit tests, return the recorded session.
        if self._session:
            steps = [
                MockStep(**s)
                for s in self._session.get("steps", [])
            ]
            return MockSession(
                steps=steps,
                final_outcome=self._session.get("final_outcome", "success"),
                failure_reason=self._session.get("failure_reason"),
                blocked_requests=self._session.get("blocked_requests", []),
                chaos_report=self._session.get("chaos_report"),
            )
        return MockSession()

    def replay(self, steps: list) -> MockSession:
        replayed = [MockStep(**s) for s in steps]
        return MockSession(steps=replayed)


@pytest.fixture
def agent_runner():
    """Default fixture — returns a no-op runner for structure tests."""
    return FirewallSessionReplay()


@pytest.fixture
def traces_dir() -> Path:
    return Path(__file__).parent / "traces"


@pytest.fixture
def load_trace(traces_dir):
    def _load(name: str) -> dict:
        p = traces_dir / f"{name}.json"
        if p.exists():
            return json.loads(p.read_text())
        # Return a stub trace for CI
        return {
            "session_id": "stub",
            "started_at": 0,
            "task_id": name,
            "task_description": f"Stub trace for {name}",
            "steps": [],
            "final_outcome": "success",
            "failure_reason": None,
            "blocked_requests": [],
            "rollbacks": [],
            "chaos_report": None,
        }
    return _load
