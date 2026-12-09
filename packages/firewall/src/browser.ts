/**
 * Arm the firewall on a whole browser, local or hosted.
 *
 * createFirewall() guards the one page it is pointed at. A real agent opens
 * new tabs, follows popups and loads cross-origin iframes, and on a hosted
 * browser (Browserbase, Tilion, Steel, ...) you only get one WebSocket URL
 * for the whole browser. armBrowser() connects to that browser-level
 * endpoint, auto-attaches to every page, popup, iframe and worker (existing
 * and future), and arms the Fetch interceptor on each one before it is
 * allowed to run, so its very first request is already covered.
 *
 *   const fw = await armBrowser({ cdpUrl: "wss://host/session?token=..." });
 *   // point the agent at the same browser, run it
 *   console.log(fw.getSession().blockedRequests.length);
 *   await fw.close();
 */

import WebSocket from "ws";
import * as http from "http";
import * as https from "https";
import { RequestInterceptor } from "./interceptor";
import { DEFAULT_FIREWALL_CONFIG, type FirewallConfig } from "./types";
import type { CDPClient } from "./snapshot";

/** Target types whose network requests the Fetch domain can intercept. */
const GUARDED_TYPES = new Set(["page", "iframe", "worker", "shared_worker", "service_worker"]);

export interface BrowserFirewall {
  interceptor: RequestInterceptor;
  /** CDP client for each guarded target, keyed by targetId. */
  targets: Map<string, { type: string; url: string; cdp: CDPClient }>;
  getSession: RequestInterceptor["getSession"];
  close: () => Promise<void>;
}

/**
 * Turn whatever the user pasted into a browser-level WebSocket URL.
 *   9222                         -> http://127.0.0.1:9222/json/version
 *   http://host:9222             -> /json/version on that host
 *   ws://... or wss://...        -> used as is (query string and token kept)
 */
export async function resolveBrowserWsUrl(cdpUrl: string): Promise<string> {
  const raw = /^\d+$/.test(cdpUrl) ? `http://127.0.0.1:${cdpUrl}` : cdpUrl;
  if (/^wss?:\/\//i.test(raw)) return raw;
  if (!/^https?:\/\//i.test(raw)) throw new Error(`not a CDP URL: ${cdpUrl}`);
  const url = new URL(raw);
  url.pathname = "/json/version";
  const body = await getText(url.toString());
  const ws = JSON.parse(body).webSocketDebuggerUrl;
  if (!ws) throw new Error(`${url} has no webSocketDebuggerUrl`);
  return ws;
}

function getText(url: string): Promise<string> {
  const lib = url.startsWith("https") ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.get(url, { agent: false }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () =>
        res.statusCode && res.statusCode < 400 ? resolve(data) : reject(new Error(`${url} -> HTTP ${res.statusCode}`))
      );
    });
    req.on("error", reject);
    req.setTimeout(10_000, () => req.destroy(new Error(`timed out fetching ${url}`)));
  });
}

/** One WebSocket, many flat sessions. */
class Connection {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; method: string }>();
  private listeners = new Map<string, Set<(params: any) => void>>(); // key: `${sessionId}|${event}`

  private constructor(private ws: WebSocket) {
    ws.on("message", (data) => this.onMessage(JSON.parse(data.toString())));
    ws.on("close", () => {
      for (const p of this.pending.values()) p.reject(new Error(`connection closed during ${p.method}`));
      this.pending.clear();
    });
  }

  static open(url: string): Promise<Connection> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 256 * 1024 * 1024 });
      ws.once("open", () => resolve(new Connection(ws)));
      ws.once("error", reject);
    });
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    const id = this.nextId++;
    const msg: any = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify(msg), (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  on(sessionId: string, event: string, fn: (params: any) => void) {
    const key = `${sessionId}|${event}`;
    if (!this.listeners.has(key)) this.listeners.set(key, new Set());
    this.listeners.get(key)!.add(fn);
  }

  off(sessionId: string, event: string, fn: (params: any) => void) {
    this.listeners.get(`${sessionId}|${event}`)?.delete(fn);
  }

  /** A CDPClient bound to one session, so RequestInterceptor works unchanged. */
  client(sessionId: string): CDPClient {
    return {
      send: (method, params) => this.send(method, params ?? {}, sessionId),
      on: (event, fn) => this.on(sessionId, event, fn),
      off: (event, fn) => this.off(sessionId, event, fn),
    };
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      if (this.ws.readyState === WebSocket.CLOSED) return resolve();
      this.ws.once("close", () => resolve());
      this.ws.close();
    });
  }

  private onMessage(msg: any) {
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
      return;
    }
    const fns = this.listeners.get(`${msg.sessionId ?? ""}|${msg.method}`);
    if (fns) for (const fn of fns) fn(msg.params);
  }
}

