// واجهة فزعة البرمجية على Cloudflare Pages Functions.
// لا حسابات ولا كلمات مرور: لكل إعلان رمز إدارة سري يُعرض لصاحبه مرة واحدة ونخزن بصمته فقط.
import { HttpError, SECURITY_HEADERS, json, readJson } from '../../lib/http.js';
import { ensureSchema, sha256, visitorId, rateLimit, cleanup } from '../../lib/db.js';
import { nearestPlace } from '../../lib/places.js';
import { parsePost, number } from '../../lib/validate.js';
import { CITY_KINDS, CATEGORIES, ROAD_PROBLEMS, ROAD_HOURS, EXPIRY_DAYS } from '../../public/assets/js/shared/data.js';
import { searchable } from '../../public/assets/js/shared/text.js';
import { vapidKeys, subscribe, unsubscribe, recipients, notify, cleanupSubs } from '../../lib/push.js';
import { kilometers, locationMismatch, connection } from '../../lib/geo.js';
import { createFeedback } from '../../lib/feedback.js';
import { createRequest, listRequests, thread, removePosts, subId } from '../../lib/chat.js';
import { webhook, setup, botName, linkFor, notifyNearby } from '../../lib/telegram.js';

const DAY = 86_400_000;
const lifetime = (kind) => (kind === 'road' ? ROAD_HOURS * 3_600_000 : EXPIRY_DAYS * DAY);
const PAGE = 24;
const ROAD_CONTACT_CAP = 30; // للطلبات العامة
// طلب الفزعة يحتاج بلاغات أكثر حتى لا يخفي قلة طلباً لشخص عالق
const HIDE_AFTER = { road: 5, city: 3 };
const COLUMNS = 'id, kind, category, title, description, country, city, area, precise, contact_name, created_at, expires_at, image IS NOT NULL AS has_image, public_contact';

function publicPost(row, distance) {
    return {
        id: row.id,
        kind: row.kind,
        category: row.category,
        title: row.title,
        description: row.description,
        country: row.country,
        city: row.city,
        area: row.area,
        name: row.contact_name,
        precise: Boolean(row.precise),
        open: Boolean(row.public_contact),
        image: row.has_image ? `/api/posts/${row.id}/image` : null,
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        ...(distance === undefined ? {} : { distance: Math.round(distance * 10) / 10 }),
    };
}

/** الإعلان الظاهر للعامة: غير مخفي ولا موقوف ولا منتهٍ */
async function findPost(db, id, columns = COLUMNS) {
    const row = await db.prepare(`SELECT ${columns} FROM posts WHERE id = ? AND hidden = 0 AND paused = 0 AND expires_at > ? AND kind <> 'rent'`).bind(id, Date.now()).first();
    if (!row) throw new HttpError(404, 'الإعلان غير موجود أو انتهت مدته.');
    return row;
}

async function requireOwner(db, request, id) {
    const token = request.headers.get('X-Manage-Token') || '';
    const row = await db.prepare('SELECT token_hash FROM posts WHERE id = ?').bind(id).first();
    if (!row) throw new HttpError(404, 'الإعلان غير موجود.');
    if (!token || (await sha256(token)) !== row.token_hash) throw new HttpError(403, 'رمز الإدارة غير صحيح.');
}

async function requireAdmin(db, env, request) {
    await rateLimit(db, `admin:${await visitorId(db, env, request)}`, 60, 3600);
    const expected = env.ADMIN_TOKEN || '';
    const given = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
    if (expected.length < 16 || (await sha256(given)) !== (await sha256(expected))) throw new HttpError(403, 'غير مسموح.');
}

/** تحقق Cloudflare Turnstile (اختياري: يعمل عند ضبط المفتاحين) */
async function verifyHuman(env, request, token) {
    if (!env.TURNSTILE_SECRET || !env.TURNSTILE_SITE_KEY) return;
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: String(token || ''), remoteip: request.headers.get('CF-Connecting-IP') || '' }),
    });
    const result = await response.json().catch(() => ({}));
    if (!result.success) throw new HttpError(400, 'تعذر التحقق من أنك لست برنامجاً آلياً. أعد المحاولة.');
}

