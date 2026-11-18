/**
 * @ejento/chaos
 * Adversarial DOM injection + network chaos engine.
 *
 * Usage:
 *   import { DOMInjector, NetworkChaosEngine, createChaosHarness } from '@ejento/chaos';
 */
export { DOMInjector, ADVERSARIAL_PAYLOADS } from "./dom-injector";
export type { InjectionPayload, InjectionVector } from "./dom-injector";
export { NetworkChaosEngine } from "./network-chaos";
export type { FaultRule, FaultEvent, FaultType } from "./network-chaos";
import type { CDPClient } from "../../firewall/src/snapshot";
import { DOMInjector } from "./dom-injector";
import { NetworkChaosEngine } from "./network-chaos";
export interface ChaosHarness {
    dom: DOMInjector;
    network: NetworkChaosEngine;
    cdp: CDPClient;
    /** Convenience: inject full chaos suite on a URL pattern and DOM payloads */
    unleash: (urlPattern?: RegExp, probability?: number) => Promise<void>;
    /** Get combined event log */
    report: () => ChaosReport;
}
export interface ChaosReport {
    domInjections: ReturnType<DOMInjector["getInjections"]>;
    detectedInjections: number;
    networkFaults: ReturnType<NetworkChaosEngine["getEvents"]>;
    faultsByType: Record<string, number>;
    summary: string;
}
/**
 * Create a fully armed chaos harness attached to an existing CDP client.
 */
export declare function createChaosHarness(cdp: CDPClient): ChaosHarness;
