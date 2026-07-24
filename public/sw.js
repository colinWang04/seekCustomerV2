/**
 * SeekCustomer V2 — Service Worker
 * 离线缓存策略：Cache First + Network Fallback
 * 版本: 1.1.0  (2026-07-24 修复 index.html 强缓存导致新版本不生效)
 */

const CACHE_NAME = 'seekcustomer-v2';
const API_CACHE = 'seekcustomer-api-v2';

// 需要预缓存的资源（第三方库）
const PRECACHE_URLS = [
  'https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css',
  'https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.2/font/bootstrap-icons.css',
  'https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/js/bootstrap.bundle.min.js',
];

// ============ 安装：预缓存核心资源 ============
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_URLS);
    }).then(() => {
      return self.skipWaiting();
    })
  );
});

// ============ 激活：清理旧缓存 ============
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME && name !== API_CACHE)
          .map((name) => caches.delete(name))
      );
    }).then(() => {
      return self.clients.claim();
    })
  );
});

// 接收页面消息：跳过等待，立即激活
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

// ============ 请求拦截：网络优先，缓存兜底 ============
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // API 请求：网络优先（短暂缓存 GET）
  if (url.pathname.startsWith('/api/')) {
    if (request.method === 'GET') {
      event.respondWith(networkFirstWithCache(request, API_CACHE));
    } else {
      // POST/PUT/DELETE 直接走网络
      event.respondWith(fetch(request));
    }
    return;
  }

  // 第三方 CDN：缓存优先
  if (url.hostname.includes('jsdelivr.net') || url.hostname.includes('bootstrap')) {
    event.respondWith(cacheFirst(request));
    return;
  }

  // 本地静态资源：缓存优先
  if (!url.pathname.startsWith('/api/')) {
    // 主入口（HTML）走 network-first，避免新版本不生效
    if (url.pathname === '/' || url.pathname === '/index.html') {
      event.respondWith(networkFirstWithCache(request, CACHE_NAME));
    } else {
      event.respondWith(cacheFirst(request, CACHE_NAME));
    }
    return;
  }

  // 默认走网络
  event.respondWith(fetch(request).catch(() => {
    return caches.match(request);
  }));
});

// ============ 缓存策略实现 ============

/**
 * 缓存优先策略：适用于稳定的 CDN 资源
 */
async function cacheFirst(request, cacheName = CACHE_NAME) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch (e) {
    return new Response('资源加载失败', { status: 503 });
  }
}

/**
 * 网络优先策略：适用于 API 和动态内容
 */
async function networkFirstWithCache(request, cacheName) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch (e) {
    const cached = await caches.match(request);
    if (cached) {
      return cached;
    }
    // API 离线时返回友好提示
    if (request.url.includes('/api/')) {
      return new Response(
        JSON.stringify({ success: false, message: '离线模式，请连接网络后重试' }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('离线模式', { status: 503 });
  }
}

// ============ 推送通知支持 ============
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data.json();
  } catch (e) {
    data = { title: 'AI获客平台', body: event.data?.text() || '新消息' };
  }

  const options = {
    body: data.body || '有新消息',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge.png',
    vibrate: [200, 100, 200],
    data: { url: data.url || '/' },
  };

  event.waitUntil(
    self.registration.showNotification(data.title || 'AI获客平台', options)
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const urlToOpen = event.notification.data?.url || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window' }).then((clientList) => {
      for (const client of clientList) {
        if (client.url === urlToOpen && 'focus' in client) {
          return client.focus();
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(urlToOpen);
      }
    })
  );
});
