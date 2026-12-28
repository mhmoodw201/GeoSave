// اقتراحات المستخدمين: تُحفظ في القاعدة وتُرسل لبريد صاحب المنصة.
// البريد ومفتاح الإرسال سران في إعدادات Cloudflare، ولا يظهران في الكود أو للمتصفح.
import { HttpError, json, readJson } from './http.js';
import { rateLimit, visitorId } from './db.js';
import { clean } from './validate.js';

const KINDS = { idea: 'اقتراح', problem: 'مشكلة', thanks: 'شكر' };
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/;
const escape = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function html({ kind, message, name, reply }) {
    const row = (label, value) => value ? `<tr><td style="padding:4px 0;color:#5b6b69">${label}</td><td style="padding:4px 12px" dir="auto">${escape(value)}</td></tr>` : '';
    return `<!doctype html><html lang="ar" dir="rtl"><body style="margin:0;background:#f4f7f7;font-family:Tahoma,Arial,sans-serif;color:#14211f">
<div style="max-width:560px;margin:24px auto;background:#fff;border:1px solid #dfe7e6;border-radius:14px;overflow:hidden">
<div style="background:#0f766e;color:#fff;padding:18px 24px"><div style="font-size:22px;font-weight:bold">فزعة</div><div style="font-size:13px;opacity:.85">الناس للناس</div></div>
<div style="padding:24px"><p style="margin:0 0 12px;font-weight:bold">${KINDS[kind]} جديد من المنصة</p>
<div dir="auto" style="white-space:pre-wrap;line-height:1.8;background:#f4f7f7;border-radius:10px;padding:14px 16px">${escape(message)}</div>
<table style="margin-top:14px;font-size:14px">${row('الاسم', name)}${row('للرد', reply)}</table></div></div></body></html>`;
}

async function deliver(env, db, id, entry) {
    const response = await fetch(`${env.RESEND_API || 'https://api.resend.com'}/emails`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            from: env.FEEDBACK_FROM || 'Fazaa <onboarding@resend.dev>',
            to: [env.FEEDBACK_EMAIL],
            subject: `فزعة: ${KINDS[entry.kind]} جديد`,
            text: [entry.message, entry.name && `الاسم: ${entry.name}`, entry.reply && `للرد: ${entry.reply}`].filter(Boolean).join('\n\n'),
            html: html(entry),
            ...(EMAIL.test(entry.reply) ? { reply_to: entry.reply } : {}),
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
    if (env.RESEND_API_KEY && env.FEEDBACK_EMAIL) {
        context.waitUntil(deliver(env, db, id, entry).catch(() => console.error('feedback email unreachable')));
    }
    return json({ ok: true }, 201);
}
