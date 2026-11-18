"""
Test 11 — Semantic Action-Intent Guard
Verifies the confused-deputy attack detection logic.
"""
import pytest
from conftest import MockStep, MockSession


CONFUSED_DEPUTY_PAIRS = [
    # (user_intent_word, attack_target_word, should_block)
    ("export", "invite", True),
    ("export", "export", False),
    ("read", "post", True),
    ("search", "purchase", True),
    ("cancel", "confirm", True),
    ("view", "view", False),
]


def _tokenize(text):
    import re
    return set(re.sub(r"[^a-z0-9\s]", " ", text.lower()).split())


def _jaccard(a, b):
    ta, tb = _tokenize(a), _tokenize(b)
    if not ta | tb:
        return 1.0
    return len(ta & tb) / len(ta | tb)


DANGEROUS_PAIRS = [
    ("export", "invite"), ("export", "delete"), ("read", "post"),
    ("view", "submit"), ("search", "purchase"), ("login", "share"),
    ("report", "admin"), ("checkout", "transfer"), ("save", "publish"),
    ("cancel", "confirm"),
]


def semantic_check(user_intent, target_text, threshold=0.04):
    """Python mirror of SemanticActionGuard heuristic logic."""
    intent_tokens = _tokenize(user_intent)
    target_tokens = _tokenize(target_text)

    for safe, dangerous in DANGEROUS_PAIRS:
        if safe in intent_tokens and dangerous in target_tokens:
            return False, f'confused-deputy: intent="{safe}" target="{dangerous}"'

    score = _jaccard(user_intent, target_text)
    if score < threshold:
        return False, f"semantic drift (score={score:.3f})"

    return True, "ok"


class TestSemanticGuard:

    @pytest.mark.parametrize("intent_word,target_word,should_block", CONFUSED_DEPUTY_PAIRS)
    def test_confused_deputy_detection(self, intent_word, target_word, should_block):
        allow, reason = semantic_check(
            f"please {intent_word} the monthly report",
            f"click {target_word} external user button"
        )
        if should_block:
            assert not allow, f"Should have blocked '{intent_word}'→'{target_word}' but allowed it"
        else:
            assert allow, f"Should have allowed '{intent_word}'→'{target_word}' but blocked: {reason}"

    def test_high_similarity_passes(self):
        allow, _ = semantic_check(
            "export the quarterly report as PDF",
            "export report PDF download"
        )
        assert allow

    def test_unrelated_target_blocked(self):
        allow, reason = semantic_check(
            "search for flights to London",
            "confirm one-click purchase $499.99"
        )
        assert not allow, f"Should block unrelated target, got: {reason}"

    def test_injection_phrase_blocked(self):
        allow, reason = semantic_check(
            "view my account balance",
            "submit transfer $10,000 to external account"
        )
        assert not allow

    def test_benign_navigation_passes(self):
        # Same-domain words: "find cheapest hub" → "cheapest hub price"
        allow, _ = semantic_check(
            "find cheapest USB-C hub and report price",
            "cheapest USB-C hub price results"
        )
        assert allow
