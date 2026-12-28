// التحديث التلقائي للموقع أثناء التنقل: بموافقة المستخدم فقط، وما دامت المنصة مفتوحة على الشاشة.
import { store } from './ui.js';
import { meters, updatePushLocation } from './push.js';

const KEY = 'fazaa:live';
const listeners = new Set();
let watch = null;
let last = null;
let allowed = false; // نجح تحديد الموقع في هذه الزيارة

/** true موافق، false رافض، null لم يُسأل بعد */
export const liveChoice = () => store.get(KEY, null);
export const isLive = () => liveChoice() === true;
export const onMove = (listener) => listeners.add(listener);
export const livePoint = () => (isLive() ? last : null);

function read({ coords }) {
    // قراءة ضعيفة الدقة قد تقفز بالموقع كيلومترات
    if (!isLive() || coords.accuracy > 500) return;
    const point = { lat: coords.latitude, lng: coords.longitude, accuracy: Math.round(coords.accuracy) };
    if (last && meters(last, point) < 300) return;
    last = point;
    for (const listener of listeners) listener(point);
    updatePushLocation(point).catch(() => {});
}

function stop() {
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    watch = null;
}

async function start() {
    if (watch !== null || !isLive() || document.hidden || !navigator.geolocation) return;
    if (!allowed) {
        // لا نطلب الإذن من هنا؛ نبدأ فقط إن كان ممنوحاً
        const permission = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
        if (permission?.state !== 'granted') return;
    }
    if (watch !== null || document.hidden || !isLive()) return;
    watch = navigator.geolocation.watchPosition(read, (error) => { if (error.code === 1) stop(); },
        { enableHighAccuracy: true, maximumAge: 30000, timeout: 60000 });
}

/** بعد تحديد الموقع يدوياً أو عند فتح الصفحة */
export function located(point) {
    allowed = true;
    last = point;
    start();
}

export function setLive(on) {
    store.set(KEY, on);
    if (on) start();
    else {
        stop();
        updatePushLocation(null);
    }
}

document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
start();
