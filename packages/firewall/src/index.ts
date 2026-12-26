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
export { fakeResponse, formatReport, classify } from "./shadow";
export { armBrowser, resolveBrowserWsUrl, type BrowserFirewall } from "./browser";

import CDP from "chrome-remote-interface";
import {
  RequestInterceptor,
} from "./interceptor";
import {
  DEFAULT_FIREWALL_CONFIG,
  type FirewallConfig,
} from "./types";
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
export async function createFirewall(
  config: Partial<FirewallConfig> = {}
): Promise<Firewall> {
  const cfg: FirewallConfig = { ...DEFAULT_FIREWALL_CONFIG, ...config };

  const client = await CDP({ target: cfg.cdpUrl });
  const interceptor = new RequestInterceptor(cfg);
  await interceptor.attach(client as unknown as CDPClient);

  return {
    interceptor,
    cdp: client as unknown as CDPClient,
    beginStep: interceptor.beginStep.bind(interceptor),
    endStep: interceptor.endStep.bind(interceptor),
    rollback: interceptor.rollback.bind(interceptor),
    getSession: interceptor.getSession.bind(interceptor),
    close: () => client.close(),
  };
}
