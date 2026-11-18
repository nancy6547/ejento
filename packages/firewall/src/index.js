"use strict";
/**
 * @ejento/firewall
 * CDP side-effect firewall with state snapshot and rollback.
 *
 * Usage:
 *   import { createFirewall } from '@ejento/firewall';
 *   const fw = await createFirewall({ cdpUrl: 'ws://localhost:9222/json' });
 *   await fw.beginStep(cdp, 'click', '#buy-button');
 *   // ... run agent step ...
 *   await fw.endStep(cdp, snapId);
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
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.RequestInterceptor = exports.SnapshotEngine = void 0;
exports.createFirewall = createFirewall;
__exportStar(require("./types"), exports);
var snapshot_1 = require("./snapshot");
Object.defineProperty(exports, "SnapshotEngine", { enumerable: true, get: function () { return snapshot_1.SnapshotEngine; } });
var interceptor_1 = require("./interceptor");
Object.defineProperty(exports, "RequestInterceptor", { enumerable: true, get: function () { return interceptor_1.RequestInterceptor; } });
const chrome_remote_interface_1 = __importDefault(require("chrome-remote-interface"));
const interceptor_2 = require("./interceptor");
const types_1 = require("./types");
/**
 * Connect to a running Chrome instance and arm the firewall.
 * Chrome must be launched with --remote-debugging-port=9222.
 */
async function createFirewall(config = {}) {
    const cfg = { ...types_1.DEFAULT_FIREWALL_CONFIG, ...config };
    const client = await (0, chrome_remote_interface_1.default)({ target: cfg.cdpUrl });
    const interceptor = new interceptor_2.RequestInterceptor(cfg);
    await interceptor.attach(client);
    return {
        interceptor,
        cdp: client,
        beginStep: interceptor.beginStep.bind(interceptor),
        endStep: interceptor.endStep.bind(interceptor),
        rollback: interceptor.rollback.bind(interceptor),
        getSession: interceptor.getSession.bind(interceptor),
        close: () => client.close(),
    };
}
//# sourceMappingURL=index.js.map