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
export * from "./types";
export { SnapshotEngine } from "./snapshot";
export { RequestInterceptor } from "./interceptor";
import { RequestInterceptor } from "./interceptor";
import { type FirewallConfig } from "./types";
import type { CDPClient } from "./snapshot";
export interface Firewall {
    interceptor: RequestInterceptor;
    cdp: CDPClient;
    beginStep: RequestInterceptor["beginStep"];
    endStep: RequestInterceptor["endStep"];
    rollback: RequestInterceptor["rollback"];
    getSession: RequestInterceptor["getSession"];
    close: () => Promise<void>;
}
/**
 * Connect to a running Chrome instance and arm the firewall.
 * Chrome must be launched with --remote-debugging-port=9222.
 */
export declare function createFirewall(config?: Partial<FirewallConfig>): Promise<Firewall>;
