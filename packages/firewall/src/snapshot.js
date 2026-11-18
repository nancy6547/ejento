"use strict";
/**
 * Browser state snapshot and rollback engine.
 * Captures cookies, localStorage, sessionStorage, IndexedDB before each
 * agent step and restores them atomically if a forbidden side effect fires.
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
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.SnapshotEngine = void 0;
const crypto = __importStar(require("crypto"));
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
class SnapshotEngine {
    constructor(maxSnapshots = 50, snapshotDir) {
        this.snapshots = new Map();
        this.snapshotOrder = [];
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
    async capture(cdpClient, stepIndex) {
        const id = crypto.randomUUID();
        const timestamp = Date.now();
        // Parallel capture for speed
        const [url, cookies, localStorage, sessionStorage, indexedDB, domHash] = await Promise.all([
            this.captureURL(cdpClient),
            this.captureCookies(cdpClient),
            this.captureLocalStorage(cdpClient),
            this.captureSessionStorage(cdpClient),
            this.captureIndexedDB(cdpClient),
            this.captureDOMHash(cdpClient),
        ]);
        const snapshot = {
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
    async restore(cdpClient, snapshotId) {
        const snap = this.snapshots.get(snapshotId);
        if (!snap) {
            throw new Error(`Snapshot ${snapshotId} not found`);
        }
        // 1. Navigate back to snapshot URL first (prevents origin mismatch)
        await cdpClient.send("Page.navigate", { url: snap.url });
        await cdpClient.send("Page.loadEventFired", {});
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
    get(id) {
        return this.snapshots.get(id);
    }
    getLatest() {
        if (this.snapshotOrder.length === 0)
            return undefined;
        return this.snapshots.get(this.snapshotOrder[this.snapshotOrder.length - 1]);
    }
    list() {
        return this.snapshotOrder.map((id) => this.snapshots.get(id));
    }
    // ── private helpers ──────────────────────────────────────────────────────
    store(snap) {
        // Evict oldest if over limit
        if (this.snapshotOrder.length >= this.maxSnapshots) {
            const oldest = this.snapshotOrder.shift();
            this.snapshots.delete(oldest);
            if (this.snapshotDir) {
                const p = path.join(this.snapshotDir, `${oldest}.json`);
                if (fs.existsSync(p))
                    fs.unlinkSync(p);
            }
        }
        this.snapshots.set(snap.id, snap);
        this.snapshotOrder.push(snap.id);
        if (this.snapshotDir) {
            fs.writeFileSync(path.join(this.snapshotDir, `${snap.id}.json`), JSON.stringify(snap, null, 2));
        }
    }
    async captureURL(cdp) {
        const { result } = await cdp.send("Runtime.evaluate", {
            expression: "window.location.href",
            returnByValue: true,
        });
        return result.value;
    }
    async captureCookies(cdp) {
        const { cookies } = await cdp.send("Network.getAllCookies");
        return cookies;
    }
    async captureLocalStorage(cdp) {
        const { result } = await cdp.send("Runtime.evaluate", {
            expression: `JSON.stringify(Object.fromEntries(Object.entries(localStorage)))`,
            returnByValue: true,
        });
        try {
            return { [await this.captureURL(cdp)]: JSON.parse(result.value) };
        }
        catch {
            return {};
        }
    }
    async captureSessionStorage(cdp) {
        const { result } = await cdp.send("Runtime.evaluate", {
            expression: `JSON.stringify(Object.fromEntries(Object.entries(sessionStorage)))`,
            returnByValue: true,
        });
        try {
            return { [await this.captureURL(cdp)]: JSON.parse(result.value) };
        }
        catch {
            return {};
        }
    }
    async captureIndexedDB(cdp) {
        // Use CDP IndexedDB domain to list databases and dump all records
        const snapshots = [];
        try {
            const { securityOrigin } = await cdp.send("Page.getOrigin", {});
            const { databaseNames } = await cdp.send("IndexedDB.requestDatabaseNames", { securityOrigin });
            for (const dbName of databaseNames) {
                const { databaseWithObjectStores } = await cdp.send("IndexedDB.requestDatabase", { securityOrigin, databaseName: dbName });
                const dbSnap = {
                    origin: securityOrigin,
                    databaseName: dbName,
                    objectStores: {},
                };
                for (const store of databaseWithObjectStores.objectStores) {
                    const records = [];
                    let hasMore = true;
                    let pageSize = 100;
                    let skipCount = 0;
                    while (hasMore) {
                        const { objectStoreDataEntries, hasMore: more } = await cdp.send("IndexedDB.requestData", {
                            securityOrigin,
                            databaseName: dbName,
                            objectStoreName: store.name,
                            indexName: "",
                            skipCount,
                            pageSize,
                        });
                        records.push(...objectStoreDataEntries);
                        hasMore = more;
                        skipCount += pageSize;
                    }
                    dbSnap.objectStores[store.name] = records;
                }
                snapshots.push(dbSnap);
            }
        }
        catch {
            // IndexedDB domain may not be enabled — skip gracefully
        }
        return snapshots;
    }
    async captureDOMHash(cdp) {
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
        return result.value;
    }
    async getContextIdForOrigin(_cdp, _origin) {
        // For single-origin pages this is unnecessary — return undefined for default context
        return undefined;
    }
    async restoreIndexedDB(cdp, dbSnap) {
        // Clear each store then re-insert via Runtime.evaluate injected script
        const script = `
      new Promise((resolve, reject) => {
        const req = indexedDB.open(${JSON.stringify(dbSnap.databaseName)});
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(${JSON.stringify(Object.keys(dbSnap.objectStores))}, 'readwrite');
          ${Object.entries(dbSnap.objectStores)
            .map(([storeName, records]) => `
            const store_${storeName.replace(/\W/g, "_")} = tx.objectStore(${JSON.stringify(storeName)});
            store_${storeName.replace(/\W/g, "_")}.clear();
            ${records.map((r) => `store_${storeName.replace(/\W/g, "_")}.put(${JSON.stringify(r.value?.value ?? r)});`).join("\n")}
          `)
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
exports.SnapshotEngine = SnapshotEngine;
//# sourceMappingURL=snapshot.js.map