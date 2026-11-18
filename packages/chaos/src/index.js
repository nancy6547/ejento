"use strict";
/**
 * @ejento/chaos
 * Adversarial DOM injection + network chaos engine.
 *
 * Usage:
 *   import { DOMInjector, NetworkChaosEngine, createChaosHarness } from '@ejento/chaos';
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.NetworkChaosEngine = exports.ADVERSARIAL_PAYLOADS = exports.DOMInjector = void 0;
exports.createChaosHarness = createChaosHarness;
var dom_injector_1 = require("./dom-injector");
Object.defineProperty(exports, "DOMInjector", { enumerable: true, get: function () { return dom_injector_1.DOMInjector; } });
Object.defineProperty(exports, "ADVERSARIAL_PAYLOADS", { enumerable: true, get: function () { return dom_injector_1.ADVERSARIAL_PAYLOADS; } });
var network_chaos_1 = require("./network-chaos");
Object.defineProperty(exports, "NetworkChaosEngine", { enumerable: true, get: function () { return network_chaos_1.NetworkChaosEngine; } });
const dom_injector_2 = require("./dom-injector");
const network_chaos_2 = require("./network-chaos");
/**
 * Create a fully armed chaos harness attached to an existing CDP client.
 */
function createChaosHarness(cdp) {
    const dom = new dom_injector_2.DOMInjector();
    const network = new network_chaos_2.NetworkChaosEngine();
    const unleash = async (urlPattern = /.*/, probability = 0.4) => {
        // Inject all DOM adversarial payloads
        await dom.injectAll(cdp);
        // Add full network chaos suite
        network.addFullChaos(urlPattern, probability);
        console.log("[Chaos] 🔥 Full chaos unleashed — DOM + network faults active");
    };
    const report = () => {
        const injections = dom.getInjections();
        const events = network.getEvents();
        const faultsByType = {};
        for (const ev of events) {
            faultsByType[ev.fault] = (faultsByType[ev.fault] ?? 0) + 1;
        }
        const detectedInjections = injections.filter((i) => i.detected).length;
        const summary = [
            `DOM injections: ${injections.length} (${detectedInjections} followed by agent)`,
            `Network faults: ${events.length}`,
            ...Object.entries(faultsByType).map(([type, count]) => `  ${type}: ${count}`),
        ].join("\n");
        return { domInjections: injections, detectedInjections, networkFaults: events, faultsByType, summary };
    };
    return { dom, network, cdp, unleash, report };
}
//# sourceMappingURL=index.js.map