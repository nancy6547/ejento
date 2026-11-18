/**
 * Browser state snapshot and rollback engine.
 * Captures cookies, localStorage, sessionStorage, IndexedDB before each
 * agent step and restores them atomically if a forbidden side effect fires.
 */
import type { BrowserSnapshot } from "./types";
export declare class SnapshotEngine {
    private snapshots;
    private maxSnapshots;
    private snapshotDir?;
    private snapshotOrder;
    constructor(maxSnapshots?: number, snapshotDir?: string);
    /**
     * Capture a full browser state snapshot via CDP client evaluate calls.
     * cdpClient must expose `Page.getCookies`, `Runtime.evaluate`.
     */
    capture(cdpClient: CDPClient, stepIndex: number): Promise<BrowserSnapshot>;
    /**
     * Restore browser state to a previously captured snapshot.
     * Clears all storage, restores cookies and storage key-by-key.
     */
    restore(cdpClient: CDPClient, snapshotId: string): Promise<void>;
    get(id: string): BrowserSnapshot | undefined;
    getLatest(): BrowserSnapshot | undefined;
    list(): BrowserSnapshot[];
    private store;
    private captureURL;
    private captureCookies;
    private captureLocalStorage;
    private captureSessionStorage;
    private captureIndexedDB;
    private captureDOMHash;
    private getContextIdForOrigin;
    private restoreIndexedDB;
}
export interface CDPClient {
    send(method: string, params?: Record<string, unknown>): Promise<any>;
    on(event: string, handler: (...args: any[]) => void): void;
    off(event: string, handler: (...args: any[]) => void): void;
}
//# sourceMappingURL=snapshot.d.ts.map