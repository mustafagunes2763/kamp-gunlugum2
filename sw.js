// Kamp Defteri — Service Worker (offline mod + bildirimler)
// Bu dosya index.html ile AYNI klasörde olmalı.
// Kodu değiştirdiğinde SHELL_VERSION'ı artırırsan eski önbellek temizlenir.

const SHELL_VERSION = 'kamp-shell-v2';
const IMG_CACHE = 'kamp-img-v2';
const SHARE_CACHE = 'kamp-share'; // paylaşım menüsünden gelen görüntüler, uygulama okuyunca silinir
const IMG_LIMIT = 150; // en fazla bu kadar fotoğraf telefonda tutulur

// Uygulamanın internetsiz açılması için gereken dış kütüphaneler
const PRECACHE_URLS = [
  './',
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js',
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js',
  'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js',
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
  'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js'
];

// Sadece bu adreslerden gelen dosyalar önbelleğe alınır.
// Firebase'in veri/giriş istekleri (firestore.googleapis.com vb.) ASLA önbelleğe alınmaz.
const ASSET_HOSTS = ['www.gstatic.com', 'cdn.jsdelivr.net', 'cdnjs.cloudflare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
const IMG_HOSTS = ['i.ibb.co'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_VERSION);
    // Biri başarısız olsa bile diğerleri önbelleğe alınsın
    await Promise.all(PRECACHE_URLS.map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'reload' });
        if (res.ok) await cache.put(url, res);
      } catch (e) { /* internet yoksa sonra çalışırken tamamlanır */ }
    }));
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = [SHELL_VERSION, IMG_CACHE, SHARE_CACHE];
    for (const key of await caches.keys()) {
      if (!keep.includes(key)) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

// <img> ve <script> istekleri "no-cors" gider; cevabı kapalı (opaque) olur ve Chrome
// telefondaki boyutunu her biri için ~7 MB sayar. Aynı dosyayı CORS ile alırsak gerçek boyutu sayılır.
async function fetchReadable(request) {
  if (request.mode === 'no-cors') {
    try {
      const res = await fetch(new Request(request.url, { mode: 'cors', credentials: 'omit' }));
      if (res && res.ok) return res;
    } catch (e) { /* bu sunucu CORS vermiyorsa eski yoldan al */ }
  }
  return fetch(request);
}

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
}

// Sayfanın kendisi: telefondaki kopya HEMEN açılır (internet beklenmez).
// Arka planda yeni sürüm kontrol edilir; değiştiyse sayfaya "yeni sürüm hazır" haberi gider.
async function notifyNewVersion(clientId) {
  const msg = { type: 'NEW_VERSION' };
  for (let i = 0; i < 10; i++) { // sayfa henüz açılıyor olabilir, birkaç kez dene
    const c = clientId ? await self.clients.get(clientId) : null;
    if (c) { c.postMessage(msg); return; }
    await new Promise(r => setTimeout(r, 500));
  }
  (await self.clients.matchAll({ type: 'window' })).forEach(c => c.postMessage(msg));
}

