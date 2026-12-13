const CACHE_NAME = "x-store-pwa-v4";
const APP_SHELL = [
  "/",
  "/manifest.webmanifest",
  "/x-store-intro.mp4",
  "/x-store-intro-desktop.mp4",
  "/pwa-icon-192.png",
  "/pwa-icon-512.png",
];

async function precacheAppShell() {
  const cache = await caches.open(CACHE_NAME);
  await cache.addAll(APP_SHELL);
  try {
    const response = await fetch("/");
    if (!response.ok) return;
    const html = await response.text();
    await cache.put("/", new Response(html, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    }));
    const assetPaths = [...html.matchAll(/(?:src|href)=["']([^"']+\.(?:js|css)(?:\?[^"']*)?)["']/gi)]
      .map(match => match[1])
      .filter(path => path.startsWith("/") || path.startsWith(self.location.origin));
    await Promise.all(assetPaths.map(async path => {
      try { await cache.add(new URL(path, self.location.origin).href); } catch { /* optional build asset */ }
    }));
  } catch {
    // Keep the shell cache even if build-asset discovery is unavailable.
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(precacheAppShell().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith("x-store-pwa-") && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith("/api/")
  ) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put("/", copy));
          }
          return response;
        })
        .catch(async () => {
          const cachedPage = await caches.match(request) || await caches.match("/");
          if (cachedPage) return cachedPage;
          return new Response(
            "<!doctype html><html lang=\"ar\"><head><meta charset=\"UTF-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>X-Store</title></head><body><div style=\"font-family:Arial,sans-serif;padding:40px;text-align:center\">تعذر تحميل الصفحة. تحقق من الاتصال ثم أعد المحاولة.</div></body></html>",
            { status: 503, headers: { "Content-Type": "text/html; charset=UTF-8" } },
          );
        }),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          return new Response('', { status: 503, statusText: 'Offline' });
        });
    }),
  );
});


const OFFLINE_DB_NAME = "xstore-online-offline";
const OFFLINE_DB_VERSION = 2;

function openOfflineDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Offline database upgrade is blocked."));
  });
}

function readAllOfflineOperations(database) {
  return new Promise((resolve, reject) => {
    const request = database.transaction("outbox", "readonly").objectStore("outbox").getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

function readActiveOfflineUser(database) {
  return new Promise((resolve, reject) => {
    const request = database.transaction("meta", "readonly").objectStore("meta").get("active-user");
    request.onsuccess = () => resolve(request.result?.value || null);
    request.onerror = () => reject(request.error);
  });
}

async function syncOfflineOperations() {
  const database = await openOfflineDatabase();
  try {
    const userId = await readActiveOfflineUser(database);
    if (!userId) return 0;
    const operations = (await readAllOfflineOperations(database))
      .filter(operation => operation.userId === userId && operation.status === "pending")
      .sort((left, right) => (left.sequence || left.createdAt) - (right.sequence || right.createdAt));
    let synced = 0;

    for (const operation of operations) {
      let response;
      try {
        response = await fetch(operation.url, {
          method: operation.method,
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": operation.id,
          },
          body: operation.body,
        });
      } catch {
        break;
      }

      if (response.ok) {
        await new Promise((resolve, reject) => {
          const transaction = database.transaction("outbox", "readwrite");
          transaction.objectStore("outbox").delete(operation.id);
          transaction.oncomplete = resolve;
          transaction.onerror = () => reject(transaction.error);
        });
        synced += 1;
        continue;
      }

      const blocked = response.status >= 400 && response.status < 500 && response.status !== 401;
      let message = "تعذرت مزامنة العملية.";
      try {
        const payload = await response.clone().json();
        if (typeof payload.error === "string") message = payload.error;
      } catch {
        // Keep the generic message for non-JSON responses.
      }
      await new Promise((resolve, reject) => {
        const transaction = database.transaction("outbox", "readwrite");
        transaction.objectStore("outbox").put({
          ...operation,
          attempts: (operation.attempts || 0) + 1,
          status: blocked ? "blocked" : "pending",
          lastError: message,
        });
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      if (response.status === 401 || response.status === 403 || response.status >= 500) break;
    }

    if (synced > 0) {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clients) client.postMessage({ type: "XSTORE_OFFLINE_QUEUE_SYNCED", synced });
    }
    return synced;
  } finally {
    database.close();
  }
}

self.addEventListener("sync", (event) => {
  if (event.tag === "xstore-offline-sync") {
    event.waitUntil(syncOfflineOperations());
  }
});
