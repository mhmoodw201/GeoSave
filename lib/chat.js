// طلبات التواصل والمحادثة المشفرة طرفاً لطرف: الخادم يخزن نصاً مشفراً ولا يملك مفاتيح فكه.
// (أسماء الطرفين وملاحظة الطلب ليست مشفرة لأنها تُراجع قبل القبول.)
import { HttpError, json, readJson } from './http.js';
import { sha256, visitorId, rateLimit } from './db.js';
import { number, clean } from './validate.js';
import { moderate } from './moderation.js';
import { kilometers } from './geo.js';
import { notifyOne } from './push.js';
import { telegramEnabled, send } from './telegram.js';

const MAX_REQUESTS = 30; // لكل إعلان
const MAX_MESSAGES = 500; // لكل محادثة
const PUBLIC_KEY = /^[A-Za-z0-9_-]{87}$/; // نقطة P-256 غير مضغوطة (65 بايت) بصيغة base64url
// الخادم لا يعرف نوع الرسالة المشفرة، فيحد الكبيرة منها (الصور) بحجمها وعددها
const TEXT_SEALED = 2000;
const IMAGE_SEALED = 200000;
const MAX_IMAGES = 15; // لكل محادثة
const SEALED = /^[A-Za-z0-9_-]{40,}$/;

function publicKey(value) {
    if (typeof value !== 'string' || !PUBLIC_KEY.test(value)) throw new HttpError(400, 'مفتاح التشفير غير صحيح. حدّث الصفحة وأعد المحاولة.');
    return value;
}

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
    moderate(name, note);
    const key = publicKey(body.key);
    // لا نخزن موقع الفازع: نحسب المسافة فقط
    let distance = null;
    if (body.lat !== undefined && body.lng !== undefined && post.precise) {
        distance = Math.round(kilometers(number(body.lat, 'الموقع', -90, 90), number(body.lng, 'الموقع', -180, 180), post.lat, post.lng) * 10) / 10;
    }

    // شبكات الجوال يشترك فيها كثيرون بعنوان واحد: نمنع تكرار الاسم نفسه، ونحد العدد لكل عنوان
    const counts = await db.prepare('SELECT COUNT(*) AS n, SUM(who = ?) AS mine, SUM(who = ? AND name = ?) AS repeated FROM requests WHERE post_id = ?')
        .bind(who, who, name, post.id).first();
    if (counts.repeated) throw new HttpError(409, 'أرسلت طلباً لهذا الإعلان من قبل.');
    if (counts.mine >= 3 || counts.n >= MAX_REQUESTS) throw new HttpError(429, 'وصل هذا الطلب للحد الأقصى من طلبات التواصل.');

    const id = crypto.randomUUID();
    const token = newToken();
    await db.batch([
        db.prepare(
            `INSERT INTO requests (id, post_id, token_hash, who, name, gender, note, distance, sub, lang, created_at, helper_key)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(id, post.id, await sha256(token), who, name, '', note, distance, await subId(body.pushEndpoint), body.lang === 'en' ? 'en' : 'ar', Date.now(), key),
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
        `SELECT id, name, note, distance, status, created_at AS createdAt FROM requests WHERE post_id = ?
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
        // نظرة لزر الإشعارات: لا تُحسب قراءة
        if (new URL(request.url).searchParams.has('peek')) {
            const read = role === 'owner' ? row.read_owner : row.read_helper;
            const { n } = await db.prepare('SELECT COUNT(*) AS n FROM messages WHERE request_id = ? AND sender <> ? AND id > ?').bind(id, role, read).first();
            return json({ status: row.status, post: { id: row.post_id, title: row.title, kind: row.kind }, unread: n });
        }
        const after = Number(new URL(request.url).searchParams.get('after')) || 0;
        const { results } = await db.prepare('SELECT id, sender, body, created_at FROM messages WHERE request_id = ? AND id > ? ORDER BY id LIMIT 500').bind(id, after).all();
        // علامة القراءة: ما وصل لهذا الطرف
        const mine = role === 'owner' ? 'read_owner' : 'read_helper';
        const latest = results.at(-1)?.id || 0;
        if (latest > row[mine]) await db.prepare(`UPDATE requests SET ${mine} = ? WHERE id = ?`).bind(latest, id).run();
        return json({
            role,
            status: row.status,
            post: { id: row.post_id, title: row.title, kind: row.kind },
            peer: role === 'owner' ? { name: row.name, distance: row.distance, note: row.note } : { name: row.owner_name },
            myKey: role === 'owner' ? row.owner_key : row.helper_key,
            peerKey: role === 'owner' ? row.helper_key : row.owner_key,
            peerRead: role === 'owner' ? row.read_helper : row.read_owner,
            messages: results.map((m) => ({ id: m.id, mine: m.sender === role, body: m.body, createdAt: m.created_at })),
        });
    }

    if (action === 'key' && method === 'POST') {
        const key = publicKey((await readJson(request, 512)).key);
        await db.prepare(`UPDATE requests SET ${role === 'owner' ? 'owner_key' : 'helper_key'} = ? WHERE id = ?`).bind(key, id).run();
        return json({ ok: true });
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
        await rateLimit(db, `msg:${id}:${role}`, 200, 3600);
        // لا يقبل إلا نصاً مشفراً: المحتوى يُفحص في جهاز المستلم
        const { sealed } = await readJson(request, IMAGE_SEALED + 100);
        if (typeof sealed !== 'string' || sealed.length > IMAGE_SEALED || !SEALED.test(sealed)) throw new HttpError(400, 'صيغة البيانات غير صحيحة.');
        const { n } = await db.prepare('SELECT COUNT(*) AS n FROM messages WHERE request_id = ?').bind(id).first();
        if (n >= MAX_MESSAGES) throw new HttpError(429, 'وصلت المحادثة لحدها الأقصى. شاركا الأرقام وأكملا هناك.');
        if (sealed.length > TEXT_SEALED) {
            const { images } = await db.prepare('SELECT COUNT(*) AS images FROM messages WHERE request_id = ? AND LENGTH(body) > ?').bind(id, TEXT_SEALED).first();
            if (images >= MAX_IMAGES) throw new HttpError(429, 'وصلت المحادثة للحد الأقصى من الصور.');
        }
        await db.prepare("INSERT INTO messages (request_id, sender, type, body, created_at) VALUES (?, ?, 'sealed', ?, ?)").bind(id, role, sealed, Date.now()).run();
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