async function handleNavigation(event) {
  const cache = await caches.open(SHELL_VERSION);
  const cached = (await cache.match('./')) || (await cache.match(event.request, { ignoreSearch: true }));
  const cachedCopy = cached ? cached.clone() : null; // sayfaya verilen kopya okunmadan önce ayır
  // Not: gezinme isteği (mode: navigate) ayar nesnesiyle tekrar kullanılamaz, adresle istek atılır
  const network = fetch(event.request.url, { cache: 'no-cache', credentials: 'same-origin' }).then(async (res) => {
    if (res && res.ok) {
      if (cached) {
        const [oldText, newText] = await Promise.all([cachedCopy.text(), res.clone().text()]);
        if (oldText !== newText) {
          await cache.put('./', res.clone());
          await notifyNewVersion(event.resultingClientId);
        }
      } else {
        await cache.put('./', res.clone());
      }
    }
    return res;
  });
  if (cached) {
    event.waitUntil(network.catch(() => {}));
    return cached;
  }
  // İlk açılış (telefonda kopya yok): internetten al
  try {
    return await Promise.race([network, timeout(10000)]);
  } catch (e) {
    return new Response('<h1 style="font-family:sans-serif">📴 İnternet yok</h1><p>Uygulamayı bir kez internetle açman gerekiyor.</p>',
      { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
}

// Kütüphaneler: telefondaki kopyayı hemen ver, arka planda tazele
async function staleWhileRevalidate(request) {
  const cache = await caches.open(SHELL_VERSION);
  const cached = await cache.match(request.url, { ignoreVary: true });
  const network = fetchReadable(request).then((res) => {
    if (res && (res.ok || res.type === 'opaque')) cache.put(request.url, res.clone());
    return res;
  }).catch(() => null);
  return cached || (await network) || Response.error();
}

// Fotoğraflar: bir kez görülen fotoğraf telefonda kalır
async function cacheFirstImage(request) {
  const cache = await caches.open(IMG_CACHE);
  const cached = await cache.match(request.url);
  if (cached) return cached;
  try {
    const res = await fetchReadable(request);
    if (res && (res.ok || res.type === 'opaque')) {
      await cache.put(request.url, res.clone());
      const keys = await cache.keys();
      for (let i = 0; i < keys.length - IMG_LIMIT; i++) await cache.delete(keys[i]);
    }
    return res;
  } catch (e) {
    return Response.error();
  }
}

// Android'de "Paylaş → Kamp Defteri": Mi Home ekran görüntüsünü sakla, uygulamayı tartı ekranıyla aç
async function handleShare(request) {
  const go = Response.redirect(new URL('./?action=tarti', self.registration.scope).href, 303);
  try {
    const form = await request.formData();
    const files = form.getAll('images').filter((f) => f && typeof f !== 'string' && f.size);
    await caches.delete(SHARE_CACHE);
    const cache = await caches.open(SHARE_CACHE);
    await Promise.all(files.slice(0, 12).map((f, i) => cache.put(new URL('./__paylasilan/' + i, self.registration.scope).href, new Response(f, {
      headers: { 'Content-Type': f.type || 'image/png', 'x-name': encodeURIComponent(f.name || ''), 'x-mod': String(f.lastModified || Date.now()) }
    }))));
  } catch (e) { /* okunamadıysa uygulama yine açılsın */ }
  return go;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method === 'POST' && url.origin === self.location.origin && url.searchParams.get('share') === '1') {
    event.respondWith(handleShare(request));
    return;
  }
  if (request.method !== 'GET') return;

  if (request.mode === 'navigate' && url.origin === self.location.origin) {
    event.respondWith(handleNavigation(event));
  } else if (ASSET_HOSTS.includes(url.hostname)) {
    event.respondWith(staleWhileRevalidate(request));
  } else if (IMG_HOSTS.includes(url.hostname)) {
    event.respondWith(cacheFirstImage(request));
  } else if (url.origin === self.location.origin && !url.pathname.endsWith('/sw.js')) {
    event.respondWith(staleWhileRevalidate(request)); // manifest.json, icon.png vb.
  }
  // Diğer her şey (Firebase veri istekleri, ImgBB yükleme vb.) normal internetten gider
});

// --- BİLDİRİMLER ---
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SEND_NOTIFICATION') {
    event.waitUntil(
      self.registration.showNotification(data.title || 'Kamp Defteri', {
        body: data.body || '',
        tag: data.tag || data.title || 'kamp',
        renotify: true,
        vibrate: [200, 100, 200]
      })
    );
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const scopeUrl = self.registration.scope;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (client.url.startsWith(scopeUrl) && 'focus' in client) return client.focus();
      }
      return self.clients.openWindow(scopeUrl);
    })
  );
});
