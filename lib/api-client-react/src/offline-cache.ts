type CacheRecord = {
  key: string;
  userId: string;
  cachedAt: number;
  value: unknown;
};

const DB_NAME = "xstore-online-offline";
const DB_VERSION = 1;
const CACHE_STORE = "api-cache";
const META_STORE = "meta";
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
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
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

  await writeActiveUserId(value.id);
  await writeRecord({
    key: cacheKey(value.id, "/api/xstore/session"),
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
