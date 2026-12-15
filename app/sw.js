// ═══════════════════════════════════════════════════════════
// YouTube Wall Garden PWA — Service Worker
// App-shell cache, network-first, localhost self-destruct guard.
// ═══════════════════════════════════════════════════════════

// DEV GUARD: Self-destruct on localhost to prevent stale cache issues
if (
    self.location.hostname === 'localhost' ||
    self.location.hostname === '127.0.0.1'
) {
    self.addEventListener('install', () => self.skipWaiting());
    self.addEventListener('activate', (event) => {
        event.waitUntil(
            caches.keys().then((keys) =>
                Promise.all(keys.map((k) => caches.delete(k)))
            ).then(() => {
                console.log('[SW] Dev: Self-destructed — all caches cleared');
                return self.registration.unregister();
            })
        );
    });
    // Block ALL fetch interception in dev mode (else branch holds prod listeners)
} else {

const CACHE_NAME = 'wallgarden-v5';
const APP_SHELL = [
    '/',
    '/manifest.json',
];

// ── Install: Pre-cache the app shell ──
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
    );
    self.skipWaiting();
});

// ── Activate: Clean up old caches, take control immediately ──
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(
                keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
            )
        ).then(() => self.clients.claim())
    );
});

// ── Fetch: Network-first with cached fallback for navigations ──
self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    // Never cache API/sync requests, non-GET, or cross-origin
    if (
        url.origin !== self.location.origin ||
        event.request.method !== 'GET' ||
        url.pathname.startsWith('/sync/') ||
        url.pathname.startsWith('/music-api/') ||
        url.pathname.startsWith('/youtube-feed/')
    ) {
        return;
    }

    // Network-first with a write-through cache. The cache write is chained to
    // event.waitUntil synchronously (calling waitUntil asynchronously throws),
    // so the worker does not die before cache.put settles.
    const networkFirst = (cacheKey, fallback) => {
        let cacheWritePromise = Promise.resolve();
        const handled = fetch(event.request).then((response) => {
            if (response.ok) {
                const copy = response.clone();
                cacheWritePromise = caches.open(CACHE_NAME)
                    .then((cache) => cache.put(cacheKey, copy))
                    .catch((err) => console.warn('[SW] cache write failed:', cacheKey, err));
            }
            return response;
        });
        event.waitUntil(handled.then(() => cacheWritePromise, () => {}));
        event.respondWith(handled.catch(() => fallback()));
    };

    if (event.request.mode === 'navigate') {
        networkFirst('/', () => caches.match('/'));
        return;
    }

    // Other assets: network-first, fall back to the exact cached asset. Never
    // serve the HTML app shell in place of a missing JS/CSS/image request.
    networkFirst(event.request, () => caches.match(event.request));
});

}
