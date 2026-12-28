// طلبات التواصل والمحادثة: الرقم والموقع لا يظهران لأحد إلا عندما يشاركهما صاحبهما بعد القبول.
import { HttpError, json, readJson } from './http.js';
import { sha256, visitorId, rateLimit } from './db.js';
import { number, clean } from './validate.js';
import { moderate, hasLink } from './moderation.js';
import { normalizePhone } from '../public/assets/js/shared/text.js';
import { COUNTRIES } from '../public/assets/js/shared/data.js';
import { kilometers } from './geo.js';
import { notifyOne } from './push.js';
import { telegramEnabled, send } from './telegram.js';

const MAX_REQUESTS = 30; // لكل إعلان
const MAX_MESSAGES = 200; // لكل محادثة

const newToken = () => crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');

/** بصمة اشتراك الإشعارات على هذا الجهاز كما ترسلها الواجهة */
export async function subId(endpoint) {
    return typeof endpoint === 'string' && endpoint && endpoint.length <= 600 ? sha256(endpoint) : '';
}

/** حذف إعلان وكل ما يتعلق به فوراً (ومنه أي موقع أو رقم شورك في محادثاته) */
export function removePosts(db, where, value) {
    const posts = `SELECT id FROM posts WHERE ${where} = ?`;
    return db.batch([
        db.prepare(`DELETE FROM messages WHERE request_id IN (SELECT id FROM requests WHERE post_id IN (${posts}))`).bind(value),
        db.prepare(`DELETE FROM requests WHERE post_id IN (${posts})`).bind(value),
        db.prepare(`DELETE FROM reports WHERE post_id IN (${posts})`).bind(value),
        db.prepare(`DELETE FROM posts WHERE ${where} = ?`).bind(value),
    ]);
}

async function alert(context, target, ar, en, url) {
    const { env } = context;
    const db = env.DB;
    const origin = new URL(context.request.url).origin;
    const tasks = [];
    if (target.sub) tasks.push(notifyOne(db, env, target.sub, { ar, en, url }, origin));
    if (target.tg && telegramEnabled(env)) {
        tasks.push(send(env, target.tg, `${target.lang === 'en' ? en.join('\n') : ar.join('\n')}\n${origin}${url}`));
    }
    if (tasks.length) context.waitUntil(Promise.allSettled(tasks));
}

