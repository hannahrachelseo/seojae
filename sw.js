/* 정리 서재: 열 때마다 최신 파일을 먼저 받아 오고(자동 업데이트), 인터넷이 없을 때만 저장해 둔 파일로 연다 */
const CACHE = 'seojae-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;      // 글꼴·서버 요청은 그대로 둔다
  event.respondWith(
    fetch(url.href, { cache: 'no-cache' })
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(url.href, copy)); }
        return res;
      })
      .catch(() => caches.match(url.href, { ignoreSearch: true }).then(hit => hit || caches.match(new URL('./', self.registration.scope).href)))
  );
});
