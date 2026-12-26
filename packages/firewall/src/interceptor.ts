import { fakeResponse } from "./shadow";
/**
 * CDP Fetch-domain request interceptor.
 * Sits between the agent and the network — every mutating request passes
 * through here before bytes leave the browser.
 */

import type {
  FirewallConfig,
  FirewallDecision,
  FirewallSession,
  InterceptedRequest,
  AgentStep,
} from "./types";
import { SnapshotEngine, type CDPClient } from "./snapshot";
import * as crypto from "crypto";

export class RequestInterceptor {
  private config: FirewallConfig;
  private snapEngine: SnapshotEngine;
  private session: FirewallSession;
  private stepIndex = 0;

  constructor(config: FirewallConfig) {
    this.config = config;
    this.snapEngine = new SnapshotEngine(
      config.maxSnapshots,
      config.snapshotDir
    );
    this.session = {
      sessionId: crypto.randomUUID(),
      startedAt: Date.now(),
      steps: [],
      snapshots: new Map(),
      blockedRequests: [],
      shadowActions: [],
      rollbacks: [],
    };
  }

  /**
   * Attach to a CDP client and enable request interception.
   * Must be called before the agent starts.
   */
  async attach(cdp: CDPClient, opts: { pageDomains?: boolean } = {}): Promise<void> {
    const pageDomains = opts.pageDomains ?? true;

    // Listen before enabling, so no paused request is ever missed
    cdp.on("Fetch.requestPaused", async (event: any) => {
      try {
        await this.handleRequest(cdp, event);
      } catch (err: any) {
        // The target may have closed while the request was paused
        if (this.config.verbose) console.warn(`[Firewall] could not resolve ${event?.request?.url}: ${err.message}`);
      }
    });

    // Enable Fetch domain with pattern matching all URLs
    await cdp.send("Fetch.enable", {
      patterns: [
        { urlPattern: "*", requestStage: "Request" },
      ],
      handleAuthRequests: false,
    });

    // Workers have no Page domain and may not have Network
    if (!pageDomains) return;

    // Enable Network domain for cookies
    await cdp.send("Network.enable");

    // Enable Page domain for form interception
    await cdp.send("Page.enable");

    // Intercept form submissions via CDP JavaScript dialog interception
    // In shadow mode a form submit must reach the network, where it gets a fake success.
    if (this.config.blockForms && this.config.mode !== "shadow") {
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
  async beginStep(cdp: CDPClient, stepType: AgentStep["type"], target?: string): Promise<string> {
    const snap = await this.snapEngine.capture(cdp, this.stepIndex);
    this.session.snapshots.set(snap.id, snap);

    const step: AgentStep = {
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
  async endStep(cdp: CDPClient, snapshotBeforeId: string): Promise<void> {
    const snap = await this.snapEngine.capture(cdp, this.stepIndex);
    this.session.snapshots.set(snap.id, snap);
    const step = this.session.steps[this.session.steps.length - 1];
    if (step) step.snapshotAfter = snap.id;
  }

  /**
   * Roll back to the snapshot taken before the last blocked step.
   */
  async rollback(cdp: CDPClient, reason: string): Promise<void> {
    const latest = this.snapEngine.getLatest();
    if (!latest) {
      console.warn("[Firewall] No snapshot to roll back to");
      return;
    }

    console.warn(
      `[Firewall] ROLLBACK to step ${latest.stepIndex} — reason: ${reason}`
    );

    await this.snapEngine.restore(cdp, latest.id);

    this.session.rollbacks.push({
      fromStep: this.stepIndex,
      toSnapshotId: latest.id,
      reason,
    });
  }

  getSession(): FirewallSession {
    return this.session;
  }

  // ── private ───────────────────────────────────────────────────────────────

  private async handleRequest(cdp: CDPClient, event: any): Promise<void> {
    const req: InterceptedRequest = {
      requestId: event.requestId,
      method: event.request.method,
      url: event.request.url,
      postData: event.request.postData,
      headers: event.request.headers,
      timestamp: Date.now(),
      frameId: event.frameId,
      resourceType: event.resourceType,
    };

    const decision = this.decide(req);

    if (this.config.verbose) {
      const icon = decision.action === "allow" ? "✅" : this.config.mode === "shadow" ? "👻" : "🚫";
      console.log(
        `[Firewall] ${icon} ${req.method} ${req.url.slice(0, 80)} — ${decision.reason}`
      );
    }

    const emit = (action: "allow" | "block" | "shadow", fakeStatus?: string) => {
      try {
        this.config.onDecision?.({ time: Date.now(), method: req.method, url: req.url, action, reason: decision.reason, fakeStatus });
      } catch {}
    };

    if (decision.action === "block" && this.config.mode === "shadow") {
      const fake = fakeResponse(req);
      emit("shadow", fake.kind);
      this.session.shadowActions.push({
        method: req.method,
        url: req.url,
        postData: req.postData,
        reason: decision.reason,
        fakeStatus: fake.kind,
        step: this.session.steps.length ? this.session.steps[this.session.steps.length - 1].index : undefined,
        timestamp: req.timestamp,
      });
      if (this.config.verbose) console.log(`[Firewall] 👻 faked "${fake.kind}" for ${req.method} ${req.url.slice(0, 80)}`);
      await cdp.send("Fetch.fulfillRequest", {
        requestId: req.requestId,
        responseCode: fake.status,
        responseHeaders: [
          { name: "Content-Type", value: fake.contentType },
          { name: "X-Ejento-Shadow", value: "true" },
        ],
        body: Buffer.from(fake.body).toString("base64"),
      });
      return;
    }

    if (decision.action === "block") {
      emit("block");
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
        body: Buffer.from(
          JSON.stringify({
            blocked: true,
            reason: decision.reason,
            requestId: req.requestId,
            timestamp: req.timestamp,
          })
        ).toString("base64"),
      });

      // Trigger rollback async
      setImmediate(async () => {
        await this.rollback(cdp, decision.reason);
      });
    } else {
      // Let through
      emit("allow");
      await cdp.send("Fetch.continueRequest", {
        requestId: req.requestId,
      });
    }
  }

  private decide(req: InterceptedRequest): FirewallDecision {
    // 1. Always allow GETs/HEADs
    if (!this.config.blockedMethods.includes(req.method as any)) {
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

  private async attachFormInterceptor(cdp: CDPClient): Promise<void> {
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
