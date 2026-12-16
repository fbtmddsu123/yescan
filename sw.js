/* =========================================================
   옌스캔 (YenScan) Service Worker
   - 앱 셸(index/css/js/manifest/icons) 프리캐시 → 오프라인에서도 UI 열림
   - 같은 출처 GET 요청: 캐시 우선 + 백그라운드 갱신(stale-while-revalidate)
   - 외부 API(Open Food Facts / 환율 / Yahoo / 이미지) 요청: 네트워크에 그대로 위임
   ========================================================= */
const CACHE_VERSION = 'yenscan-shell-v1.0.1';
const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './icon-180.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key.startsWith('yenscan-') && key !== CACHE_VERSION)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (_) { return; }

  // 다른 출처(API, CDN, 이미지 등)는 서비스 워커가 가로채지 않음
  if (url.origin !== self.location.origin) return;

  // 같은 출처 정적 자산: 캐시 우선, 백그라운드에서 최신 버전으로 갱신
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const cached = await cache.match(req, { ignoreSearch: true });

    const networkFetch = fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === 'basic') {
          cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      })
      .catch(() => null);

    if (cached) {
      event.waitUntil(networkFetch);
      return cached;
    }

    // 페이지 이동(navigation) 요청 오프라인 폴백: 캐시된 index.html
    if (req.mode === 'navigate') {
      const fallback = await cache.match('./index.html');
      if (fallback) return fallback;
    }

    const fresh = await networkFetch;
    if (fresh) return fresh;

    return new Response('오프라인 상태예요. 인터넷 연결을 확인해 주세요.', {
      status: 503,
      statusText: 'Offline',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  })());
});
