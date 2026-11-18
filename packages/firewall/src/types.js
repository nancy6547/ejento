"use strict";
/**
 * Core types for the CDP Side-Effect Firewall
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_FIREWALL_CONFIG = void 0;
exports.DEFAULT_FIREWALL_CONFIG = {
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
};
//# sourceMappingURL=types.js.map