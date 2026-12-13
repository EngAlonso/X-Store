type CacheRecord = {
  key: string;
  userId: string;
  cachedAt: number;
  value: unknown;
};

const DB_NAME = "xstore-online-offline";
const DB_VERSION = 2;
const CACHE_STORE = "api-cache";
const META_STORE = "meta";
const OUTBOX_STORE = "outbox";
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;

let databasePromise: Promise<IDBDatabase | null> | null = null;

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(CACHE_STORE)) {
        database.createObjectStore(CACHE_STORE, { keyPath: "key" });
      }
      if (!database.objectStoreNames.contains(META_STORE)) {
        database.createObjectStore(META_STORE, { keyPath: "key" });
      }
      if (!database.objectStoreNames.contains(OUTBOX_STORE)) {
        database.createObjectStore(OUTBOX_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => {
      if (typeof navigator !== "undefined" && navigator.storage?.persist) {
        void navigator.storage.persist().catch(() => false);
      }
      resolve(request.result);
    };
    request.onerror = () => resolve(null);
    request.onblocked = () => undefined;
  });

  return databasePromise;
}

function isSessionPayload(value: unknown): value is { id: string } {
  return Boolean(value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string");
}

function cacheKey(userId: string, url: string): string {
  return userId + ":" + url;
}

async function readRecord(key: string): Promise<CacheRecord | null> {
  const database = await openDatabase();
  if (!database) return null;
  return new Promise((resolve) => {
    const request = database.transaction(CACHE_STORE, "readonly").objectStore(CACHE_STORE).get(key);
    request.onsuccess = () => resolve((request.result as CacheRecord | undefined) ?? null);
    request.onerror = () => resolve(null);
  });
}

async function readActiveUserId(): Promise<string | null> {
  const database = await openDatabase();
  if (!database) return null;
  return new Promise((resolve) => {
    const request = database.transaction(META_STORE, "readonly").objectStore(META_STORE).get("active-user");
    request.onsuccess = () => {
      const value = request.result as { value?: unknown } | undefined;
      resolve(typeof value?.value === "string" ? value.value : null);
    };
    request.onerror = () => resolve(null);
  });
}

async function writeRecord(record: CacheRecord): Promise<void> {
  const database = await openDatabase();
  if (!database) return;
  await new Promise<void>((resolve) => {
    const transaction = database.transaction(CACHE_STORE, "readwrite");
    transaction.objectStore(CACHE_STORE).put(record);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
}

async function writeActiveUserId(userId: string | null): Promise<void> {
  const database = await openDatabase();
  if (!database) return;
  await new Promise<void>((resolve) => {
    const transaction = database.transaction(META_STORE, "readwrite");
    const store = transaction.objectStore(META_STORE);
    if (userId) store.put({ key: "active-user", value: userId });
    else store.delete("active-user");
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
}

export async function cacheXStoreApiResponse(url: string, value: unknown, isSession = false): Promise<void> {
  if (!isSession || !isSessionPayload(value)) {
    const userId = await readActiveUserId();
    if (!userId) return;
    await writeRecord({ key: cacheKey(userId, url), userId, cachedAt: Date.now(), value });
    return;
  }

  const sessionKey = cacheKey(value.id, "/api/xstore/session");
  const previousSession = await readRecord(sessionKey);
  if (previousSession && isSessionPayload(previousSession.value)) {
    const previous = previousSession.value as Record<string, unknown>;
    const current = value as Record<string, unknown>;
    const authorizationChanged =
      previous.tenantId !== current.tenantId ||
      previous.role !== current.role ||
      previous.storeType !== current.storeType ||
      JSON.stringify(previous.permissions ?? []) !== JSON.stringify(current.permissions ?? []);
    if (authorizationChanged) {
      const database = await openDatabase();
      if (database) {
        await new Promise<void>((resolve) => {
          const transaction = database.transaction(CACHE_STORE, "readwrite");
          const store = transaction.objectStore(CACHE_STORE);
          const request = store.openCursor();
          request.onsuccess = () => {
            const cursor = request.result;
            if (!cursor) return;
            const record = cursor.value as CacheRecord;
            if (record.userId === value.id && record.key !== sessionKey) cursor.delete();
            cursor.continue();
          };
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => resolve();
          transaction.onabort = () => resolve();
        });
      }
    }
  }
  await writeActiveUserId(value.id);
  await writeRecord({
    key: sessionKey,
    userId: value.id,
    cachedAt: Date.now(),
    value,
  });
}

export async function getCachedXStoreApiResponse<T>(url: string): Promise<T | null> {
  const userId = await readActiveUserId();
  if (!userId) return null;
  const record = await readRecord(cacheKey(userId, url));
  if (!record || record.userId !== userId || record.value === undefined) return null;
  if (Date.now() - record.cachedAt > SESSION_TTL_MS) return null;
  return record.value as T;
}

export async function clearCachedXStoreSession(): Promise<void> {
  const userId = await readActiveUserId();
  await writeActiveUserId(null);
  if (!userId) return;
  const database = await openDatabase();
  if (!database) return;
  await new Promise<void>((resolve) => {
    const transaction = database.transaction(CACHE_STORE, "readwrite");
    const store = transaction.objectStore(CACHE_STORE);
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if ((cursor.value as CacheRecord).userId === userId) cursor.delete();
      cursor.continue();
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
}


export type XStoreOfflineOperation = {
  id: string;
  userId: string;
  url: string;
  method: "POST" | "PATCH";
  body: string;
  createdAt: number;
  sequence?: number;
  attempts: number;
  status: "pending" | "blocked";
  lastError: string | null;
};

function methodQueueablePath(path: string): boolean {
  return path === "/api/xstore/sales" ||
    path === "/api/xstore/poultry/farm/entries" ||
    path === "/api/xstore/poultry/customers" ||
    /^\/api\/xstore\/poultry\/customers\/[0-9a-f-]+\/?$/i.test(path) ||
    /^\/api\/xstore\/poultry\/customers\/[0-9a-f-]+\/(?:invoices|payments|manual-debt)$/i.test(path);
}

function isQueueableXStoreUrl(url: string): boolean {
  try {
    const parsed = new URL(url, typeof location !== "undefined" ? location.origin : "http://localhost");
    if (typeof location !== "undefined" && parsed.origin !== location.origin) return false;
    return methodQueueablePath(parsed.pathname);
  } catch {
    return false;
  }
}

async function nextOutboxSequence(): Promise<number> {
  const database = await openDatabase();
  if (!database) throw new Error("التخزين المحلي غير متاح على هذا الجهاز.");
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(META_STORE, "readwrite");
    const store = transaction.objectStore(META_STORE);
    const request = store.get("outbox-sequence");
    let sequence = 1;
    request.onsuccess = () => {
      const current = Number((request.result as { value?: unknown } | undefined)?.value || 0);
      sequence = Math.max(current + 1, Date.now() + 1000);
      store.put({ key: "outbox-sequence", value: sequence });
    };
    request.onerror = () => reject(request.error ?? new Error("تعذر ترتيب العمليات المحفوظة."));
    transaction.oncomplete = () => resolve(sequence);
    transaction.onerror = () => reject(transaction.error ?? new Error("تعذر ترتيب العمليات المحفوظة."));
  });
}

async function readAllOutbox(): Promise<XStoreOfflineOperation[]> {
  const database = await openDatabase();
  if (!database) return [];
  return new Promise((resolve) => {
    const request = database.transaction(OUTBOX_STORE, "readonly").objectStore(OUTBOX_STORE).getAll();
    request.onsuccess = () => resolve((request.result as XStoreOfflineOperation[] | undefined) ?? []);
    request.onerror = () => resolve([]);
  });
}

async function writeOutboxOperation(operation: XStoreOfflineOperation): Promise<void> {
  const database = await openDatabase();
  if (!database) throw new Error("التخزين المحلي غير متاح على هذا الجهاز.");
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(OUTBOX_STORE, "readwrite");
    transaction.objectStore(OUTBOX_STORE).put(operation);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("تعذر حفظ العملية محليًا."));
    transaction.onabort = () => reject(transaction.error ?? new Error("تم إلغاء حفظ العملية محليًا."));
  });
}

async function deleteOutboxOperation(id: string): Promise<void> {
  const database = await openDatabase();
  if (!database) return;
  await new Promise<void>((resolve) => {
    const transaction = database.transaction(OUTBOX_STORE, "readwrite");
    transaction.objectStore(OUTBOX_STORE).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
}

export async function queueXStoreOfflineOperation(url: string, body: unknown, operationId?: string, method: "POST" | "PATCH" = "POST"): Promise<string> {
  if (!isQueueableXStoreUrl(url)) throw new Error("هذه العملية غير مفعّلة للحفظ دون اتصال.");
  const userId = await readActiveUserId();
  if (!userId) throw new Error("افتح النظام بالإنترنت مرة واحدة قبل استخدامه دون اتصال.");
  if (!operationId && (typeof crypto === "undefined" || typeof crypto.randomUUID !== "function")) {
    throw new Error("هذا المتصفح لا يدعم إنشاء معرّفات آمنة للعمليات.");
  }
  const id = operationId || crypto.randomUUID();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error("معرّف العملية غير صالح.");
  }
  const sequence = await nextOutboxSequence();
  await writeOutboxOperation({
    id,
    userId,
    url,
    method,
    body: JSON.stringify(body),
    createdAt: Date.now(),
    sequence,
    attempts: 0,
    status: "pending",
    lastError: null,
  });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("xstore:offline-queue-added"));
    window.dispatchEvent(new CustomEvent("xstore:offline-queue-updated"));
  }
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    void navigator.serviceWorker.ready.then(registration => {
      const syncManager = (registration as ServiceWorkerRegistration & { sync?: { register: (tag: string) => Promise<void> } }).sync;
      return syncManager?.register("xstore-offline-sync");
    }).catch(() => undefined);
  }
  return id;
}

