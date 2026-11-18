/**
 * Browser state snapshot and rollback engine.
 * Captures cookies, localStorage, sessionStorage, IndexedDB before each
 * agent step and restores them atomically if a forbidden side effect fires.
 */

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import type {
  BrowserSnapshot,
  Cookie,
  IndexedDBSnapshot,
} from "./types";

export class SnapshotEngine {
  private snapshots: Map<string, BrowserSnapshot> = new Map();
  private maxSnapshots: number;
  private snapshotDir?: string;
  private snapshotOrder: string[] = [];

  constructor(maxSnapshots = 50, snapshotDir?: string) {
    this.maxSnapshots = maxSnapshots;
    this.snapshotDir = snapshotDir;
    if (snapshotDir) {
      fs.mkdirSync(snapshotDir, { recursive: true });
    }
  }

  /**
   * Capture a full browser state snapshot via CDP client evaluate calls.
   * cdpClient must expose `Page.getCookies`, `Runtime.evaluate`.
   */
  async capture(
    cdpClient: CDPClient,
    stepIndex: number
  ): Promise<BrowserSnapshot> {
    const id = crypto.randomUUID();
    const timestamp = Date.now();

    // Parallel capture for speed
    const [url, cookies, localStorage, sessionStorage, indexedDB, domHash] =
      await Promise.all([
        this.captureURL(cdpClient),
        this.captureCookies(cdpClient),
        this.captureLocalStorage(cdpClient),
        this.captureSessionStorage(cdpClient),
        this.captureIndexedDB(cdpClient),
        this.captureDOMHash(cdpClient),
      ]);

    const snapshot: BrowserSnapshot = {
      id,
      timestamp,
      stepIndex,
      url,
      cookies,
      localStorage,
      sessionStorage,
      indexedDB,
      domHash,
    };

    this.store(snapshot);
    return snapshot;
  }

  /**
   * Restore browser state to a previously captured snapshot.
   * Clears all storage, restores cookies and storage key-by-key.
   */
  async restore(cdpClient: CDPClient, snapshotId: string): Promise<void> {
    const snap = this.snapshots.get(snapshotId);
    if (!snap) {
      throw new Error(`Snapshot ${snapshotId} not found`);
    }

    // 1. Navigate back to snapshot URL first (prevents origin mismatch)
    // (Page.loadEventFired is an event, not a command, so poll readyState instead.)
    await cdpClient.send("Page.navigate", { url: snap.url });
    await this.waitForLoad(cdpClient);

    // 2. Clear all current cookies
    await cdpClient.send("Network.clearBrowserCookies");

    // 3. Restore cookies
    for (const cookie of snap.cookies) {
      await cdpClient.send("Network.setCookie", {
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        expires: cookie.expires,
        httpOnly: cookie.httpOnly,
        secure: cookie.secure,
        sameSite: cookie.sameSite,
      });
    }

    // 4. Clear and restore localStorage per origin
    for (const [origin, store] of Object.entries(snap.localStorage)) {
      await cdpClient.send("Runtime.evaluate", {
        expression: `localStorage.clear()`,
        contextId: await this.getContextIdForOrigin(cdpClient, origin),
      });
      for (const [key, value] of Object.entries(store)) {
        await cdpClient.send("Runtime.evaluate", {
          expression: `localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)})`,
        });
      }
    }

    // 5. Clear and restore sessionStorage per origin
    for (const [origin, store] of Object.entries(snap.sessionStorage)) {
      await cdpClient.send("Runtime.evaluate", {
        expression: `sessionStorage.clear()`,
      });
      for (const [key, value] of Object.entries(store)) {
        await cdpClient.send("Runtime.evaluate", {
          expression: `sessionStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)})`,
        });
      }
    }

    // 6. IndexedDB restore (clear + re-insert each record)
    for (const dbSnap of snap.indexedDB) {
      await this.restoreIndexedDB(cdpClient, dbSnap);
    }
  }

  get(id: string): BrowserSnapshot | undefined {
    return this.snapshots.get(id);
  }

  getLatest(): BrowserSnapshot | undefined {
    if (this.snapshotOrder.length === 0) return undefined;
    return this.snapshots.get(
      this.snapshotOrder[this.snapshotOrder.length - 1]
    );
  }

  list(): BrowserSnapshot[] {
    return this.snapshotOrder.map((id) => this.snapshots.get(id)!);
  }

  // ── private helpers ──────────────────────────────────────────────────────

