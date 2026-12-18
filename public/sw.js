// public/sw.js
// SAFETY GUARDIANS Minimal PWA Service Worker
// Satisfies PWA installation criteria without caching sensitive Firestore/inspection data.

const SW_VERSION = 'sg-pwa-v1';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((cacheName) => cacheName !== SW_VERSION)
          .map((cacheName) => caches.delete(cacheName))
      );
    }).then(() => self.clients.claim())
  );
});

// Pass-through fetch handler satisfying PWA installability requirements
// Strictly NO caching of Firestore, user credentials, photos, signatures or inspection data
self.addEventListener('fetch', (event) => {
  // Let browser handle requests normally via network
});

// ---------------------------------------------------------------------------
// 안전보건캘린더 푸시 알림 (Firebase Cloud Messaging · Web Push)
// - 서버(FCM HTTP v1)는 data 메시지만 보내며, 운영체제 알림 표시는 이 서비스워커가 직접 수행합니다.
//   웹앱 화면이 닫혀 있거나 백그라운드여도 브라우저·OS 가 서비스워커를 깨워 알림센터에 표시합니다.
// - 기존 fetch 처리(네트워크 통과, 캐시 미사용) 정책은 변경하지 않았습니다.
// ---------------------------------------------------------------------------
function sgPushAck(data, type) {
  try {
    if (!data || !data.logId || !data.ack) return Promise.resolve();
    return fetch('/api/safety-calendar?action=ack', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ logId: data.logId, ack: data.ack, type: type }),
      keepalive: true,
    }).catch(function () {});
  } catch (e) {
    return Promise.resolve();
  }
}

self.addEventListener('push', function (event) {
  var payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    payload = { data: { body: event.data ? event.data.text() : '' } };
  }
  var d = (payload && payload.data) || payload || {};
  var title = d.title || '[세이프티 가디언스] 안전보건 알림';
  var options = {
    body: d.body || '안전보건캘린더에서 확인해 주세요.',
    icon: '/favicon-192.png?v=4',
    badge: '/favicon-192.png?v=4',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    requireInteraction: d.important === '1',
    lang: 'ko-KR',
    data: { url: d.url || '/calendar', logId: d.logId || '', ack: d.ack || '' },
  };
  event.waitUntil(Promise.all([
    self.registration.showNotification(title, options),
    sgPushAck(d, 'displayed'),
  ]));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var data = event.notification.data || {};
  var target = new URL(data.url || '/calendar', self.location.origin);
  if (target.origin !== self.location.origin) target = new URL('/calendar', self.location.origin);
  event.waitUntil(Promise.all([
    sgPushAck(data, 'clicked'),
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
      for (var i = 0; i < clients.length; i++) {
        var c = clients[i];
        if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
          c.postMessage({ type: 'SG_CALENDAR_OPEN', url: target.pathname + target.search });
          return c.focus();
        }
      }
      return self.clients.openWindow(target.href);
    }),
  ]));
});

// 브라우저가 구독을 교체한 경우 다음 앱 실행 시 토큰을 다시 등록하도록 표시만 합니다.
self.addEventListener('pushsubscriptionchange', function () {
  // 토큰 재발급은 로그인된 화면에서 Firebase Messaging getToken() 으로 수행됩니다.
});
