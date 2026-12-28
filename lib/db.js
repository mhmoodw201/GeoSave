// إنشاء الجداول تلقائياً عند أول طلب (لا حاجة لأي أمر يدوي بعد ربط D1)، والحد من الإساءة.
import { HttpError } from './http.js';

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
];

// أعمدة أضيفت بعد الإصدار الأول: تُضاف للقواعد المنشورة سابقاً
const ADDED_COLUMNS = {
    posts: ['paused INTEGER NOT NULL DEFAULT 0', 'contacts INTEGER NOT NULL DEFAULT 0'],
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
        const promise = migrate(db);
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
        db.prepare('DELETE FROM rate WHERE win < ?').bind(Math.floor(now / 1000) - 2 * 86400),
    ]);
}