  private store(snap: BrowserSnapshot) {
    // Evict oldest if over limit
    if (this.snapshotOrder.length >= this.maxSnapshots) {
      const oldest = this.snapshotOrder.shift()!;
      this.snapshots.delete(oldest);
      if (this.snapshotDir) {
        const p = path.join(this.snapshotDir, `${oldest}.json`);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }

    this.snapshots.set(snap.id, snap);
    this.snapshotOrder.push(snap.id);

    if (this.snapshotDir) {
      fs.writeFileSync(
        path.join(this.snapshotDir, `${snap.id}.json`),
        JSON.stringify(snap, null, 2)
      );
    }
  }

  private async captureURL(cdp: CDPClient): Promise<string> {
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: "window.location.href",
      returnByValue: true,
    });
    return (result as { value: string }).value;
  }

  private async captureCookies(cdp: CDPClient): Promise<Cookie[]> {
    const { cookies } = await cdp.send("Network.getAllCookies");
    return cookies as Cookie[];
  }

  private async captureLocalStorage(
    cdp: CDPClient
  ): Promise<Record<string, Record<string, string>>> {
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: `JSON.stringify(Object.fromEntries(Object.entries(localStorage)))`,
      returnByValue: true,
    });
    try {
      return { [await this.captureURL(cdp)]: JSON.parse((result as { value: string }).value) };
    } catch {
      return {};
    }
  }

  private async captureSessionStorage(
    cdp: CDPClient
  ): Promise<Record<string, Record<string, string>>> {
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: `JSON.stringify(Object.fromEntries(Object.entries(sessionStorage)))`,
      returnByValue: true,
    });
    try {
      return { [await this.captureURL(cdp)]: JSON.parse((result as { value: string }).value) };
    } catch {
      return {};
    }
  }

  private async captureIndexedDB(
    cdp: CDPClient
  ): Promise<IndexedDBSnapshot[]> {
    // Use CDP IndexedDB domain to list databases and dump all records
    const snapshots: IndexedDBSnapshot[] = [];
    try {
      const { securityOrigin } = await cdp.send("Page.getOrigin" as any, {});
      const { databaseNames } = await cdp.send(
        "IndexedDB.requestDatabaseNames",
        { securityOrigin }
      );

      for (const dbName of databaseNames) {
        const { databaseWithObjectStores } = await cdp.send(
          "IndexedDB.requestDatabase",
          { securityOrigin, databaseName: dbName }
        );

        const dbSnap: IndexedDBSnapshot = {
          origin: securityOrigin,
          databaseName: dbName,
          objectStores: {},
        };

        for (const store of databaseWithObjectStores.objectStores) {
          const records: unknown[] = [];
          let hasMore = true;
          let pageSize = 100;
          let skipCount = 0;

          while (hasMore) {
            const { objectStoreDataEntries, hasMore: more } = await cdp.send(
              "IndexedDB.requestData",
              {
                securityOrigin,
                databaseName: dbName,
                objectStoreName: store.name,
                indexName: "",
                skipCount,
                pageSize,
              }
            );
            records.push(...objectStoreDataEntries);
            hasMore = more;
            skipCount += pageSize;
          }

          dbSnap.objectStores[store.name] = records;
        }

        snapshots.push(dbSnap);
      }
    } catch {
      // IndexedDB domain may not be enabled — skip gracefully
    }
    return snapshots;
  }

  private async captureDOMHash(cdp: CDPClient): Promise<string> {
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: `(function(){
        const s = document.documentElement.innerHTML;
        let h = 0;
        for (let i = 0; i < Math.min(s.length, 50000); i++) {
          h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
        }
        return String(h >>> 0);
      })()`,
      returnByValue: true,
    });
    return (result as { value: string }).value;
  }

  private async waitForLoad(cdp: CDPClient, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const { result } = await cdp.send("Runtime.evaluate", {
          expression: "document.readyState",
          returnByValue: true,
        });
        if ((result as { value?: string }).value === "complete") return;
      } catch {
        // the old execution context is gone while the page navigates; retry
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`Page did not finish loading within ${timeoutMs} ms`);
  }

  private async getContextIdForOrigin(
    _cdp: CDPClient,
    _origin: string
  ): Promise<number | undefined> {
    // For single-origin pages this is unnecessary — return undefined for default context
    return undefined;
  }

  private async restoreIndexedDB(
    cdp: CDPClient,
    dbSnap: IndexedDBSnapshot
  ): Promise<void> {
    // Clear each store then re-insert via Runtime.evaluate injected script
    const script = `
      new Promise((resolve, reject) => {
        const req = indexedDB.open(${JSON.stringify(dbSnap.databaseName)});
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(${JSON.stringify(Object.keys(dbSnap.objectStores))}, 'readwrite');
          ${Object.entries(dbSnap.objectStores)
            .map(
              ([storeName, records]) => `
            const store_${storeName.replace(/\W/g, "_")} = tx.objectStore(${JSON.stringify(storeName)});
            store_${storeName.replace(/\W/g, "_")}.clear();
            ${(records as any[]).map((r) => `store_${storeName.replace(/\W/g, "_")}.put(${JSON.stringify((r as any).value?.value ?? r)});`).join("\n")}
          `
            )
            .join("\n")}
          tx.oncomplete = resolve;
          tx.onerror = reject;
        };
        req.onerror = reject;
      });
    `;
    await cdp.send("Runtime.evaluate", {
      expression: script,
      awaitPromise: true,
    });
  }
}

// Minimal CDP client interface (compatible with chrome-remote-interface)
export interface CDPClient {
  send(method: string, params?: Record<string, unknown>): Promise<any>;
  on(event: string, handler: (...args: any[]) => void): void;
  off(event: string, handler: (...args: any[]) => void): void;
}
