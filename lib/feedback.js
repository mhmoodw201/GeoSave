// اقتراحات المستخدمين: تُحفظ في القاعدة وتُرسل عبر EmailJS من الخادم.
// المفاتيح أسرار في إعدادات Cloudflare، وعنوان المستلم محفوظ في قالب EmailJS فقط.
import { HttpError, json, readJson } from './http.js';
import { rateLimit, visitorId } from './db.js';
import { clean } from './validate.js';

const KINDS = { idea: 'اقتراح', problem: 'مشكلة', thanks: 'شكر' };
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/;
const configured = (env) => env.EMAILJS_SERVICE_ID && env.EMAILJS_TEMPLATE_ID && env.EMAILJS_PUBLIC_KEY && env.EMAILJS_PRIVATE_KEY;

/** القالب في EmailJS (docs/emailjs-template.html) يعرض المتغيرات بقوسين {{}} فيعقّم النص */
async function deliver(env, db, id, entry) {
    const response = await fetch(`${env.EMAILJS_API || 'https://api.emailjs.com'}/api/v1.0/email/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            service_id: env.EMAILJS_SERVICE_ID,
            template_id: env.EMAILJS_TEMPLATE_ID,
            user_id: env.EMAILJS_PUBLIC_KEY,
            accessToken: env.EMAILJS_PRIVATE_KEY,
            template_params: {
                kind: KINDS[entry.kind],
                message: entry.message,
                name: entry.name || 'بلا اسم',
                reply: entry.reply || 'لم يترك وسيلة للرد',
                reply_to: EMAIL.test(entry.reply) ? entry.reply : '',
            },
        }),
        signal: AbortSignal.timeout(8000),
    });
    // الرسالة محفوظة في القاعدة على أي حال؛ نسجل الفشل دون محتواها
    if (!response.ok) return console.error('feedback email failed', response.status);
    await db.prepare('UPDATE feedback SET sent = 1 WHERE id = ?').bind(id).run();
}

export async function createFeedback(context) {
    const { request, env } = context;
    const db = env.DB;
    const body = await readJson(request, 8192);
    // حقل فخ: البرامج الآلية تملؤه
    if (body.website) return json({ ok: true }, 201);
    if (!Object.hasOwn(KINDS, body.kind)) throw new HttpError(400, 'صيغة البيانات غير صحيحة.');
    const entry = {
        kind: body.kind,
        message: clean(body.message, 'الرسالة', { min: 10, max: 1500 }),
        name: clean(body.name, 'الاسم', { max: 40 }),
        reply: clean(body.reply, 'وسيلة الرد', { max: 80 }),
    };
    await rateLimit(db, `feedback:${await visitorId(db, env, request)}`, 3, 3600);
    // سقف عام يحمي صندوق البريد وحصة الإرسال المجانية
    await rateLimit(db, 'feedback-global', 80, 86400);
    const id = crypto.randomUUID();
    await db.prepare('INSERT INTO feedback (id, kind, message, name, reply, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, entry.kind, entry.message, entry.name, entry.reply, Date.now()).run();
    if (configured(env)) {
        context.waitUntil(deliver(env, db, id, entry).catch(() => console.error('feedback email unreachable')));
    }
    return json({ ok: true }, 201);
}