export async function createRequest(context, post) {
    const { request, env } = context;
    const db = env.DB;
    const body = await readJson(request, 4096);
    const who = await visitorId(db, env, request);
    await rateLimit(db, `ask:${who}`, 10, 3600);

    const name = clean(body.name, 'الاسم', { min: 2, max: 40 });
    const note = clean(body.note, 'ملاحظة', { max: 140 });
    if (body.gender !== 'm' && body.gender !== 'f') throw new HttpError(400, 'اختر: ذكر أو أنثى.');
    moderate(name, note);
    // لا نخزن موقع الفازع: نحسب المسافة فقط
    let distance = null;
    if (body.lat !== undefined && body.lng !== undefined && post.precise) {
        distance = Math.round(kilometers(number(body.lat, 'الموقع', -90, 90), number(body.lng, 'الموقع', -180, 180), post.lat, post.lng) * 10) / 10;
    }

    const counts = await db.prepare('SELECT COUNT(*) AS n, SUM(who = ?) AS mine FROM requests WHERE post_id = ?').bind(who, post.id).first();
    if (counts.mine) throw new HttpError(409, 'أرسلت طلباً لهذا الإعلان من قبل.');
    if (counts.n >= MAX_REQUESTS) throw new HttpError(429, 'وصل هذا الطلب للحد الأقصى من طلبات التواصل.');

    const id = crypto.randomUUID();
    const token = newToken();
    await db.batch([
        db.prepare(
            `INSERT INTO requests (id, post_id, token_hash, who, name, gender, note, distance, sub, lang, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(id, post.id, await sha256(token), who, name, body.gender, note, distance, await subId(body.pushEndpoint), body.lang === 'en' ? 'en' : 'ar', Date.now()),
        db.prepare('UPDATE posts SET contacts = contacts + 1 WHERE id = ?').bind(post.id),
    ]);
    await alert(context, { sub: post.owner_sub, tg: post.owner_tg, lang: post.owner_lang },
        [`طلب تواصل من ${name}`, `على إعلانك: ${post.title}`], [`Contact request from ${name}`, 'Open to accept or decline'], `/chat#post=${post.id}`);
    return json({ id, token }, 201);
}

/** قائمة الطلبات لصاحب الإعلان */
export async function listRequests(context, postId) {
    const { request, env } = context;
    const db = env.DB;
    const sub = await subId(request.headers.get('X-Push-Endpoint'));
    if (sub) await db.prepare('UPDATE posts SET owner_sub = ? WHERE id = ?').bind(sub, postId).run();
    const post = await db.prepare('SELECT id, kind, title FROM posts WHERE id = ?').bind(postId).first();
    const { results } = await db.prepare(
        `SELECT id, name, gender, note, distance, status, created_at AS createdAt FROM requests WHERE post_id = ?
         ORDER BY status = 'accepted' DESC, status = 'pending' DESC, distance IS NULL, distance, created_at`
    ).bind(postId).all();
    return json({ post, items: results });
}

/** صاحب الإعلان برمز الإدارة، أو الفازع برمز طلبه */
async function open(context, id) {
    const { request, env } = context;
    const db = env.DB;
    const row = await db.prepare(
        `SELECT r.*, p.title, p.kind, p.phone AS owner_phone, p.contact_name AS owner_name, p.token_hash AS owner_hash,
         p.owner_sub, p.owner_tg, p.owner_lang, p.country, p.hidden
         FROM requests r JOIN posts p ON p.id = r.post_id WHERE r.id = ? AND p.expires_at > ?`
    ).bind(id, Date.now()).first();
    if (!row) throw new HttpError(404, 'المحادثة انتهت أو حُذفت.');
    const manage = request.headers.get('X-Manage-Token');
    const chat = request.headers.get('X-Chat-Token');
    if (manage && (await sha256(manage)) === row.owner_hash) return { row, role: 'owner' };
    if (chat && (await sha256(chat)) === row.token_hash) {
        if (row.hidden) throw new HttpError(404, 'المحادثة انتهت أو حُذفت.');
        return { row, role: 'helper' };
    }
    throw new HttpError(403, 'غير مسموح.');
}

export async function thread(context, id, action) {
    const { request, env } = context;
    const db = env.DB;
    const method = request.method;
    await rateLimit(db, `chat:${await visitorId(db, env, request)}`, 3000, 3600);
    const { row, role } = await open(context, id);
    const peer = role === 'owner' ? { sub: row.sub, tg: row.tg, lang: row.lang } : { sub: row.owner_sub, tg: row.owner_tg, lang: row.owner_lang };
    // رابط المحادثة عند الطرف الآخر: صاحب الإعلان يحتاج رقم إعلانه ليُعرف رمزه على جهازه
    const peerUrl = role === 'owner' ? `/chat#r=${id}` : `/chat#r=${id}&post=${row.post_id}`;
    const myName = role === 'owner' ? row.owner_name : row.name;

    if (!action && method === 'GET') {
        const sub = await subId(request.headers.get('X-Push-Endpoint'));
        if (sub && sub !== (role === 'owner' ? row.owner_sub : row.sub)) {
            await db.prepare(role === 'owner' ? 'UPDATE posts SET owner_sub = ? WHERE id = ?' : 'UPDATE requests SET sub = ? WHERE id = ?')
                .bind(sub, role === 'owner' ? row.post_id : id).run();
        }
        const after = Number(new URL(request.url).searchParams.get('after')) || 0;
        const { results } = await db.prepare('SELECT id, sender, type, body, created_at FROM messages WHERE request_id = ? AND id > ? ORDER BY id LIMIT 200').bind(id, after).all();
        return json({
            role,
            status: row.status,
            post: { id: row.post_id, title: row.title, kind: row.kind, country: row.country },
            peer: role === 'owner' ? { name: row.name, gender: row.gender, distance: row.distance, note: row.note } : { name: row.owner_name },
            messages: results.map((m) => ({ id: m.id, mine: m.sender === role, type: m.type, body: m.body, createdAt: m.created_at })),
        });
    }

    if (action === 'status' && method === 'POST') {
        if (role !== 'owner') throw new HttpError(403, 'غير مسموح.');
        const { status } = await readJson(request, 256);
        if (status !== 'accepted' && status !== 'declined') throw new HttpError(400, 'خيار تصفية غير معروف.');
        const statements = [db.prepare('UPDATE requests SET status = ? WHERE id = ?').bind(status, id)];
        // طلب واحد مقبول في الوقت نفسه
        if (status === 'accepted') statements.unshift(db.prepare("UPDATE requests SET status = 'declined' WHERE post_id = ? AND status = 'accepted' AND id <> ?").bind(row.post_id, id));
        await db.batch(statements);
        if (status === 'accepted') {
            await alert(context, peer, [`قبل ${row.owner_name} طلبك`, row.title], [`${row.owner_name} accepted your request`, 'Open the chat'], peerUrl);
        }
        return json({ status });
    }

    if (action === 'messages' && method === 'POST') {
        if (row.status !== 'accepted') throw new HttpError(403, 'المحادثة تفتح بعد قبول الطلب.');
        await rateLimit(db, `msg:${id}:${role}`, 120, 3600);
        const input = await readJson(request, 4096);
        let value;
        if (input.type === 'text') {
            value = clean(input.text, 'الرسالة', { min: 1, max: 500 });
            if (hasLink(value)) throw new HttpError(400, 'لا يُسمح بالروابط داخل المحادثة.');
        } else if (input.type === 'location') {
            value = `${number(input.lat, 'الموقع', -90, 90).toFixed(5)},${number(input.lng, 'الموقع', -180, 180).toFixed(5)}`;
        } else if (input.type === 'phone') {
            // صاحب الإعلان يشارك رقم إعلانه، والفازع يكتب رقمه
            const dial = COUNTRIES.find((c) => c.code === row.country)?.dial || '';
            value = role === 'owner' ? row.owner_phone : typeof input.phone === 'string' && input.phone.length <= 25 ? normalizePhone(input.phone, dial) : null;
            if (!value) throw new HttpError(400, 'رقم الجوال غير صحيح.');
        } else {
            throw new HttpError(400, 'صيغة البيانات غير صحيحة.');
        }
        const { n } = await db.prepare('SELECT COUNT(*) AS n FROM messages WHERE request_id = ?').bind(id).first();
        if (n >= MAX_MESSAGES) throw new HttpError(429, 'وصلت المحادثة لحدها الأقصى. شاركا الأرقام وأكملا هناك.');
        await db.prepare('INSERT INTO messages (request_id, sender, type, body, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, role, input.type, value, Date.now()).run();
        // تنبيه واحد كل دقيقتين لكل اتجاه حتى لا تتحول المحادثة إلى إزعاج
        const quiet = await rateLimit(db, `dm:${id}:${role}`, 1, 120).then(() => false, () => true);
        // نص الرسالة لا يخرج في التنبيه
        if (!quiet) await alert(context, peer, [`رسالة جديدة من ${myName}`], [`New message from ${myName}`], peerUrl);
        return json({ ok: true }, 201);
    }

    // الفازع يسحب طلبه
    if (!action && method === 'DELETE') {
        if (role !== 'helper') throw new HttpError(403, 'غير مسموح.');
        await db.batch([
            db.prepare('DELETE FROM messages WHERE request_id = ?').bind(id),
            db.prepare('DELETE FROM requests WHERE id = ?').bind(id),
        ]);
        return json({ ok: true });
    }
    throw new HttpError(404, 'المسار غير موجود.');
}
