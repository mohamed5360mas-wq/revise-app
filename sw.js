// ⛔ STOP AI: قبل تعديل سطر واحد، اقرأ ملف AGENTS.md بالكامل والتزم بجميع قواعده.
// ============================================================
// v15.3.1 — Service Worker (sw.js)
// تحديث الكاش لجميع ملفات v15.3.1 + محرك الشرح التفاعلي erp-help.js + خطوط Cairo أوفلاين + مكتبة html2pdf
// ============================================================

const CACHE_NAME = 'revise-cache-v15.3.1';

const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './erp-base.css',
  './erp-v15.css',
  './erp-schema.js',
  './erp-contracts.js',
  './erp-site.js',
  './erp-finance.js',
  './erp-tenders.js',
  './erp-tools.js',
  './erp-backup.js',
  './erp-private.js',
  './erp-help.js',
  './fonts/cairo-arabic-400-normal.woff2',
  './fonts/cairo-arabic-700-normal.woff2',
  './fonts/cairo-latin-400-normal.woff2',
  './fonts/cairo-latin-700-normal.woff2'
];

const EXTERNAL_CDN_ASSETS = [
  'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all([
        ...CORE_ASSETS.map((asset) =>
          fetch(asset, { cache: 'reload' })
            .then((res) => (res && res.ok ? cache.put(asset, res) : null))
            .catch(() => {})
        ),
        ...EXTERNAL_CDN_ASSETS.map((cdnUrl) =>
          fetch(new Request(cdnUrl, { mode: 'cors', credentials: 'omit' }))
            .then((res) => (res && res.ok ? cache.put(cdnUrl, res) : null))
            .catch(() => {})
        )
      ])
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // 1) تخزين مكتبة الـ PDF (html2pdf) فقط للعمل أوفلاين بدون لمس روابط Firebase
  if (EXTERNAL_CDN_ASSETS.includes(url.href)) {
    event.respondWith(
      caches.match(req, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return res;
        });
      })
    );
    return;
  }

  // تجاهل أي روابط خارجية أخرى (مثل Firebase و Google APIs)
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/sw.js') || url.pathname.endsWith('sw.js')) return;

  const isAppCode =
    req.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css');

  // 2) ملفات التطبيق: الشبكة أولاً مع الرجوع للكاش أوفلاين (لضمان وصول أي تحديث فوراً)
  if (isAppCode) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() =>
          caches.match(req, { ignoreSearch: true }).then((r) => r || (req.mode === 'navigate' ? caches.match('./index.html') : undefined))
        )
    );
    return;
  }

  // 3) باقي الملفات الثابتة (الأيقونات والـ manifest): الكاش أولاً مع تحديث بالخلفية
  event.respondWith(
    caches.match(req).then((cached) => {
      const net = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || net;
    })
  );
});
