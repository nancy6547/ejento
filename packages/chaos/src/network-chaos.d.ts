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
import type { CDPClient } from "../../firewall/src/snapshot";
export type FaultType = "rate-limit" | "latency" | "stall" | "stale-response" | "out-of-order" | "partial" | "dns-fail" | "corrupt-json";
export interface FaultRule {
    id: string;
    urlPattern: RegExp;
    fault: FaultType;
    probability: number;
    delayMs?: number;
    stallMs?: number;
    staleBody?: string;
    truncateAt?: number;
    active: boolean;
    triggerCount: number;
    maxTriggers?: number;
}
export interface FaultEvent {
    ruleId: string;
    fault: FaultType;
    url: string;
    requestId: string;
    timestamp: number;
    details?: Record<string, unknown>;
}
export declare class NetworkChaosEngine {
    private rules;
    private events;
    private outOfOrderBuffer;
    /**
     * Add a fault rule.
     */
    addRule(rule: Omit<FaultRule, "id" | "triggerCount" | "active">): string;
    removeRule(id: string): void;
    /**
     * Convenience: add the full chaos suite (all fault types) targeting
     * a URL pattern. Good for benchmark mode.
     */
    addFullChaos(urlPattern: RegExp, probability?: number): string[];
    /**
     * Attach chaos to a CDP client on the response side.
     * Pass in a Fetch domain that is already enabled (the firewall does this).
     */
    attachResponseInterceptor(cdp: CDPClient): Promise<void>;
    getEvents(): FaultEvent[];
    getRules(): FaultRule[];
    private handleResponse;
    private injectRateLimit;
    private injectLatency;
    private injectStall;
    private injectStaleResponse;
    private bufferOutOfOrder;
    private injectPartial;
    private injectNetworkError;
    private injectCorruptJSON;
}
