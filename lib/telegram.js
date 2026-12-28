// بوت تلجرام (اختياري): تنبيه القريبين وصاحبي المحادثة. يعمل عند ضبط TELEGRAM_BOT_TOKEN و TELEGRAM_WEBHOOK_SECRET.
import { HttpError, json, readJson } from './http.js';
import { sha256, rateLimit } from './db.js';
import { kilometers } from './geo.js';
import { EN } from '../public/assets/js/shared/en.js';

const DAILY_LIMIT = 20;
const RADII = [5, 10, 25, 50, 100];
const CITY_KM = 5; // طلبات الجيران لا تُرسل لأبعد من هذا

export const telegramEnabled = (env) => Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_WEBHOOK_SECRET);

async function api(env, method, body) {
    // TELEGRAM_API للاختبارات المحلية فقط
    const response = await fetch(`${env.TELEGRAM_API || 'https://api.telegram.org'}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    return response.json().catch(() => ({ ok: false }));
}

/** رسالة نصية عادية (دون تنسيق) حتى لا يحقن نص المستخدم روابط أو وسوماً */
export function send(env, chatId, text, extra) {
    return api(env, 'sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true }, ...extra });
}

export async function botName(db, env) {
    if (!telegramEnabled(env)) return null;
    return (await db.prepare("SELECT v FROM meta WHERE k = 'tgbot'").first())?.v || null;
}

/** يربط تلجرام بالموقع: يستدعيه المشرف مرة واحدة */
export async function setup(db, env, origin) {
    if (!telegramEnabled(env)) throw new HttpError(400, 'أضف TELEGRAM_BOT_TOKEN و TELEGRAM_WEBHOOK_SECRET في إعدادات المشروع أولاً.');
    const me = await api(env, 'getMe');
    const hook = await api(env, 'setWebhook', { url: `${origin}/api/telegram`, secret_token: env.TELEGRAM_WEBHOOK_SECRET, allowed_updates: ['message'], drop_pending_updates: true });
    if (!me.ok || !hook.ok) throw new HttpError(400, 'رفض تلجرام الربط. تحقق من رمز البوت، وأن رمز السر حروف وأرقام فقط.');
    await db.prepare("INSERT INTO meta (k, v) VALUES ('tgbot', ?1) ON CONFLICT (k) DO UPDATE SET v = ?1").bind(me.result.username).run();
    return me.result.username;
}

/** رابط يربط محادثة تلجرام بإعلان أو بطلب تواصل ليصل صاحبه التنبيه */
export async function linkFor(db, env, kind, ref) {
    const bot = await botName(db, env);
    if (!bot) throw new HttpError(400, 'تنبيهات تلجرام غير مفعّلة.');
    const code = crypto.randomUUID().replaceAll('-', '');
    await db.prepare('INSERT INTO tg_codes (code, kind, ref, created_at) VALUES (?, ?, ?, ?)').bind(code, kind, ref, Date.now()).run();
    return `https://t.me/${bot}?start=${code}`;
}

const T = {
    ar: {
        hello: 'أهلاً بك في فزعة 👋\nأرسل موقعك لأنبهك بطلبات الفزعة القريبة.\nللإيقاف: /stop\nلتغيير المسافة: /radius 10',
        button: '📍 إرسال موقعي',
        saved: (km) => `تم. سأنبهك بطلبات الفزعة ضمن ${km} كم. أرسل موقعك من جديد إذا انتقلت.`,
        nearby: 'طلبات فزعة قريبة الآن:',
        linked: 'تم الربط. سأنبهك هنا بطلبات التواصل والرسائل.',
        expired: 'انتهت صلاحية الرابط. افتحه من الموقع مرة أخرى.',
        stopped: 'توقفت التنبيهات.',
        radius: (km) => `المسافة الآن ${km} كم.`,
        needLocation: 'أرسل موقعك أولاً.',
        km: 'كم',
    },
    en: {
        hello: 'Welcome to Fazaa 👋\nSend your location and I will alert you about nearby help requests.\nStop: /stop\nChange distance: /radius 10',
        button: '📍 Send my location',
        saved: (km) => `Done. I will alert you about requests within ${km} km. Send your location again if you move.`,
        nearby: 'Help requests near you now:',
        linked: 'Connected. I will tell you here about contact requests and messages.',
        expired: 'This link has expired. Open it from the site again.',
        stopped: 'Alerts stopped.',
        radius: (km) => `Distance is now ${km} km.`,
        needLocation: 'Send your location first.',
        km: 'km',
    },
};

export async function webhook(db, env, request) {
    if (!telegramEnabled(env)) throw new HttpError(404, 'المسار غير موجود.');
    const given = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
    if ((await sha256(given)) !== (await sha256(env.TELEGRAM_WEBHOOK_SECRET))) throw new HttpError(403, 'غير مسموح.');
    const { message } = await readJson(request, 16 * 1024);
    // المحادثات الخاصة فقط: لا نعمل في المجموعات
    if (!message || message.chat?.type !== 'private') return json({ ok: true });
    const chat = String(message.chat.id);
    const lang = String(message.from?.language_code || 'ar').startsWith('ar') ? 'ar' : 'en';
    const say = T[lang];
    const origin = new URL(request.url).origin;
    try {
        await rateLimit(db, `tg:${chat}`, 40, 3600);
    } catch {
        return json({ ok: true }); // نتجاهل الإغراق بصمت حتى لا يعيد تلجرام الإرسال
    }

    const text = typeof message.text === 'string' ? message.text.trim() : '';
    const keyboard = { reply_markup: { keyboard: [[{ text: say.button, request_location: true }]], resize_keyboard: true } };

    if (message.location) {
        const lat = Math.round(Number(message.location.latitude) * 100) / 100;
        const lng = Math.round(Number(message.location.longitude) * 100) / 100;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return json({ ok: true });
        await db.prepare(
            `INSERT INTO tg_subs (chat_id, lat, lng, radius, lang, updated_at) VALUES (?1, ?2, ?3, 25, ?4, ?5)
             ON CONFLICT (chat_id) DO UPDATE SET lat = ?2, lng = ?3, lang = ?4, updated_at = ?5`
        ).bind(chat, lat, lng, lang, Date.now()).run();
        const { radius } = await db.prepare('SELECT radius FROM tg_subs WHERE chat_id = ?').bind(chat).first();
        const { results } = await db.prepare("SELECT id, title, lat, lng FROM posts WHERE kind = 'road' AND hidden = 0 AND paused = 0 AND expires_at > ? LIMIT 500").bind(Date.now()).all();
        const near = results.map((p) => ({ ...p, km: kilometers(lat, lng, p.lat, p.lng) })).filter((p) => p.km <= radius).sort((a, b) => a.km - b.km).slice(0, 5);
        const list = near.map((p) => `• ${lang === 'en' ? EN[p.title] || p.title : p.title} — ${Math.max(1, Math.round(p.km))} ${say.km}\n${origin}/#p=${p.id}`);
        await send(env, chat, [say.saved(radius), ...(list.length ? ['', say.nearby, ...list] : [])].join('\n'));
    } else if (text.startsWith('/start ')) {
        const link = await db.prepare('SELECT kind, ref FROM tg_codes WHERE code = ? AND created_at > ?').bind(text.slice(7).trim(), Date.now() - 86_400_000).first();
        if (link) {
            const table = link.kind === 'post' ? 'posts SET owner_tg' : 'requests SET tg';
            await db.batch([
                db.prepare(`UPDATE ${table} = ? WHERE id = ?`).bind(chat, link.ref),
                db.prepare('DELETE FROM tg_codes WHERE code = ?').bind(text.slice(7).trim()),
            ]);
        }
        await send(env, chat, link ? say.linked : say.expired, keyboard);
    } else if (text === '/stop') {
        await db.batch([
            db.prepare('DELETE FROM tg_subs WHERE chat_id = ?').bind(chat),
            db.prepare("UPDATE posts SET owner_tg = '' WHERE owner_tg = ?").bind(chat),
            db.prepare("UPDATE requests SET tg = '' WHERE tg = ?").bind(chat),
        ]);
        await send(env, chat, say.stopped, { reply_markup: { remove_keyboard: true } });
    } else if (text.startsWith('/radius')) {
        const km = Number(text.split(/\s+/)[1]);
        if (!RADII.includes(km)) await send(env, chat, `/radius ${RADII.join(' | ')}`);
        else {
            const done = await db.prepare('UPDATE tg_subs SET radius = ? WHERE chat_id = ? RETURNING chat_id').bind(km, chat).first();
            await send(env, chat, done ? say.radius(km) : say.needLocation, done ? undefined : keyboard);
        }
    } else {
        await send(env, chat, say.hello, keyboard);
    }
    return json({ ok: true });
}

/** تنبيه مشتركي تلجرام القريبين من طلب جديد */
export async function notifyNearby(db, env, post, origin) {
    if (!telegramEnabled(env)) return 0;
    const road = post.kind === 'road';
    const max = road ? 100 : CITY_KM;
    const dLat = max / 111.32;
    const dLng = max / (111.32 * Math.max(Math.cos((post.lat * Math.PI) / 180), 0.01));
    const today = Math.floor(Date.now() / 86_400_000);
    const { results } = await db.prepare(
        'SELECT chat_id, lat, lng, radius, lang FROM tg_subs WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ? AND (day <> ? OR sent < ?) LIMIT 1000'
    ).bind(post.lat - dLat, post.lat + dLat, post.lng - dLng, post.lng + dLng, today, DAILY_LIMIT).all();
    const list = results.map((s) => ({ ...s, km: kilometers(post.lat, post.lng, s.lat, s.lng) }))
        .filter((s) => s.km <= (road ? s.radius : Math.min(s.radius, CITY_KM)))
        .sort((a, b) => a.km - b.km).slice(0, 25);

    const sent = await Promise.allSettled(list.map(async (sub) => {
        const km = Math.max(1, Math.round(sub.km));
        const text = sub.lang === 'en'
            ? `${road ? 'Help needed nearby' : 'A neighbour needs'}: ${road ? EN[post.title] || post.title : post.title}\nAbout ${km} km from you\n${origin}/#p=${post.id}`
            : `${road ? 'فزعة قريبة' : 'جارك يحتاج'}: ${post.title}\nعلى بعد نحو ${km} كم منك\n${origin}/#p=${post.id}`;
        const result = await send(env, sub.chat_id, text);
        // 403: أوقف المستخدم البوت
        if (result.error_code === 403) await db.prepare('DELETE FROM tg_subs WHERE chat_id = ?').bind(sub.chat_id).run();
        else await db.prepare('UPDATE tg_subs SET sent = CASE WHEN day = ?1 THEN sent + 1 ELSE 1 END, day = ?1 WHERE chat_id = ?2').bind(today, sub.chat_id).run();
    }));
    return sent.filter((r) => r.status === 'fulfilled').length;
}