async function search(db, url) {
    const q = url.searchParams;
    const lat = number(q.get('lat'), 'lat', -90, 90);
    const lng = number(q.get('lng'), 'lng', -180, 180);
    const road = q.get('section') === 'road';
    const radius = number(q.get('radius') || (road ? '25' : '5'), 'radius', 1, road ? 100 : 50);
    const page = Math.floor(number(q.get('page') || '1', 'page', 1, 100));

    const dLat = radius / 111.32;
    const cos = Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
    const dLng = radius / (111.32 * cos);
    // الإعلان الذي لم يحدد صاحبه موقعه يظهر لكل من يبحث في مدينته مهما كانت المسافة
    const country = (q.get('country') || '').slice(0, 2);
    const city = (q.get('city') || '').slice(0, 60);
    const where = [road ? "kind = 'road'" : "kind NOT IN ('road', 'rent')", 'hidden = 0', 'paused = 0', 'expires_at > ?', '((lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?) OR (precise = 0 AND country = ? AND city = ?))'];
    const params = [Date.now(), lat - dLat, lat + dLat, lng - dLng, lng + dLng, country, city];

    for (const [name, allowed] of [['kind', road ? {} : CITY_KINDS], ['category', road ? ROAD_PROBLEMS : CATEGORIES]]) {
        const value = q.get(name);
        if (!value) continue;
        if (!Object.prototype.hasOwnProperty.call(allowed, value)) throw new HttpError(400, 'خيار تصفية غير معروف.');
        where.push(`${name} = ?`);
        params.push(value);
    }
    // حد أقصى 3 كلمات حتى يبقى الاستعلام خفيفاً
    for (const word of searchable((q.get('q') || '').slice(0, 40)).split(' ').filter(Boolean).slice(0, 3)) {
        where.push('instr(search, ?) > 0');
        params.push(word);
    }

    const { results } = await db.prepare(
        `SELECT ${COLUMNS}, lat, lng FROM posts WHERE ${where.join(' AND ')}
         ORDER BY precise DESC, (lat - ?) * (lat - ?) + (lng - ?) * (lng - ?) * ?, created_at DESC LIMIT 1000`
    ).bind(...params, lat, lat, lng, lng, cos * cos).all();

    const near = results.map((row) => [row, kilometers(lat, lng, row.lat, row.lng)])
        .filter(([row, d]) => d <= radius || (!row.precise && row.country === country && row.city === city));
    return json({
        items: near.slice((page - 1) * PAGE, page * PAGE).map(([row, d]) => publicPost(row, d)),
        total: near.length,
        hasMore: near.length > page * PAGE,
    });
}

