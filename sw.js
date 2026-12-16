/* 정리 서재: 열 때마다 최신 파일을 먼저 받아 오고(자동 업데이트), 인터넷이 없을 때만 저장해 둔 파일로 연다.
   다른 앱(삼성노트 등)에서 '공유'로 보낸 파일도 여기서 받아 앱에 넘긴다. */
const CACHE = 'seojae-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

function keep(key, value) {   // 앱과 같은 보관함(IndexedDB "seojae" > "kv")에 넣어 둔다
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('seojae', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onerror = tx.onabort = () => reject(tx.error);
    };
  });
}

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share')) {
    event.respondWith((async () => {
      try {
        const form = await req.formData();
        const files = form.getAll('files').filter(f => f && typeof f !== 'string' && f.size);
        if (files.length) await keep('shared', files);
      } catch (e) {}
      return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
    })());
    return;
  }
  if (req.method !== 'GET') return;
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
