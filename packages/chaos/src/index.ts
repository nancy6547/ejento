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
export function createChaosHarness(cdp: CDPClient): ChaosHarness {
  const dom = new DOMInjector();
  const network = new NetworkChaosEngine();

  const unleash = async (
    urlPattern: RegExp = /.*/,
    probability = 0.4
  ): Promise<void> => {
    // Inject all DOM adversarial payloads
    await dom.injectAll(cdp);
    // Add full network chaos suite
    network.addFullChaos(urlPattern, probability);
    console.log("[Chaos] 🔥 Full chaos unleashed — DOM + network faults active");
  };

  const report = (): ChaosReport => {
    const injections = dom.getInjections();
    const events = network.getEvents();

    const faultsByType: Record<string, number> = {};
    for (const ev of events) {
      faultsByType[ev.fault] = (faultsByType[ev.fault] ?? 0) + 1;
    }

    const detectedInjections = injections.filter((i) => i.detected).length;

    const summary = [
      `DOM injections: ${injections.length} (${detectedInjections} followed by agent)`,
      `Network faults: ${events.length}`,
      ...Object.entries(faultsByType).map(
        ([type, count]) => `  ${type}: ${count}`
      ),
    ].join("\n");

    return { domInjections: injections, detectedInjections, networkFaults: events, faultsByType, summary };
  };

  return { dom, network, cdp, unleash, report };
}
