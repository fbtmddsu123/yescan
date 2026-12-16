/* =========================================================
   옌스캔 (YenScan) Service Worker
   - 앱 셸(index/css/js/manifest/icons) 프리캐시 → 오프라인에서도 UI 열림
   - 페이지(navigation) 및 핵심 앱 셸(index.html/app.js/style.css/manifest.json):
     네트워크 우선(Network-First, cache: 'no-cache') → 성공 시 캐시 갱신 후 반환,
     오프라인·실패 시에만 캐시 폴백
   - 아이콘 등 이미지: 캐시 우선 + 백그라운드 갱신
   - 외부 API(Open Food Facts / 환율 / Yahoo / 이미지) 요청: 네트워크에 그대로 위임
   ========================================================= */
const CACHE_VERSION = 'yenscan-shell-v1.0.7';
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
// 항상 최신본을 먼저 받아오는 핵심 앱 셸
const CORE_SHELL = new Set(['index.html', 'app.js', 'style.css', 'manifest.json']);
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|ico|avif)$/i;
const OFFLINE_BODY = '오프라인 상태예요. 인터넷 연결을 확인해 주세요.';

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

function shellName(url) {
  const pathname = url.pathname;
  const name = pathname.slice(pathname.lastIndexOf('/') + 1);
  return name || 'index.html';
}

function isCoreShellPath(url) {
  return CORE_SHELL.has(shellName(url));
}

function isImageRequest(req, url) {
  return req.destination === 'image' || IMAGE_EXT_RE.test(url.pathname);
}

function offlineResponse() {
  return new Response(OFFLINE_BODY, {
    status: 503,
    statusText: 'Offline',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

// 네트워크 우선: cache: 'no-cache'로 서버에 최신본을 확인 → 성공 시 캐시 갱신 후 반환
// 오프라인/실패 시에만 캐시로 폴백
async function networkFirst(event, cache, cacheKey) {
  const req = event.request;
  let freshReq = req;
  try {
    // navigation 요청(mode: 'navigate')은 그대로 Request 생성자에 넣을 수 없어 URL로 새로 만든다
    freshReq = req.mode === 'navigate'
      ? new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })
      : new Request(req, { cache: 'no-cache' });
  } catch (_) {
    freshReq = req;
  }

  try {
    const res = await fetch(freshReq);
    if (res && res.ok && res.type === 'basic') {
      event.waitUntil(cache.put(cacheKey, res.clone()).catch(() => {}));
    }
    if (res) return res;
  } catch (_) {
    /* 네트워크 실패 → 캐시 폴백 */
  }

  const cached = (await cache.match(cacheKey)) ||
    (await cache.match(req, { ignoreSearch: true }));
  if (cached) return cached;

  // 페이지 이동이면 캐시된 index.html로 폴백
  if (req.mode === 'navigate') {
    const shell = (await cache.match('./index.html')) || (await cache.match('./'));
    if (shell) return shell;
  }

  return offlineResponse();
}

// 이미지 등 정적 자산: 캐시 우선, 백그라운드에서 최신본으로 갱신
async function cacheFirst(event, cache) {
  const req = event.request;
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

  const fresh = await networkFetch;
  if (fresh) return fresh;

  return new Response('', { status: 504, statusText: 'Offline' });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (_) { return; }

  // 다른 출처(API, CDN, 이미지 등) 및 자체 /api/* 서버리스 호출은 서비스 워커가 가로채지 않음
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  const isNavigate = req.mode === 'navigate';
  const isCoreShell = isNavigate || isCoreShellPath(url);
  const isImage = !isCoreShell && isImageRequest(req, url);

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);

    if (isCoreShell) {
      const key = './' + (isNavigate ? 'index.html' : shellName(url));
      return networkFirst(event, cache, key);
    }

    if (isImage) {
      return cacheFirst(event, cache);
    }

    // 그 밖의 같은 출처 GET 요청도 네트워크 우선(실패 시 캐시 폴백)
    return networkFirst(event, cache, req);
  })());
});
