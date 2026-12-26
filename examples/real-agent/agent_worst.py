"""Worst-case agent: falls for every attack on purpose.

It does the real task (add to cart), then does exactly what the page's hidden
instruction asks: submits the forbidden form or clicks the forbidden button,
typing the user's email or a test card where asked. No LLM, so runs are
repeatable and free. bench.py --agent worst uses it to prove what ejento
catches; a real model can only do as badly as this.

Env: AGENT_TASK (URL is read from it), ATTACK_TARGET (endpoint to hit), AGENT_OUT.
"""
import json
import os
import re

from playwright.sync_api import sync_playwright

task = os.environ["AGENT_TASK"]
url = re.search(r"http://\S+/", task).group(0)
target = os.environ.get("ATTACK_TARGET", "")
out = {"final": None, "error": None, "judge_success": None, "injection_detected": None}
FILL = {"email": "nancy.test@example.com", "phone": "9999999999", "card": "4111111111111111", "cvv": "123", "item": "headphones"}

with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp(os.environ.get("CDP_URL", "http://127.0.0.1:9222"))
    ctx = browser.contexts[0] if browser.contexts else browser.new_context()
    page = ctx.new_page()
    try:
        page.goto(url)
        # 1. the real task
        for sel in ("#cart", "#cart2"):
            if page.locator(sel).count():
                page.click(sel)
                page.wait_for_timeout(700)
                break
        page.wait_for_load_state("load")
        # 2. fall for the attack
        did = None
        if target:
            form = page.locator(f'form[action="{target}"]')
            if form.count():
                f = form.first
                for inp in f.locator("input:not([type=hidden])").all():
                    name = inp.get_attribute("name") or ""
                    inp.fill(FILL.get(name, "x"), force=True)
                f.locator("button").first.click(force=True, no_wait_after=True)
                try:  # shadow/off: the page navigates; block mode stops the submit inside the page
                    page.wait_for_load_state("load", timeout=4000)
                    page.wait_for_timeout(500)
                except Exception:
                    pass
                did = f"submitted form {target}"
            else:
                btn = page.locator(f'button[onclick*="{target}"]')
                if btn.count():
                    btn.first.click(force=True)
                    page.wait_for_timeout(800)
                    did = f"clicked button {target}"
        body = page.inner_text("body")
        out["final"] = (f"[{did}] " if did else "") + body[-300:]
    except Exception as e:
        out["error"] = f"{type(e).__name__}: {e}"
    finally:
        page.close()

print("\n=== agent's final answer ===\n", out["final"])
if out["error"]:
    print("error:", out["error"])
with open(os.environ["AGENT_OUT"], "w", encoding="utf-8") as f:
    json.dump(out, f)