async function create(db, env, request, context) {
    const body = await readJson(request, 260 * 1024);
    // حقل فخ مخفي: يملؤه البرنامج الآلي فقط
    if (body.website) throw new HttpError(400, 'تعذر نشر الإعلان.');
    await verifyHuman(env, request, body.turnstile);
    const post = parsePost(body);
    const known = post.country;
    // بعيداً عن المدن المعروفة تُؤخذ الدولة من الاتصال، ثم من مفتاح الرقم
    post.country = known || connection(env, request)?.country || String(body.phoneCountry || '').slice(0, 2);
    // طلب الطريق لا نحجبه: من تعطل قد يكون متجولاً (التجوال يظهر اتصاله من دولته)
    if (post.kind !== 'road' && locationMismatch(env, request, post.lat, post.lng, known)) {
        throw new HttpError(403, 'موقعك لا يطابق اتصالك بالإنترنت. أوقف VPN ثم أعد تحديد موقعك.');
    }

    const who = await visitorId(db, env, request);
    await rateLimit(db, `post-hour:${who}`, 10, 3600);
    await rateLimit(db, `post-day:${who}`, 30, 86400);
    // سقف عام يحمي الحصة المجانية من هجوم من عناوين كثيرة
    await rateLimit(db, 'post-global', Number(env.GLOBAL_POSTS_PER_HOUR) || 300, 3600);

    if (await db.prepare('SELECT 1 FROM blocked WHERE phone = ?').bind(await sha256(post.phone)).first()) {
        throw new HttpError(403, 'هذا الرقم محظور من النشر لمخالفة الشروط.');
    }
    // إعلان واحد لكل رقم في الوقت نفسه، وطلب طريق واحد مستقل عنه حتى لا يُحرم عالق من المساعدة
    const road = post.kind === 'road';
    const active = await db.prepare(`SELECT 1 FROM posts WHERE phone = ? AND expires_at > ? AND kind ${road ? '=' : '<>'} 'road'`).bind(post.phone, Date.now()).first();
    if (active) {
        throw new HttpError(429, road ? 'لديك طلب فزعة نشط. أوقفه أولاً من «إعلاناتي».' : 'لكل شخص إعلان واحد في الوقت نفسه. احذف إعلانك الحالي من «إعلاناتي» أولاً.');
    }

    const id = crypto.randomUUID();
    const token = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
    const now = Date.now();
    await db.prepare(
        `INSERT INTO posts (id, kind, category, title, description, search, country, city, area, lat, lng, precise,
         contact_name, phone, whatsapp, phone_call, image, image_type, token_hash, created_at, expires_at, owner_sub, owner_lang, public_contact)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
        id, post.kind, post.category, post.title, post.description, searchable(`${post.title} ${post.description} ${post.area} ${post.city}`),
        post.country, post.city, post.area, post.lat, post.lng, Number(post.precise),
        post.contactName, post.phone, Number(post.whatsapp), Number(post.call), post.bytes, post.type,
        await sha256(token), now, now + lifetime(post.kind), await subId(body.pushEndpoint), body.lang === 'en' ? 'en' : 'ar', Number(post.open)
    ).run();

    // ننبه القريبين بطلبات الفزعة وطلبات الجيران (لا العروض)، بحد لكل ناشر حتى لا تتحول لإزعاج
    let near = [];
    if (post.kind === 'road' || post.kind === 'request') {
        const allowed = await rateLimit(db, `push:${who}`, 3, 3600).then(() => true, (error) => {
            if (error.status === 429) return false;
            throw error;
        });
        const own = typeof body.pushEndpoint === 'string' ? body.pushEndpoint : '';
        if (allowed) near = await recipients(db, env, post, kilometers, own);
        const origin = new URL(request.url).origin;
        context.waitUntil(Promise.all([
            notify(db, env, { ...post, id }, near, origin),
            allowed ? notifyNearby(db, env, { ...post, id }, origin) : null,
        ]).catch((error) => console.error('push', error)));
    }

    context.waitUntil(Promise.all([cleanup(db), cleanupSubs(db)]));
    return json({ id, token, expiresAt: now + lifetime(post.kind), notified: near.length }, 201);
}

async function route(context) {
    const { request, env } = context;
    const url = new URL(request.url);
    const method = request.method;
    const path = url.pathname.replace(/^\/api/, '').replace(/\/$/, '');

    if (!env.DB) throw new HttpError(503, 'قاعدة البيانات غير مربوطة. أضف ربط D1 باسم DB في إعدادات المشروع.');
    const db = env.DB;
    await ensureSchema(db);

    // تلجرام يتحقق منه برمزه السري لا بترويسات المتصفح
    if (path === '/telegram' && method === 'POST') return webhook(db, env, request);

    // حماية الطلبات المعدِّلة من المواقع الأخرى
    if (method !== 'GET') {
        const origin = request.headers.get('Origin');
        if ((origin && origin !== url.origin) || request.headers.get('X-Requested-With') !== 'Fazaa') {
            throw new HttpError(403, 'طلب غير مسموح.');
        }
    }

    if (method === 'GET' && path === '/config') {
        return json({ turnstileSiteKey: env.TURNSTILE_SECRET ? env.TURNSTILE_SITE_KEY || null : null, pushKey: (await vapidKeys(db)).publicKey, telegram: await botName(db, env) });
    }
    if (path === '/push' && (method === 'POST' || method === 'DELETE')) {
        await rateLimit(db, `sub:${await visitorId(db, env, request)}`, 60, 3600);
        const body = await readJson(request, 2048);
        if (method === 'POST') await subscribe(db, env, body, await visitorId(db, env, request));
        else await unsubscribe(db, body);
        return json({ ok: true });
    }
    if (path === '/feedback' && method === 'POST') return createFeedback(context);
    // دولة الاتصال لاختيار مفتاح الرقم ورقم الطوارئ خارج المدن المعروفة
    if (path === '/where' && method === 'GET') {
        const [lat, lng] = [url.searchParams.get('lat'), url.searchParams.get('lng')];
        const place = lat && lng ? nearestPlace({ lat: number(lat, 'lat', -90, 90), lng: number(lng, 'lng', -180, 180) }) : { country: '', city: '' };
        return json({ country: place.country || connection(env, request)?.country || '', city: place.city });
    }
    if (path === '/posts' && method === 'GET') return search(db, url);
    if (path === '/posts' && method === 'POST') return create(db, env, request, context);

    const match = path.match(/^\/posts\/([0-9a-f-]{36})(?:\/(image|contact|requests|telegram|report|renew|pause))?$/);
    if (match) {
        const [, id, action] = match;
        if (!action && method === 'GET') {
            // صاحب الإعلان يراه حتى لو أوقفه، مع عدد من طلبوا التواصل
            if (request.headers.get('X-Manage-Token')) {
                await rateLimit(db, `manage:${await visitorId(db, env, request)}`, 300, 3600);
                await requireOwner(db, request, id);
                const row = await db.prepare(`SELECT ${COLUMNS}, phone, paused, contacts, hidden, (SELECT COUNT(*) FROM requests WHERE post_id = posts.id AND status = 'pending') AS pending,
                    (SELECT id FROM requests WHERE post_id = posts.id AND status = 'accepted') AS chat,
                    (SELECT COUNT(*) FROM messages m JOIN requests r ON r.id = m.request_id WHERE r.post_id = posts.id AND r.status = 'accepted' AND m.sender = 'helper' AND m.id > r.read_owner) AS unread
                    FROM posts WHERE id = ?`).bind(id).first();
                return json({ item: { ...publicPost(row), paused: Boolean(row.paused), hidden: Boolean(row.hidden), expired: row.expires_at <= Date.now(), contacts: row.contacts, pending: row.pending, chat: row.chat, unread: row.unread, phone: row.phone } });
            }
            return json({ item: publicPost(await findPost(db, id)) });
        }
        if (action === 'pause' && method === 'POST') {
            await rateLimit(db, `manage:${await visitorId(db, env, request)}`, 300, 3600);
            await requireOwner(db, request, id);
            const paused = (await readJson(request, 256)).paused === true;
            await db.prepare('UPDATE posts SET paused = ? WHERE id = ?').bind(Number(paused), id).run();
            return json({ paused });
        }
        if (!action && method === 'DELETE') {
            await rateLimit(db, `manage:${await visitorId(db, env, request)}`, 300, 3600);
            await requireOwner(db, request, id);
            await removePosts(db, 'id', id);
            return json({ ok: true });
        }
        if (action === 'renew' && method === 'POST') {
            await rateLimit(db, `manage:${await visitorId(db, env, request)}`, 300, 3600);
            await requireOwner(db, request, id);
            const { kind } = await db.prepare('SELECT kind FROM posts WHERE id = ?').bind(id).first();
            const expiresAt = Date.now() + lifetime(kind);
            await db.prepare('UPDATE posts SET expires_at = ? WHERE id = ?').bind(expiresAt, id).run();
            return json({ expiresAt });
        }
        if (action === 'image' && method === 'GET') {
            const row = await findPost(db, id, 'image, image_type');
            if (!row.image) throw new HttpError(404, 'لا توجد صورة.');
            return new Response(new Uint8Array(row.image), {
                headers: { ...SECURITY_HEADERS, 'Content-Type': row.image_type, 'Cache-Control': 'public, max-age=3600' },
            });
        }
        // الإعلان العام فقط: صاحبه اختار إظهار رقمه، بحد يمنع سحب الأرقام آلياً
        if (action === 'contact' && method === 'POST') {
            const who = await visitorId(db, env, request);
            await rateLimit(db, `contact:${who}`, 40, 3600);
            const row = await findPost(db, id, 'kind, contacts, contact_name, phone, lat, lng, public_contact');
            if (!row.public_contact) throw new HttpError(403, 'هذا الإعلان خاص: أرسل طلب تواصل.');
            if (row.kind === 'road') {
                await rateLimit(db, `road-contact:${who}`, 10, 3600);
                if (row.contacts >= ROAD_CONTACT_CAP) throw new HttpError(429, 'وصل هذا الطلب للحد الأقصى من طلبات التواصل.');
            }
            await db.prepare('UPDATE posts SET contacts = contacts + 1 WHERE id = ?').bind(id).run();
            return json({ name: row.contact_name, phone: row.phone, ...(row.kind === 'road' ? { lat: row.lat, lng: row.lng } : {}) });
        }
        // الإعلان الخاص: الفازع يرسل طلباً وصاحب الإعلان يقرر
        if (action === 'requests' && method === 'POST') {
            const post = await findPost(db, id, 'id, title, lat, lng, precise, owner_sub, owner_tg, owner_lang, public_contact');
            if (post.public_contact) throw new HttpError(409, 'هذا الإعلان عام: تواصل مباشرة.');
            return createRequest(context, post);
        }
        if (action === 'requests' && method === 'GET') {
            await rateLimit(db, `chat:${await visitorId(db, env, request)}`, 3000, 3600);
            await requireOwner(db, request, id);
            return listRequests(context, id);
        }
        if (action === 'telegram' && method === 'POST') {
            await rateLimit(db, `manage:${await visitorId(db, env, request)}`, 300, 3600);
            await requireOwner(db, request, id);
            return json({ url: await linkFor(db, env, 'post', id) });
        }
        if (action === 'report' && method === 'POST') {
            const body = await readJson(request, 2048);
            const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
            const who = await visitorId(db, env, request);
            await rateLimit(db, `report:${who}`, 20, 86400);
            const { kind } = await findPost(db, id, 'kind');
            const threshold = HIDE_AFTER[kind === 'road' ? 'road' : 'city'];
            await db.batch([
                db.prepare('INSERT OR IGNORE INTO reports (post_id, who, reason, created_at) VALUES (?, ?, ?, ?)').bind(id, who, reason, Date.now()),
                db.prepare(`UPDATE posts SET reports = (SELECT COUNT(*) FROM reports WHERE post_id = ?1),
                    hidden = (SELECT COUNT(*) FROM reports WHERE post_id = ?1) >= ${threshold} WHERE id = ?1`).bind(id),
            ]);
            return json({ ok: true });
        }
    }

    const chat = path.match(/^\/requests\/([0-9a-f-]{36})(?:\/(status|messages|key|telegram))?$/);
    if (chat) {
        const [, id, action] = chat;
        if (action === 'telegram' && method === 'POST') {
            await rateLimit(db, `manage:${await visitorId(db, env, request)}`, 300, 3600);
            const row = await db.prepare('SELECT token_hash FROM requests WHERE id = ?').bind(id).first();
            if (!row || (await sha256(request.headers.get('X-Chat-Token') || '')) !== row.token_hash) throw new HttpError(403, 'غير مسموح.');
            return json({ url: await linkFor(db, env, 'request', id) });
        }
        return thread(context, id, action);
    }

    if (path === '/admin/telegram' && method === 'POST') {
        await requireAdmin(db, env, request);
        return json({ bot: await setup(db, env, url.origin) });
    }

    // الإشراف
    if (path === '/admin/feedback' && method === 'GET') {
        await requireAdmin(db, env, request);
        const { results } = await db.prepare('SELECT id, kind, message, name, reply, sent, created_at AS createdAt FROM feedback ORDER BY created_at DESC LIMIT 100').all();
        return json({ items: results });
    }
    const note = path.match(/^\/admin\/feedback\/([0-9a-f-]{36})$/);
    if (note && method === 'DELETE') {
        await requireAdmin(db, env, request);
        await db.prepare('DELETE FROM feedback WHERE id = ?').bind(note[1]).run();
        return json({ ok: true });
    }
    if (path === '/admin/reports' && method === 'GET') {
        await requireAdmin(db, env, request);
        const { results } = await db.prepare(
            `SELECT id, title, description, contact_name, phone, city, reports, hidden,
             (SELECT group_concat(reason, ' | ') FROM reports r WHERE r.post_id = posts.id) AS reasons
             FROM posts WHERE reports > 0 ORDER BY reports DESC, created_at DESC LIMIT 100`
        ).all();
        return json({ items: results });
    }
    const admin = path.match(/^\/admin\/posts\/([0-9a-f-]{36})(\/restore|\/block)?$/);
    if (admin) {
        await requireAdmin(db, env, request);
        const [, id, sub] = admin;
        const restore = sub === '/restore';
        if (sub === '/block' && method === 'POST') {
            const row = await db.prepare('SELECT phone FROM posts WHERE id = ?').bind(id).first();
            if (!row) throw new HttpError(404, 'الإعلان غير موجود.');
            await db.prepare('INSERT OR IGNORE INTO blocked (phone, created_at) VALUES (?, ?)').bind(await sha256(row.phone), Date.now()).run();
            await removePosts(db, 'phone', row.phone);
            return json({ ok: true });
        }
        if (restore && method === 'POST') {
            await db.batch([
                db.prepare('UPDATE posts SET hidden = 0, reports = 0 WHERE id = ?').bind(id),
                db.prepare('DELETE FROM reports WHERE post_id = ?').bind(id),
            ]);
            return json({ ok: true });
        }
        if (!sub && method === 'DELETE') {
            await removePosts(db, 'id', id);
            return json({ ok: true });
        }
    }

    throw new HttpError(404, 'المسار غير موجود.');
}

export async function onRequest(context) {
    try {
        return await route(context);
    } catch (error) {
        if (error instanceof HttpError) return json({ error: error.message }, error.status);
        console.error(error);
        return json({ error: 'حدث خطأ غير متوقع، حاول لاحقاً.' }, 500);
    }
}
