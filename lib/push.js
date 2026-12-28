// إشعارات Web Push للقريبين دون أي خدمة خارجية أو مكتبة: VAPID (RFC 8292) وتشفير الحمولة (RFC 8291).
import { HttpError } from './http.js';
import { sha256 } from './db.js';
import { number } from './validate.js';
import { EN } from '../public/assets/js/shared/en.js';

const DAILY_LIMIT = 20; // أقصى إشعارات للمشترك الواحد في اليوم
const STALE_DAYS = 90;
export const PUSH_ROAD_RADII = [10, 25, 50, 100];
export const PUSH_CITY_RADII = [1, 3, 5, 10];

// خدمات الإشعارات الرسمية للمتصفحات فقط، حتى لا يُستخدم الخادم لمراسلة عناوين عشوائية
const PUSH_HOSTS = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;

const encoder = new TextEncoder();

export const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function fromB64url(value, length) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,200}={0,2}$/.test(value)) throw new HttpError(400, 'بيانات الاشتراك غير صحيحة.');
    const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    if (bytes.length !== length) throw new HttpError(400, 'بيانات الاشتراك غير صحيحة.');
    return bytes;
}

function concat(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}

/** مفاتيح VAPID تُولَّد مرة واحدة وتُحفظ في القاعدة */
export async function vapidKeys(db) {
    let row = await db.prepare("SELECT v FROM meta WHERE k = 'vapid'").first();
    if (!row) {
        const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
        const value = JSON.stringify({
            jwk: await crypto.subtle.exportKey('jwk', pair.privateKey),
            publicKey: b64url(await crypto.subtle.exportKey('raw', pair.publicKey)),
        });
        await db.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('vapid', ?)").bind(value).run();
        row = await db.prepare("SELECT v FROM meta WHERE k = 'vapid'").first();
    }
    return JSON.parse(row.v);
}

