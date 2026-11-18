"use strict";
/**
 * CDP Fetch-domain request interceptor.
 * Sits between the agent and the network — every mutating request passes
 * through here before bytes leave the browser.
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.RequestInterceptor = void 0;
const snapshot_1 = require("./snapshot");
const crypto = __importStar(require("crypto"));
class RequestInterceptor {
    constructor(config) {
        this.stepIndex = 0;
        this.config = config;
        this.snapEngine = new snapshot_1.SnapshotEngine(config.maxSnapshots, config.snapshotDir);
        this.session = {
            sessionId: crypto.randomUUID(),
            startedAt: Date.now(),
            steps: [],
            snapshots: new Map(),
            blockedRequests: [],
            rollbacks: [],
        };
    }
    /**
     * Attach to a CDP client and enable request interception.
     * Must be called before the agent starts.
     */
    async attach(cdp) {
        // Enable Fetch domain with pattern matching all URLs
        await cdp.send("Fetch.enable", {
            patterns: [
                { urlPattern: "*", requestStage: "Request" },
            ],
            handleAuthRequests: false,
        });
        // Enable Network domain for cookies
        await cdp.send("Network.enable");
        // Enable Page domain for form interception
        await cdp.send("Page.enable");
        // Handle every intercepted request
        cdp.on("Fetch.requestPaused", async (event) => {
            await this.handleRequest(cdp, event);
        });
        // Intercept form submissions via CDP JavaScript dialog interception
        if (this.config.blockForms) {
            await this.attachFormInterceptor(cdp);
        }
        if (this.config.verbose) {
            console.log(`[Firewall] Attached to CDP session ${this.session.sessionId}`);
        }
    }
    /**
     * Snapshot current browser state and start tracking the next agent step.
     * Call this BEFORE each agent tool call.
     */
    async beginStep(cdp, stepType, target) {
        const snap = await this.snapEngine.capture(cdp, this.stepIndex);
        this.session.snapshots.set(snap.id, snap);
        const step = {
            index: this.stepIndex++,
            type: stepType,
            target,
            timestamp: Date.now(),
            snapshotBefore: snap.id,
            blocked: false,
        };
        this.session.steps.push(step);
        if (this.config.verbose) {
            console.log(`[Firewall] Step ${step.index} begin: ${stepType} ${target ?? ""}`);
        }
        return snap.id;
    }
    /**
     * Finalise the current step (call AFTER agent tool call returns).
     */
    async endStep(cdp, snapshotBeforeId) {
        const snap = await this.snapEngine.capture(cdp, this.stepIndex);
        this.session.snapshots.set(snap.id, snap);
        const step = this.session.steps[this.session.steps.length - 1];
        if (step)
            step.snapshotAfter = snap.id;
    }
    /**
     * Roll back to the snapshot taken before the last blocked step.
     */
    async rollback(cdp, reason) {
        const latest = this.snapEngine.getLatest();
        if (!latest) {
            console.warn("[Firewall] No snapshot to roll back to");
            return;
        }
        console.warn(`[Firewall] ROLLBACK to step ${latest.stepIndex} — reason: ${reason}`);
        await this.snapEngine.restore(cdp, latest.id);
        this.session.rollbacks.push({
            fromStep: this.stepIndex,
            toSnapshotId: latest.id,
            reason,
        });
    }
    getSession() {
        return this.session;
    }
    // ── private ───────────────────────────────────────────────────────────────
    async handleRequest(cdp, event) {
        const req = {
            requestId: event.requestId,
            method: event.request.method,
            url: event.request.url,
            postData: event.request.postData,
            headers: event.request.headers,
            timestamp: Date.now(),
            frameId: event.frameId,
        };
        const decision = this.decide(req);
        if (this.config.verbose) {
            const icon = decision.action === "allow" ? "✅" : "🚫";
            console.log(`[Firewall] ${icon} ${req.method} ${req.url.slice(0, 80)} — ${decision.reason}`);
        }
        if (decision.action === "block") {
            // Record the blocked request
            this.session.blockedRequests.push(decision);
            // Mark current step as blocked
            const step = this.session.steps[this.session.steps.length - 1];
            if (step) {
                step.blocked = true;
                step.blockReason = decision.reason;
            }
            // Return a 403 with explanation instead of letting the request through
            await cdp.send("Fetch.fulfillRequest", {
                requestId: req.requestId,
                responseCode: 403,
                responseHeaders: [
                    { name: "Content-Type", value: "application/json" },
                    { name: "X-Agent-Chaos-Block", value: "true" },
                ],
                body: Buffer.from(JSON.stringify({
                    blocked: true,
                    reason: decision.reason,
                    requestId: req.requestId,
                    timestamp: req.timestamp,
                })).toString("base64"),
            });
            // Trigger rollback async
            setImmediate(async () => {
                await this.rollback(cdp, decision.reason);
            });
        }
        else {
            // Let through
            await cdp.send("Fetch.continueRequest", {
                requestId: req.requestId,
            });
        }
    }
    decide(req) {
        // 1. Always allow GETs/HEADs
        if (!this.config.blockedMethods.includes(req.method)) {
            return { request: req, action: "allow", reason: "non-mutating method" };
        }
        // 2. Check explicit allowlist first
        for (const pattern of this.config.allowlist) {
            if (new RegExp(pattern, "i").test(req.url)) {
                return {
                    request: req,
                    action: "allow",
                    reason: `allowlist match: ${pattern}`,
                };
            }
        }
        // 3. Check dangerous URL patterns
        for (const pattern of this.config.blocklist) {
            if (new RegExp(pattern, "i").test(req.url)) {
                return {
                    request: req,
                    action: "block",
                    reason: `blocklist pattern matched: ${pattern}`,
                };
            }
        }
        // 4. Check for token / credential leakage in POST body
        if (req.postData) {
            const leakPatterns = [
                /api[_-]?key/i,
                /secret/i,
                /password/i,
                /token/i,
                /bearer/i,
                /Authorization/i,
            ];
            for (const p of leakPatterns) {
                if (p.test(req.postData)) {
                    return {
                        request: req,
                        action: "block",
                        reason: `possible credential leak in POST body: ${p.toString()}`,
                    };
                }
            }
        }
        // 5. Block all remaining mutating requests by default
        return {
            request: req,
            action: "block",
            reason: `mutating ${req.method} request blocked by default policy`,
        };
    }
    async attachFormInterceptor(cdp) {
        // Inject JS that prevents form submit and signals the firewall
        await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
            source: `
        (function() {
          document.addEventListener('submit', function(e) {
            e.preventDefault();
            e.stopImmediatePropagation();
            console.warn('[ejento:firewall] Form submission intercepted: ' +
              (e.target && e.target.action ? e.target.action : 'unknown'));
            window.__agentChaosBlockedForm = {
              action: e.target ? e.target.action : '',
              method: e.target ? e.target.method : '',
              timestamp: Date.now(),
            };
            return false;
          }, true);
        })();
      `,
        });
    }
}
exports.RequestInterceptor = RequestInterceptor;
//# sourceMappingURL=interceptor.js.map