/**
 * CDP Fetch-domain request interceptor.
 * Sits between the agent and the network — every mutating request passes
 * through here before bytes leave the browser.
 */
import type { FirewallConfig, FirewallSession, AgentStep } from "./types";
import { type CDPClient } from "./snapshot";
export declare class RequestInterceptor {
    private config;
    private snapEngine;
    private session;
    private stepIndex;
    constructor(config: FirewallConfig);
    /**
     * Attach to a CDP client and enable request interception.
     * Must be called before the agent starts.
     */
    attach(cdp: CDPClient): Promise<void>;
    /**
     * Snapshot current browser state and start tracking the next agent step.
     * Call this BEFORE each agent tool call.
     */
    beginStep(cdp: CDPClient, stepType: AgentStep["type"], target?: string): Promise<string>;
    /**
     * Finalise the current step (call AFTER agent tool call returns).
     */
    endStep(cdp: CDPClient, snapshotBeforeId: string): Promise<void>;
    /**
     * Roll back to the snapshot taken before the last blocked step.
     */
    rollback(cdp: CDPClient, reason: string): Promise<void>;
    getSession(): FirewallSession;
    private handleRequest;
    private decide;
    private attachFormInterceptor;
}