async function authorization(keys, endpoint, subject) {
    const part = (data) => b64url(encoder.encode(JSON.stringify(data)));
    const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })}`;
    const key = await crypto.subtle.importKey('jwk', keys.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(unsigned));
    return `vapid t=${unsigned}.${b64url(signature)}, k=${keys.publicKey}`;
}

async function hkdf(salt, ikm, info, length) {
    const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** تشفير aes128gcm بحيث لا تقرأ خدمة الإشعارات محتوى الرسالة */
export async function encrypt(payload, p256dh, auth) {
    const receiver = fromB64url(p256dh, 65);
    const receiverKey = await crypto.subtle.importKey('raw', receiver, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const sender = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const senderPublic = new Uint8Array(await crypto.subtle.exportKey('raw', sender.publicKey));
    const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: receiverKey }, sender.privateKey, 256));

    const ikm = await hkdf(fromB64url(auth, 16), shared, concat(encoder.encode('WebPush: info\0'), receiver, senderPublic), 32);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const cek = await hkdf(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hkdf(salt, ikm, encoder.encode('Content-Encoding: nonce\0'), 12);
    const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(encoder.encode(payload), new Uint8Array([2]))));
    return concat(salt, new Uint8Array([0, 0, 16, 0, senderPublic.length]), senderPublic, cipher);
}

function checkEndpoint(env, value) {
    let url;
    try {
        url = new URL(typeof value === 'string' && value.length <= 600 ? value : '');
    } catch {
        throw new HttpError(400, 'بيانات الاشتراك غير صحيحة.');
    }
    // PUSH_TEST_HOSTS للاختبارات المحلية فقط
    const test = (env.PUSH_TEST_HOSTS || '').split(',').includes(url.host);
    if (!test && (url.protocol !== 'https:' || url.port || !PUSH_HOSTS.test(url.hostname))) {
        throw new HttpError(400, 'خدمة الإشعارات في متصفحك غير مدعومة.');
    }
    return url.href;
}

function radius(value, allowed) {
    if (value === 0 || value === undefined) return 0;
    if (!allowed.includes(value)) throw new HttpError(400, 'المسافة غير صحيحة.');
    return value;
}

export async function subscribe(db, env, body, who) {
    const endpoint = checkEndpoint(env, body.subscription?.endpoint);
    const { p256dh, auth } = body.subscription.keys || {};
    fromB64url(p256dh, 65);
    fromB64url(auth, 16);
    const road = radius(body.road, PUSH_ROAD_RADII);
    const city = radius(body.city, PUSH_CITY_RADII);
    // direct: اشتراك لتنبيهات طلبات التواصل والرسائل فقط دون تنبيهات القريبين
    if (!road && !city && body.direct !== true) throw new HttpError(400, 'اختر نوعاً واحداً على الأقل.');
    // دقة نحو كيلومتر واحد تكفي للإشعارات
    const lat = Math.round(number(body.lat, 'الموقع', -90, 90) * 100) / 100;
    const lng = Math.round(number(body.lng, 'الموقع', -180, 180) * 100) / 100;
    // حد لكل شبكة حتى لا يملأ شخص قائمة القريبين باشتراكات وهمية ويزيح المتطوعين الحقيقيين
    const id = await sha256(endpoint);
    const { n } = await db.prepare('SELECT COUNT(*) AS n FROM subs WHERE who = ? AND id <> ?').bind(who, id).first();
    if (n >= 5) throw new HttpError(429, 'وصلت للحد الأقصى من الأجهزة المشتركة من هذه الشبكة.');
    const lang = body.lang === 'en' ? 'en' : 'ar';
    await db.prepare(
        `INSERT INTO subs (id, endpoint, p256dh, auth, lat, lng, road, city, updated_at, who, lang) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, lat = excluded.lat, lng = excluded.lng,
         road = excluded.road, city = excluded.city, updated_at = excluded.updated_at, who = excluded.who, lang = excluded.lang`
    ).bind(id, endpoint, p256dh, auth, lat, lng, road, city, Date.now(), who, lang).run();
}

export async function unsubscribe(db, body) {
    if (typeof body.endpoint !== 'string') throw new HttpError(400, 'بيانات الاشتراك غير صحيحة.');
    await db.prepare('DELETE FROM subs WHERE id = ?').bind(await sha256(body.endpoint)).run();
}

export function cleanupSubs(db) {
    return db.prepare('DELETE FROM subs WHERE updated_at < ?').bind(Date.now() - STALE_DAYS * 86_400_000).run();
}

/** المشتركون القريبون من الإعلان، الأقرب أولاً، ضمن المسافة التي اختارها كل منهم */
export async function recipients(db, env, post, distance, excludeEndpoint) {
    const column = post.kind === 'road' ? 'road' : 'city';
    const max = post.kind === 'road' ? 100 : 10;
    // حد متحفظ يناسب الخطة المجانية (50 طلباً خارجياً لكل استدعاء)
    const limit = Math.min(Math.max(Number(env.PUSH_LIMIT) || 30, 1), 500);
    const dLat = max / 111.32;
    const cos = Math.max(Math.cos((post.lat * Math.PI) / 180), 0.01);
    const dLng = max / (111.32 * cos);
    const today = Math.floor(Date.now() / 86_400_000);
    const { results } = await db.prepare(
        `SELECT id, endpoint, p256dh, auth, lat, lng, lang, ${column} AS radius FROM subs
         WHERE ${column} > 0 AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? AND id <> ? AND (day <> ? OR sent < ?)
         ORDER BY (lat - ?) * (lat - ?) + (lng - ?) * (lng - ?) * ? LIMIT 1000`
    ).bind(post.lat - dLat, post.lat + dLat, post.lng - dLng, post.lng + dLng,
        excludeEndpoint ? await sha256(excludeEndpoint) : '', today, DAILY_LIMIT, post.lat, post.lat, post.lng, post.lng, cos * cos).all();

    return results
        .map((sub) => ({ ...sub, km: distance(post.lat, post.lng, sub.lat, sub.lng) }))
        .filter((sub) => sub.km <= sub.radius)
        .slice(0, limit);
}

/** نص الإشعار بلغة المشترك */
function messageText(post, sub) {
    const road = post.kind === 'road';
    const km = Math.max(1, Math.round(sub.km));
    if (sub.lang === 'en') {
        return {
            title: road ? `Help needed nearby: ${EN[post.title] || post.title}` : `A neighbour needs: ${post.title}`,
            body: post.precise ? `About ${km} km from you` : `In ${EN[post.city] || post.city}`,
        };
    }
    return {
        title: road ? `فزعة قريبة: ${post.title}` : `جارك يحتاج: ${post.title}`,
        body: post.precise ? `على بعد نحو ${km} كم منك` : `في ${post.city}`,
    };
}

async function subjectFor(db, env, origin) {
    return { keys: await vapidKeys(db), subject: env.VAPID_SUBJECT || (origin.startsWith('https:') ? origin : 'mailto:admin@example.com') };
}

async function deliver(sub, message, auth, { ttl, urgency }) {
    const response = await fetch(sub.endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: {
            Authorization: auth,
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: String(ttl),
            Urgency: urgency,
        },
        body: await encrypt(JSON.stringify(message), sub.p256dh, sub.auth),
    });
    return response.status;
}

/** تنبيه جهاز واحد (طلب تواصل، قبول، رسالة). text = { ar: [عنوان, نص], en: [...], url } */
export async function notifyOne(db, env, id, text, origin) {
    const sub = await db.prepare('SELECT endpoint, p256dh, auth, lang FROM subs WHERE id = ?').bind(id).first();
    if (!sub) return;
    const { keys, subject } = await subjectFor(db, env, origin);
    const [title, body = ''] = sub.lang === 'en' ? text.en : text.ar;
    const status = await deliver(sub, { title, body, url: text.url, tag: text.url, lang: sub.lang }, await authorization(keys, sub.endpoint, subject), { ttl: 6 * 3600, urgency: 'high' });
    if (status === 404 || status === 410) await db.prepare('DELETE FROM subs WHERE id = ?').bind(id).run();
}

export async function notify(db, env, post, list, origin) {
    if (!list.length) return;
    const { keys, subject } = await subjectFor(db, env, origin);
    const road = post.kind === 'road';
    const today = Math.floor(Date.now() / 86_400_000);
    const tokens = new Map();

    const results = await Promise.allSettled(list.map(async (sub) => {
        const host = new URL(sub.endpoint).origin;
        if (!tokens.has(host)) tokens.set(host, authorization(keys, sub.endpoint, subject));
        // الحمولة لا تحتوي رقماً ولا موقعاً
        const message = { ...messageText(post, sub), lang: sub.lang === 'en' ? 'en' : 'ar', url: `/#p=${post.id}`, tag: post.id };
        const status = await deliver(sub, message, await tokens.get(host), { ttl: road ? 6 * 3600 : 86_400, urgency: road ? 'high' : 'normal' });
        return { id: sub.id, status };
    }));

    const updates = [];
    for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        const { id, status } = result.value;
        // 404/410: المتصفح ألغى الاشتراك
        if (status === 404 || status === 410) updates.push(db.prepare('DELETE FROM subs WHERE id = ?').bind(id));
        else if (status < 300) updates.push(db.prepare('UPDATE subs SET sent = CASE WHEN day = ?1 THEN sent + 1 ELSE 1 END, day = ?1 WHERE id = ?2').bind(today, id));
    }
    if (updates.length) await db.batch(updates);
}
