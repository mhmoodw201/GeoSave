// عامل الخدمة: يعرض إشعارات الطلبات القريبة فقط (لا يخزن الصفحات).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
    let data = {};
    try {
        data = event.data.json();
    } catch { /* رسالة بلا محتوى */ }
    event.waitUntil(self.registration.showNotification(data.title || 'فزعة: طلب جديد قربك', {
        body: data.body || '',
        tag: data.tag,
        dir: data.lang === 'en' ? 'ltr' : 'rtl',
        lang: data.lang === 'en' ? 'en' : 'ar',
        icon: '/icons/icon-192.png',
        badge: '/icons/badge.png',
        data: { url: data.url || '/' },
    }));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    // لا نفتح إلا صفحات فزعة نفسها
    let url = new URL(event.notification.data?.url || '/', self.location.origin);
    url = url.origin === self.location.origin ? url.href : self.location.origin;
    event.waitUntil((async () => {
        const open = await self.clients.matchAll({ type: 'window' });
        const home = open.find((client) => new URL(client.url).pathname === '/');
        if (home) {
            await home.focus();
            return home.navigate(url);
        }
        return self.clients.openWindow(url);
    })());
});