/**
 * Connect to a browser-level CDP endpoint and guard every target in it.
 * Resolves once all targets that already exist are armed.
 */
export async function armBrowser(config: Partial<FirewallConfig> = {}): Promise<BrowserFirewall> {
  const cfg: FirewallConfig = { ...DEFAULT_FIREWALL_CONFIG, ...config };
  const conn = await Connection.open(await resolveBrowserWsUrl(cfg.cdpUrl));
  const interceptor = new RequestInterceptor(cfg);
  const targets: BrowserFirewall["targets"] = new Map();
  const log = (m: string) => cfg.verbose && console.log(`[Firewall] ${m}`);

  const autoAttach = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };

  const arming = new Set<string>(); // targetIds claimed, so a target is never armed twice

  const inflight = new Set<Promise<void>>();
  const onAttached = (event: any) => {
    const p = arm(event);
    inflight.add(p);
    return p.finally(() => inflight.delete(p));
  };

  const arm = async ({ sessionId, targetInfo, waitingForDebugger }: any) => {
    const cdp = conn.client(sessionId);
    const first = !arming.has(targetInfo.targetId);
    arming.add(targetInfo.targetId);
    try {
      if (GUARDED_TYPES.has(targetInfo.type) && first) {
        // Arm before the target runs, so its first request is already intercepted.
        await interceptor.attach(cdp, { pageDomains: targetInfo.type === "page" || targetInfo.type === "iframe" });
        targets.set(targetInfo.targetId, { type: targetInfo.type, url: targetInfo.url, cdp });
        log(`armed ${targetInfo.type} ${targetInfo.url || "(blank)"}`);
      }
      // Pages and iframes can spawn their own children (out-of-process iframes, workers).
      if (first && (targetInfo.type === "page" || targetInfo.type === "iframe")) {
        conn.on(sessionId, "Target.attachedToTarget", onAttached);
        await conn.send("Target.setAutoAttach", autoAttach, sessionId).catch(() => {});
      }
    } catch (err: any) {
      log(`could not arm ${targetInfo.type} ${targetInfo.url}: ${err.message}`);
    } finally {
      if (waitingForDebugger) await conn.send("Runtime.runIfWaitingForDebugger", {}, sessionId).catch(() => {});
    }
  };

  conn.on("", "Target.attachedToTarget", onAttached);
  conn.on("", "Target.detachedFromTarget", ({ targetId }: any) => {
    if (targetId) targets.delete(targetId);
  });

  // New targets: paused at birth until armed.
  await conn.send("Target.setAutoAttach", autoAttach);
  // Targets that already exist. Some Chrome builds don't auto-attach those, and
  // a page another client (the agent) already attached to still needs guarding.
  const { targetInfos } = await conn.send("Target.getTargets");
  await Promise.all(
    targetInfos
      .filter((t: any) => t.type === "page" && !arming.has(t.targetId))
      .map(async (t: any) => {
        const { sessionId } = await conn.send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
        await onAttached({ sessionId, targetInfo: t, waitingForDebugger: false });
      })
  );

  // Targets auto-attached while we were listing are still arming: wait for them.
  while (inflight.size) await Promise.all([...inflight]);

  log(`armed ${targets.size} existing target(s); new tabs, popups and iframes are armed as they open`);

  return {
    interceptor,
    targets,
    getSession: interceptor.getSession.bind(interceptor),
    close: () => conn.close(),
  };
}