export async function getXStoreOfflineQueueSummary(): Promise<{ pending: number; blocked: number }> {
  const userId = await readActiveUserId();
  if (!userId) return { pending: 0, blocked: 0 };
  const operations = (await readAllOutbox()).filter((operation) => operation.userId === userId);
  return {
    pending: operations.filter((operation) => operation.status === "pending").length,
    blocked: operations.filter((operation) => operation.status === "blocked").length,
  };
}

export async function flushXStoreOfflineQueue(): Promise<{ synced: number; pending: number; blocked: number }> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return getXStoreOfflineQueueSummary().then((summary) => ({ synced: 0, ...summary }));
  }
  const userId = await readActiveUserId();
  if (!userId) return { synced: 0, pending: 0, blocked: 0 };
  const operations = (await readAllOutbox())
    .filter((operation) => operation.userId === userId && operation.status === "pending")
    .sort((left, right) => (left.sequence ?? left.createdAt) - (right.sequence ?? right.createdAt));
  let synced = 0;

  for (const operation of operations) {
    try {
      const response = await fetch(operation.url, {
        method: operation.method,
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": operation.id,
        },
        body: operation.body,
      });
      if (response.ok) {
        await deleteOutboxOperation(operation.id);
        synced += 1;
        continue;
      }

      const payload = await response.json().catch(() => ({})) as { error?: unknown };
      const message = typeof payload.error === "string" ? payload.error : "تعذرت مزامنة العملية.";
      const blocked = response.status >= 400 && response.status < 500 && response.status !== 401;
      await writeOutboxOperation({
        ...operation,
        attempts: operation.attempts + 1,
        status: blocked ? "blocked" : "pending",
        lastError: message,
      });
      if (response.status === 401 || response.status === 403 || response.status >= 500) break;
    } catch {
      await writeOutboxOperation({
        ...operation,
        attempts: operation.attempts + 1,
        status: "pending",
        lastError: "انقطع الاتصال أثناء المزامنة.",
      });
      break;
    }
  }

  const summary = await getXStoreOfflineQueueSummary();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("xstore:offline-queue-updated"));
    if (synced > 0) window.dispatchEvent(new CustomEvent("xstore:offline-queue-synced", { detail: { synced } }));
  }
  return { synced, ...summary };
}


