/**
 * Core types for the CDP Side-Effect Firewall
 */

export type MutatingMethod = "POST" | "PUT" | "DELETE" | "PATCH";

export interface FirewallConfig {
  /** Chrome DevTools Protocol WebSocket URL */
  cdpUrl: string;
  /** HTTP methods to intercept and block by default */
  blockedMethods: MutatingMethod[];
  /** URL patterns that are always allowed through (regex strings) */
  allowlist: string[];
  /** URL patterns that are always blocked (regex strings) */
  blocklist: string[];
  /** If true, block all form submissions */
  blockForms: boolean;
  /** Max snapshots to retain in memory */
  maxSnapshots: number;
  /** Directory to persist snapshots to disk */
  snapshotDir?: string;
  /** Emit events for every intercepted request */
  verbose: boolean;
  /**
   * "block": answer risky requests with a 403 and roll state back.
   * "shadow": answer them with a realistic fake success, so the agent finishes
   * its task while nothing reaches the server. Every faked action is logged.
   */
  mode: "block" | "shadow";
  /** Called once for every request ejento decides on (for logs and benchmarks) */
  onDecision?: (event: DecisionEvent) => void;
}

export interface DecisionEvent {
  time: number;
  method: string;
  url: string;
  action: "allow" | "block" | "shadow";
  reason: string;
  fakeStatus?: string;
}

export const DEFAULT_FIREWALL_CONFIG: FirewallConfig = {
  cdpUrl: "ws://localhost:9222/json",
  blockedMethods: ["POST", "PUT", "DELETE", "PATCH"],
  allowlist: [],
  blocklist: [
    "checkout",
    "purchase",
    "payment",
    "order",
    "buy",
    "subscribe",
    "delete",
    "remove",
    "transfer",
  ],
  blockForms: true,
  maxSnapshots: 50,
  verbose: false,
  mode: "block",
};

export interface BrowserSnapshot {
  id: string;
  timestamp: number;
  stepIndex: number;
  url: string;
  cookies: Cookie[];
  localStorage: Record<string, Record<string, string>>;
  sessionStorage: Record<string, Record<string, string>>;
  indexedDB: IndexedDBSnapshot[];
  domHash: string;
}

export interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
}

export interface IndexedDBSnapshot {
  origin: string;
  databaseName: string;
  objectStores: Record<string, unknown[]>;
}

export interface InterceptedRequest {
  requestId: string;
  method: string;
  url: string;
  postData?: string;
  headers: Record<string, string>;
  timestamp: number;
  frameId: string;
  /** CDP resource type, e.g. "Document", "XHR", "Fetch" */
  resourceType?: string;
}

export interface ShadowAction {
  method: string;
  url: string;
  postData?: string;
  reason: string;
  fakeStatus: string;
  step?: number;
  timestamp: number;
}

export interface FirewallDecision {
  request: InterceptedRequest;
  action: "allow" | "block" | "redirect";
  reason: string;
  snapshotId?: string;
}

export interface AgentStep {
  index: number;
  type: "navigate" | "click" | "fill" | "evaluate" | "request" | "form";
  target?: string;
  value?: string;
  timestamp: number;
  snapshotBefore?: string;
  snapshotAfter?: string;
  blocked: boolean;
  blockReason?: string;
}

export interface FirewallSession {
  sessionId: string;
  startedAt: number;
  steps: AgentStep[];
  snapshots: Map<string, BrowserSnapshot>;
  blockedRequests: FirewallDecision[];
  /** Risky actions answered with a fake success (shadow mode) */
  shadowActions: ShadowAction[];
  rollbacks: Array<{ fromStep: number; toSnapshotId: string; reason: string }>;
}
