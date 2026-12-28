// إنشاء الجداول تلقائياً عند أول طلب (لا حاجة لأي أمر يدوي بعد ربط D1)، والحد من الإساءة.
import { HttpError } from './http.js';
import { EXPIRY_DAYS } from '../public/assets/js/shared/data.js';

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS posts (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, category TEXT NOT NULL,
        title TEXT NOT NULL, description TEXT NOT NULL, search TEXT NOT NULL,
        country TEXT NOT NULL, city TEXT NOT NULL, area TEXT NOT NULL DEFAULT '',
        lat REAL NOT NULL, lng REAL NOT NULL, precise INTEGER NOT NULL,
        contact_name TEXT NOT NULL, phone TEXT NOT NULL, whatsapp INTEGER NOT NULL, phone_call INTEGER NOT NULL,
        image BLOB, image_type TEXT, token_hash TEXT NOT NULL,
        reports INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0,
        paused INTEGER NOT NULL DEFAULT 0, contacts INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
    'CREATE INDEX IF NOT EXISTS posts_geo ON posts (lat, lng)',
    'CREATE INDEX IF NOT EXISTS posts_city ON posts (country, city, precise)',
    'CREATE INDEX IF NOT EXISTS posts_expiry ON posts (expires_at)',
    `CREATE TABLE IF NOT EXISTS reports (
        post_id TEXT NOT NULL, who TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL,
        PRIMARY KEY (post_id, who))`,
    'CREATE TABLE IF NOT EXISTS rate (k TEXT NOT NULL, win INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (k, win))',
    'CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
    // اشتراكات الإشعارات: موقع تقريبي (~1 كم) والمسافة المختارة لكل قسم (0 = غير مشترك)
    `CREATE TABLE IF NOT EXISTS subs (
        id TEXT PRIMARY KEY, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
        lat REAL NOT NULL, lng REAL NOT NULL, road INTEGER NOT NULL, city INTEGER NOT NULL,
        day INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)`,
    'CREATE INDEX IF NOT EXISTS subs_geo ON subs (lat, lng)',
    // أرقام حظرها المشرف (بصمة الرقم فقط)
    'CREATE TABLE IF NOT EXISTS blocked (phone TEXT PRIMARY KEY, created_at INTEGER NOT NULL)',
    'CREATE INDEX IF NOT EXISTS posts_phone ON posts (phone)',
    // طلبات التواصل ومحادثاتها
    `CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY, post_id TEXT NOT NULL, token_hash TEXT NOT NULL, who TEXT NOT NULL,
        name TEXT NOT NULL, gender TEXT NOT NULL, note TEXT NOT NULL, distance REAL,
        status TEXT NOT NULL DEFAULT 'pending', sub TEXT NOT NULL DEFAULT '', tg TEXT NOT NULL DEFAULT '',
        lang TEXT NOT NULL DEFAULT 'ar', created_at INTEGER NOT NULL)`,
    'CREATE INDEX IF NOT EXISTS requests_post ON requests (post_id)',
    `CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL, sender TEXT NOT NULL,
        type TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL)`,
    'CREATE INDEX IF NOT EXISTS messages_request ON messages (request_id, id)',
    // مشتركو بوت تلجرام: موقع تقريبي (~1 كم)
    `CREATE TABLE IF NOT EXISTS tg_subs (
        chat_id TEXT PRIMARY KEY, lat REAL NOT NULL, lng REAL NOT NULL, radius INTEGER NOT NULL, lang TEXT NOT NULL,
        day INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)`,
    'CREATE TABLE IF NOT EXISTS tg_codes (code TEXT PRIMARY KEY, kind TEXT NOT NULL, ref TEXT NOT NULL, created_at INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, kind TEXT NOT NULL, message TEXT NOT NULL, name TEXT NOT NULL, reply TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)',
];

// أعمدة أضيفت بعد الإصدار الأول: تُضاف للقواعد المنشورة سابقاً
const ADDED_COLUMNS = {
    posts: ['paused INTEGER NOT NULL DEFAULT 0', 'contacts INTEGER NOT NULL DEFAULT 0', "owner_sub TEXT NOT NULL DEFAULT ''", "owner_tg TEXT NOT NULL DEFAULT ''", "owner_lang TEXT NOT NULL DEFAULT 'ar'", 'public_contact INTEGER NOT NULL DEFAULT 0'],
    // مفاتيح التشفير العامة للطرفين، وآخر رسالة قرأها كل طرف
    requests: ["owner_key TEXT NOT NULL DEFAULT ''", "helper_key TEXT NOT NULL DEFAULT ''", 'read_owner INTEGER NOT NULL DEFAULT 0', 'read_helper INTEGER NOT NULL DEFAULT 0'],
    subs: ["who TEXT NOT NULL DEFAULT ''", "lang TEXT NOT NULL DEFAULT 'ar'"],
};

