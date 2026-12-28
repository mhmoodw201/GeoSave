// الاشتراك في إشعارات الطلبات القريبة.
import { api, store, t, el, icon, toast } from './ui.js';
import { lang } from './i18n.js';

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const pushPrefs = () => store.get('fazaa:push', null);

const toBytes = (value) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sameKey = (buffer, bytes) => buffer && new Uint8Array(buffer).every((byte, i) => byte === bytes[i]);

async function currentSubscription() {
    if (!pushSupported()) return null;
    const registration = await navigator.serviceWorker.getRegistration('/');
    return (await registration?.pushManager.getSubscription()) || null;
}

/** عنوان اشتراك هذا الجهاز، حتى لا يصله إشعار بطلبه هو */
export async function ownEndpoint() {
    try {
        return (await currentSubscription())?.endpoint || '';
    } catch {
        return '';
    }
}

async function subscription() {
    const { pushKey } = await api('/config');
    const key = toBytes(pushKey);
    await navigator.serviceWorker.register('/sw.js');
    const registration = await navigator.serviceWorker.ready;
    let current = await registration.pushManager.getSubscription();
    // اشتراك قديم بمفتاح مختلف (مثلاً بعد إعادة إنشاء القاعدة)
    if (current && !sameKey(current.options.applicationServerKey, key)) {
        await current.unsubscribe();
        current = null;
    }
    return current || registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

async function send(sub, prefs) {
    await api('/push', { method: 'POST', body: { subscription: sub.toJSON(), ...prefs, lang } });
    store.set('fazaa:push', { ...prefs, at: Date.now() });
}

/** المسافة بالأمتار (تقريب كافٍ للمسافات القصيرة) */
export const meters = (a, b) => Math.hypot(b.lat - a.lat, (b.lng - a.lng) * Math.cos((a.lat * Math.PI) / 180)) * 111_320;

const PUSH_EVERY = 5 * 60_000;
let pending;

/** تنبيهات القريبين تتبع المستخدم: مرة كل 5 دقائق على الأكثر، وآخر موقع لا يضيع. null يلغي المنتظر */
export async function updatePushLocation(point) {
    clearTimeout(pending);
    const prefs = pushPrefs();
    if (!point || !(prefs?.road || prefs?.city) || meters(prefs, point) < 500) return;
    if (!pushSupported() || Notification.permission !== 'granted') return;
    const wait = (prefs.at || 0) + PUSH_EVERY - Date.now();
    if (wait > 0) {
        pending = setTimeout(() => updatePushLocation(point).catch(() => {}), wait);
        return;
    }
    await send(await subscription(), { ...prefs, lat: point.lat, lng: point.lng });
}

/** يجب استدعاؤها من ضغطة زر. prefs: { road, city, lat, lng } */
export async function enablePush(prefs) {
    if ((await Notification.requestPermission()) !== 'granted') {
        throw new Error(t('لم تسمح بالإشعارات. فعّلها من إعدادات المتصفح ثم حاول مرة أخرى.'));
    }
    await send(await subscription(), prefs);
}

export async function disablePush() {
    const current = await currentSubscription();
    if (current) {
        await api('/push', { method: 'DELETE', body: { endpoint: current.endpoint } });
        await current.unsubscribe();
    }
    store.set('fazaa:push', null);
}

/** تجديد الاشتراك بهدوء عند كل زيارة حتى لا ينتهي */
export async function refreshPush() {
    const prefs = pushPrefs();
    if (!prefs || !pushSupported() || Notification.permission !== 'granted') return;
    try {
        await send(await subscription(), prefs);
    } catch { /* نحاول في الزيارة القادمة */ }
}

/** عنوان اشتراك الجهاز يُرسل مع طلبات المحادثة ليصل تنبيهها إليه */
export async function pushHeader() {
    const endpoint = await ownEndpoint();
    return endpoint ? { 'X-Push-Endpoint': endpoint } : {};
}

/** تنبيهات طلبات التواصل والرسائل: هذا الجهاز أو تلجرام. telegram = مسار طلب رابط الربط */
export function alertButtons({ telegram, headers }) {
    const box = el('div', { class: 'row-actions alert-buttons' });
    if (pushSupported() && !(pushPrefs() && Notification.permission === 'granted')) {
        const button = el('button', { type: 'button', class: 'btn small' }, icon('bell'), t('نبّه هذا الجهاز'));
        button.addEventListener('click', async () => {
            button.disabled = true;
            try {
                // لا نحتاج موقعاً لتنبيهات المحادثة
                await enablePush({ road: 0, city: 0, direct: true, lat: 0, lng: 0 });
                button.remove();
                toast(t('تم التفعيل. سننبهك بالطلبات والرسائل'));
                box.dispatchEvent(new CustomEvent('subscribed', { bubbles: true }));
            } catch (error) {
                toast(error.message);
                button.disabled = false;
            }
        });
        box.append(button);
    }
    api('/config').then((config) => {
        if (!config.telegram) return;
        const button = el('button', { type: 'button', class: 'btn small' }, icon('send'), t('نبّهني في تلجرام'));
        button.addEventListener('click', async () => {
            try {
                const { url } = await api(telegram, { method: 'POST', headers });
                location.assign(url);
            } catch (error) {
                toast(error.message);
            }
        });
        box.append(button);
    }).catch(() => {});
    return box;
}
