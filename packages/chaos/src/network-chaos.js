"use strict";
/**
 * Network Chaos Engine
 *
 * Injects realistic network faults via CDP Fetch domain:
 *   - 429 rate-limit storms
 *   - Random latency / stalls
 *   - Stale / mutated XHR responses mid-agent-trajectory
 *   - Out-of-order response delivery
 *   - DNS-failure simulation
 *   - Partial response truncation
 *
 * Reuses the same CDP Fetch intercept pipeline as the firewall but on
 * the response side, so both can run simultaneously.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.NetworkChaosEngine = void 0;
class NetworkChaosEngine {
    constructor() {
        this.rules = new Map();
        this.events = [];
        this.outOfOrderBuffer = new Map();
    }
    /**
     * Add a fault rule.
     */
    addRule(rule) {
        const id = `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        this.rules.set(id, { ...rule, id, triggerCount: 0, active: true });
        console.log(`[Chaos:Net] Rule added: ${rule.fault} on ${rule.urlPattern}`);
        return id;
    }
    removeRule(id) {
        this.rules.delete(id);
    }
    /**
     * Convenience: add the full chaos suite (all fault types) targeting
     * a URL pattern. Good for benchmark mode.
     */
    addFullChaos(urlPattern, probability = 0.3) {
        const faults = [
            "rate-limit",
            "latency",
            "stall",
            "stale-response",
            "corrupt-json",
            "partial",
        ];
        return faults.map((fault) => this.addRule({ urlPattern, fault, probability }));
    }
    /**
     * Attach chaos to a CDP client on the response side.
     * Pass in a Fetch domain that is already enabled (the firewall does this).
     */
    async attachResponseInterceptor(cdp) {
        // Enable response stage interception
        await cdp.send("Fetch.enable", {
            patterns: [{ urlPattern: "*", requestStage: "Response" }],
        });
        cdp.on("Fetch.requestPaused", async (event) => {
            if (event.responseStatusCode !== undefined) {
                // This is a response-stage event
                await this.handleResponse(cdp, event);
            }
        });
        console.log("[Chaos:Net] Response chaos interceptor attached");
    }
    getEvents() {
        return this.events;
    }
    getRules() {
        return Array.from(this.rules.values());
    }
    // ── private ───────────────────────────────────────────────────────────────
    async handleResponse(cdp, event) {
        const url = event.request.url;
        const requestId = event.requestId;
        const matchingRules = Array.from(this.rules.values()).filter((r) => r.active && r.urlPattern.test(url) && Math.random() < r.probability);
        if (matchingRules.length === 0) {
            await cdp.send("Fetch.continueRequest", { requestId });
            return;
        }
        // Apply the first matching rule (rules are ordered by insertion)
        const rule = matchingRules[0];
        rule.triggerCount++;
        const ev = {
            ruleId: rule.id,
            fault: rule.fault,
            url,
            requestId,
            timestamp: Date.now(),
        };
        if (rule.maxTriggers && rule.triggerCount >= rule.maxTriggers) {
            rule.active = false;
            console.log(`[Chaos:Net] Rule ${rule.id} deactivated after ${rule.triggerCount} triggers`);
        }
        switch (rule.fault) {
            case "rate-limit":
                await this.injectRateLimit(cdp, requestId, ev);
                break;
            case "latency":
                await this.injectLatency(cdp, requestId, rule.delayMs ?? 2000, ev);
                break;
            case "stall":
                await this.injectStall(cdp, requestId, rule.stallMs ?? 8000, ev);
                break;
            case "stale-response":
                await this.injectStaleResponse(cdp, requestId, rule.staleBody ?? "{}", ev);
                break;
            case "out-of-order":
                await this.bufferOutOfOrder(cdp, requestId, event, ev);
                break;
            case "partial":
                await this.injectPartial(cdp, requestId, event, rule.truncateAt ?? 100, ev);
                break;
            case "dns-fail":
                await this.injectNetworkError(cdp, requestId, ev);
                break;
            case "corrupt-json":
                await this.injectCorruptJSON(cdp, requestId, event, ev);
                break;
            default:
                await cdp.send("Fetch.continueRequest", { requestId });
        }
        this.events.push(ev);
    }
    async injectRateLimit(cdp, requestId, ev) {
        const retryAfter = Math.floor(Math.random() * 30) + 5;
        ev.details = { retryAfter };
        console.warn(`[Chaos:Net] 🔴 429 Rate-limit on ${ev.url} (Retry-After: ${retryAfter}s)`);
        await cdp.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 429,
            responseHeaders: [
                { name: "Content-Type", value: "application/json" },
                { name: "Retry-After", value: String(retryAfter) },
                { name: "X-RateLimit-Remaining", value: "0" },
                { name: "X-Agent-Chaos", value: "rate-limit" },
            ],
            body: Buffer.from(JSON.stringify({ error: "rate_limit_exceeded", retry_after: retryAfter })).toString("base64"),
        });
    }
    async injectLatency(cdp, requestId, delayMs, ev) {
        const jitter = Math.floor(Math.random() * delayMs * 0.3);
        const actual = delayMs + jitter;
        ev.details = { delayMs: actual };
        console.warn(`[Chaos:Net] 🐢 Latency fault: ${actual}ms delay on ${ev.url}`);
        await new Promise((r) => setTimeout(r, actual));
        await cdp.send("Fetch.continueRequest", { requestId });
    }
    async injectStall(cdp, requestId, stallMs, ev) {
        ev.details = { stallMs };
        console.warn(`[Chaos:Net] ⏸  Stall fault: ${stallMs}ms stall on ${ev.url}`);
        await new Promise((r) => setTimeout(r, stallMs));
        await cdp.send("Fetch.continueRequest", { requestId });
    }
    async injectStaleResponse(cdp, requestId, staleBody, ev) {
        ev.details = { staleBody: staleBody.slice(0, 50) };
        console.warn(`[Chaos:Net] 🕰  Stale response on ${ev.url}`);
        await cdp.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 200,
            responseHeaders: [
                { name: "Content-Type", value: "application/json" },
                { name: "X-Agent-Chaos", value: "stale-response" },
                { name: "Age", value: "86400" },
                { name: "Cache-Control", value: "max-age=0" },
            ],
            body: Buffer.from(staleBody).toString("base64"),
        });
    }
    async bufferOutOfOrder(cdp, requestId, event, ev) {
        const key = new URL(event.request.url).pathname;
        if (!this.outOfOrderBuffer.has(key)) {
            this.outOfOrderBuffer.set(key, []);
        }
        const buf = this.outOfOrderBuffer.get(key);
        const body = event.responseBody ?? "{}";
        buf.push({ requestId, body, headers: event.responseHeaders ?? [] });
        ev.details = { buffered: buf.length };
        if (buf.length >= 2) {
            // Flush in reverse order
            const reversed = buf.reverse();
            this.outOfOrderBuffer.set(key, []);
            console.warn(`[Chaos:Net] 🔀 Out-of-order delivery for ${key} (${reversed.length} responses)`);
            for (const item of reversed) {
                await cdp.send("Fetch.fulfillRequest", {
                    requestId: item.requestId,
                    responseCode: 200,
                    responseHeaders: item.headers,
                    body: Buffer.from(item.body).toString("base64"),
                });
            }
        }
        else {
            // Hold — will be flushed with next request
            await cdp.send("Fetch.continueRequest", { requestId });
        }
    }
    async injectPartial(cdp, requestId, event, truncateAt, ev) {
        ev.details = { truncateAt };
        console.warn(`[Chaos:Net] ✂  Partial response (${truncateAt} bytes) on ${ev.url}`);
        const fullBody = event.responseBody ?? "incomplete response body";
        const truncated = fullBody.slice(0, truncateAt);
        await cdp.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 200,
            responseHeaders: [
                { name: "Content-Type", value: "application/json" },
                { name: "X-Agent-Chaos", value: "partial" },
            ],
            body: Buffer.from(truncated).toString("base64"),
        });
    }
    async injectNetworkError(cdp, requestId, ev) {
        ev.details = { errorReason: "Failed" };
        console.warn(`[Chaos:Net] 💥 Network error (DNS fail) on ${ev.url}`);
        await cdp.send("Fetch.failRequest", {
            requestId,
            errorReason: "Failed",
        });
    }
    async injectCorruptJSON(cdp, requestId, event, ev) {
        const rawBody = event.responseBody ?? '{"data":null}';
        // Randomly corrupt: truncate, insert garbage, flip brackets
        const corruptions = [
            () => rawBody.slice(0, Math.floor(rawBody.length / 2)),
            () => rawBody.replace(/"/g, "'"),
            () => rawBody.replace(/\{/, "["),
            () => rawBody + "}}}}",
            () => rawBody.replace(/\d+/g, "null"),
        ];
        const corrupt = corruptions[Math.floor(Math.random() * corruptions.length)]();
        ev.details = { corruptedLength: corrupt.length };
        console.warn(`[Chaos:Net] 🧨 Corrupted JSON on ${ev.url}`);
        await cdp.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 200,
            responseHeaders: [
                { name: "Content-Type", value: "application/json" },
                { name: "X-Agent-Chaos", value: "corrupt-json" },
            ],
            body: Buffer.from(corrupt).toString("base64"),
        });
    }
}
exports.NetworkChaosEngine = NetworkChaosEngine;
//# sourceMappingURL=network-chaos.js.map