async function migrate(db) {
    await db.batch(SCHEMA.map((sql) => db.prepare(sql)));
    for (const [table, columns] of Object.entries(ADDED_COLUMNS)) {
        const { results } = await db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all();
        const existing = new Set(results.map((column) => column.name));
        for (const column of columns) {
            if (existing.has(column.split(' ')[0])) continue;
            await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column}`).run().catch((error) => {
                if (!/duplicate column/i.test(String(error))) throw error;
            });
        }
    }
}

const ready = new WeakMap();

export function ensureSchema(db) {
    if (!ready.has(db)) {
        // إعلانات نُشرت بمدة أطول تُقص إلى الحد الحالي
        const limit = Date.now() + EXPIRY_DAYS * 86_400_000;
        const promise = migrate(db).then(() => db.prepare('UPDATE posts SET expires_at = ? WHERE expires_at > ?').bind(limit, limit).run());
        promise.catch(() => ready.delete(db));
        ready.set(db, promise);
    }
    return ready.get(db);
}

export async function sha256(text) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** في IPv6 يملك المشترك الواحد نطاقاً كاملاً (/64)، فنعد النطاق لا العنوان حتى لا يتجاوز الحدود بتغييره */
export function networkOf(ip) {
    if (!ip.includes(':') || ip.includes('.')) return ip;
    const [head, tail = ''] = ip.toLowerCase().split('::');
    const left = head ? head.split(':') : [];
    const right = tail ? tail.split(':') : [];
    const groups = ip.includes('::') ? [...left, ...Array(Math.max(8 - left.length - right.length, 0)).fill('0'), ...right] : left;
    return groups.slice(0, 4).map((group) => parseInt(group || '0', 16).toString(16)).join(':');
}

/** بصمة غير قابلة للعكس لعنوان الزائر (لا نخزن العنوان نفسه) */
export async function visitorId(db, env, request) {
    let salt = env.HASH_SALT;
    if (!salt) {
        await db.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('salt', ?)").bind(crypto.randomUUID()).run();
        salt = (await db.prepare("SELECT v FROM meta WHERE k = 'salt'").first()).v;
    }
    const ip = networkOf(request.headers.get('CF-Connecting-IP') || 'local');
    return (await sha256(`${salt}:${ip}`)).slice(0, 32);
}

/** يزيد العداد ذرياً ويرفض عند تجاوز الحد */
export async function rateLimit(db, key, limit, windowSeconds) {
    const win = Math.floor(Date.now() / 1000 / windowSeconds) * windowSeconds;
    const row = await db.prepare(
        'INSERT INTO rate (k, win, n) VALUES (?, ?, 1) ON CONFLICT (k, win) DO UPDATE SET n = n + 1 RETURNING n'
    ).bind(key, win).first();
    if (row.n > limit) throw new HttpError(429, 'محاولات كثيرة، حاول لاحقاً.');
}

/** تنظيف الإعلانات المنتهية وسجلات الحد القديمة */
export function cleanup(db) {
    const now = Date.now();
    return db.batch([
        db.prepare('DELETE FROM posts WHERE expires_at < ?').bind(now),
        db.prepare('DELETE FROM reports WHERE post_id NOT IN (SELECT id FROM posts)'),
        db.prepare('DELETE FROM requests WHERE post_id NOT IN (SELECT id FROM posts)'),
        db.prepare('DELETE FROM messages WHERE request_id NOT IN (SELECT id FROM requests)'),
        db.prepare('DELETE FROM tg_codes WHERE created_at < ?').bind(now - 86_400_000),
        db.prepare('DELETE FROM tg_subs WHERE updated_at < ?').bind(now - 90 * 86_400_000),
        db.prepare('DELETE FROM feedback WHERE created_at < ?').bind(now - 180 * 86_400_000),
        db.prepare('DELETE FROM rate WHERE win < ?').bind(Math.floor(now / 1000) - 2 * 86400),
    ]);
}
