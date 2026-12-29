// Cache the static SPA shell, not story data, credentials or OpenAI responses.
// Network-first keeps updates visible; a cached shell supports offline reloads.
const CACHE = 'dreamweaver-talespin-shell-v23';
const indexURL = new URL('index.html', self.registration.scope).href;
const shell = [
    'index.html', 'app.js?v=story-details-height-1', 'admin-token.js', 'chapter-body.js', 'book-outline.js?v=book-concept-1',
    'createstory.js?v=book-concept-2', 'realtime-speech.js?v=media-controls-1', 'style.css?v=pinch-media-1', 'favicon.ico',
    'prompts/outline.md', 'prompts/chapter.md', 'prompts/storyprompt-examples.json', 'prompts/realtime-speech.md', 'schemas/story-outline.schema.json'
].map(path => new URL(path, self.registration.scope).href);
const optional = [
    new URL('detail-tooltips.js?v=story-details-height-2', self.registration.scope).href,
    new URL('detail-tooltips.css?v=story-details-height-1', self.registration.scope).href,
    'https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css',
    'https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/js/bootstrap.bundle.min.js'
];

self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE);
        await cache.addAll(shell.map(url => new Request(url, {cache: 'reload'})));
        // Cache optional presentation assets when reachable.
        await Promise.allSettled(optional.map(async url => {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            try {
                const response = await fetch(url, {mode: 'no-cors', signal: controller.signal});
                if (response.ok || response.type === 'opaque') await cache.put(url, response);
            } finally {
                clearTimeout(timer);
            }
        }));
        // The new shell is ready. Activate it without waiting for every old
        // tab to close; existing pages are not forcibly reloaded.
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter(key => key.startsWith('dreamweaver-talespin-shell-') && key !== CACHE)
            .map(key => caches.delete(key)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', event => {
    const {request} = event;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    const scope = new URL(self.registration.scope);
    const navigation = request.mode === 'navigate' && url.origin === scope.origin &&
        (url.pathname === scope.pathname || url.pathname === new URL(indexURL).pathname);
    if (!navigation && !shell.includes(request.url) && !optional.includes(request.url)) return;
    const key = navigation ? indexURL : request.url;
    event.respondWith((async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(key);
        if (cached && self.navigator.onLine === false) return cached;
        try {
            // Bound the wait when the device is connected to a network but
            // has no internet access. A first visit without a cache must be online.
            const controller = new AbortController();
            const timer = cached ? setTimeout(() => controller.abort(), 5000) : null;
            let response;
            try {
                // Revalidate the same-origin app shell instead of serving a fresh-but-old
                // HTTP-cache entry after new code is deployed. Keep the offline fallback.
                response = await fetch(request, {
                    signal: controller.signal,
                    ...(url.origin === scope.origin ? {cache: 'no-cache'} : {})
                });
            } finally {
                if (timer !== null) clearTimeout(timer);
            }
            if (response.ok || response.type === 'opaque') {
                try { await cache.put(key, response.clone()); } catch (e) { /* quota or storage unavailable */ }
            }
            return response.status >= 500 && cached ? cached : response;
        } catch (error) {
            if (cached) return cached;
            throw error;
        }
    })());
});