export async function updateCachedXStoreApiResponses(
  urlPrefix: string,
  update: (value: unknown, url?: string) => unknown,
): Promise<void> {
  const userId = await readActiveUserId();
  if (!userId) return;
  const database = await openDatabase();
  if (!database) return;
  const keyPrefix = cacheKey(userId, urlPrefix);
  await new Promise<void>((resolve) => {
    const transaction = database.transaction(CACHE_STORE, "readwrite");
    const store = transaction.objectStore(CACHE_STORE);
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const record = cursor.value as CacheRecord;
      const matchesKey = urlPrefix.endsWith("?") || urlPrefix.endsWith("/")
        ? record.key.startsWith(keyPrefix)
        : record.key === keyPrefix || record.key.startsWith(keyPrefix + "?");
      if (record.userId === userId && matchesKey) {
        cursor.update({ ...record, cachedAt: Date.now(), value: update(record.value, record.key.slice(userId.length + 1)) });
      }
      cursor.continue();
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
}


export async function retryBlockedXStoreOfflineQueue(): Promise<void> {
  const userId = await readActiveUserId();
  if (!userId) return;
  const operations = (await readAllOutbox()).filter(operation => operation.userId === userId && operation.status === "blocked");
  for (const operation of operations) {
    await writeOutboxOperation({ ...operation, status: "pending", lastError: null });
  }
  if (operations.length > 0 && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("xstore:offline-queue-added"));
    window.dispatchEvent(new CustomEvent("xstore:offline-queue-updated"));
  }
}
