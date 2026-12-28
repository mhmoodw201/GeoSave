// اختبارات تعمل على محاكي Cloudflare الحقيقي (wrangler + D1 محلي): npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createECDH, randomBytes, createPublicKey, verify } from 'node:crypto';
import * as ece from 'http_ece';
import { normalizePhone, searchable } from '../public/assets/js/shared/text.js';

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'test-admin-token-123456';
const PUSH_PORT = 8798;
let server;
let pushService;
let pushed = [];
let dir;
let visitor = 0;

before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'fazaa-test-'));
    // خدمة إشعارات وهمية تسجل ما يصلها؛ المسار /gone يحاكي اشتراكاً ملغى
    pushService = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            pushed.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
            res.writeHead(req.url.startsWith('/gone') ? 410 : 201);
            res.end();
        });
    }).listen(PUSH_PORT, '127.0.0.1');
    const env = { ...process.env };
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete env[name];
    server = spawn('npx', ['wrangler', 'pages', 'dev', 'public', '--d1', 'DB', '--compatibility-date=2025-09-01',
        '--binding', `ADMIN_TOKEN=${ADMIN}`, '--binding', `PUSH_TEST_HOSTS=127.0.0.1:${PUSH_PORT}`,
        '--port', String(PORT), '--persist-to', dir], { stdio: 'ignore', detached: true, env });
    for (let i = 0; i < 120; i++) {
        try {
            if ((await fetch(`${BASE}/api/config`)).ok) return;
        } catch { /* لم يبدأ بعد */ }
        await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('wrangler did not start');
});

after(() => {
    process.kill(-server.pid);
    pushService.close();
    rmSync(dir, { recursive: true, force: true });
});

// كل "زائر" له عنوان مختلف حتى لا تتداخل حدود المعدل بين الاختبارات
const ip = () => `10.0.${Math.floor(++visitor / 250)}.${visitor % 250}`;

async function call(url, { method = 'GET', body, headers = {}, from = ip(), raw } = {}) {
    const response = await fetch(`${BASE}/api${url}`, {
        method,
        headers: { 'X-Requested-With': 'Fazaa', 'CF-Connecting-IP': from, ...(body || raw ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: raw ?? (body ? JSON.stringify(body) : undefined),
    });
    const type = response.headers.get('content-type') || '';
    return { status: response.status, headers: response.headers, data: type.includes('json') ? await response.json() : await response.arrayBuffer() };
}

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]).toString('base64');
const sample = (extra = {}) => ({
    kind: 'lend', category: 'tools', title: 'سُلَّم ألمنيوم طويل', description: 'للإعارة', country: 'SA', city: 'الرياض', area: 'النرجس',
    lat: 24.71361234, lng: 46.67531234, precise: true, name: 'أبو محمد', phone: '٠٥١٢٣٤٥٦٧٨', whatsapp: true, call: true, acceptTerms: true, ...extra,
});
const create = (extra, options) => call('/posts', { method: 'POST', body: sample(extra), ...options });
const searchAt = (query = '') => call(`/posts?lat=24.714&lng=46.675&radius=5${query}`);

test('phone and Arabic text normalization', () => {
    assert.equal(normalizePhone('٠٥١٢٣٤٥٦٧٨', '966'), '966512345678');
    assert.equal(normalizePhone('+20 100 123 4567', '966'), '201001234567');
    assert.equal(normalizePhone('00962791234567', '966'), '962791234567');
    assert.equal(normalizePhone('966512345678', '966'), '966512345678');
    assert.equal(normalizePhone('abc', '966'), null);
    assert.equal(searchable('سُلَّم أَلمنيوم'), 'سلم المنيوم');
});

test('create, search by distance, hide phone until requested', async () => {
    const made = await create({ image: JPEG });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.match(made.data.token, /^[0-9a-f]{64}$/);

    const found = await searchAt('&q=' + encodeURIComponent('سلم المنيوم'));
    assert.equal(found.status, 200);
    const item = found.data.items.find((p) => p.id === made.data.id);
    assert.ok(item, 'search ignores diacritics and hamza');
    assert.equal(item.phone, undefined);
    assert.equal(item.lat, undefined);
    assert.equal(item.token_hash, undefined);
    assert.ok(item.distance < 1);

    const contact = await call(`/posts/${made.data.id}/contact`, { method: 'POST' });
    assert.deepEqual(contact.data, { name: 'أبو محمد', phone: '966512345678', whatsapp: true, call: true });

    const picture = await call(`/posts/${made.data.id}/image`);
    assert.equal(picture.status, 200);
    assert.equal(picture.headers.get('content-type'), 'image/jpeg');
    assert.equal(picture.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(Buffer.from(picture.data).toString('base64'), JPEG);

    // مدينة أخرى لا ترى الإعلان
    const far = await call('/posts?lat=21.4858&lng=39.1925&radius=50');
    assert.equal(far.data.items.length, 0);
});

test('posts without an exact location show across their city', async () => {
    const made = await create({ precise: false, title: 'غسالة للإعارة', city: 'جدة', lat: 21.4858, lng: 39.1925 });
    const search = (city) => call(`/posts?lat=21.62&lng=39.11&radius=3&country=SA&city=${encodeURIComponent(city)}`);
    assert.ok((await search('جدة')).data.items.some((p) => p.id === made.data.id), 'same city');
    assert.ok(!(await search('الرياض')).data.items.some((p) => p.id === made.data.id), 'another city');
});

test('filters by kind and category; rentals no longer exist', async () => {
    const made = await create({ kind: 'service', category: 'events', title: 'أساعد في ترتيب مناسبتكم' });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const found = await searchAt('&kind=service&category=events');
    assert.equal(found.data.items.length, 1);
    assert.equal(found.data.items[0].price, undefined);
    assert.equal((await create({ kind: 'rent', price: 50 })).status, 400);
    assert.equal((await searchAt('&kind=rent')).status, 400);
    assert.equal((await searchAt('&kind=__proto__')).status, 400);
});

test('rejects invalid input', async () => {
    const bad = [
        { kind: 'constructor' }, { category: 'x' }, { title: 'ab' }, { title: 'x'.repeat(81) }, { country: 'ZZ' }, { phone: '123' },
        { phone: { $ne: null } }, { lat: 91 }, { lat: null }, { whatsapp: false, call: false }, { acceptTerms: 'yes' },
        { website: 'spam' },
        { image: Buffer.from('<svg onload=alert(1)>').toString('base64') }, { image: Buffer.alloc(160_000, 0xff).toString('base64') },
    ];
    for (const extra of bad) assert.equal((await create(extra)).status, 400, JSON.stringify(extra).slice(0, 60));
    assert.equal((await call('/posts', { method: 'POST', raw: '{bad' })).status, 400);
    assert.equal((await call('/posts', { method: 'POST', raw: JSON.stringify({ x: 'a'.repeat(300_000) }) })).status, 413);
    assert.equal((await call('/posts?lat=abc&lng=1')).status, 400);
    assert.equal((await call('/posts?lat=1&lng=1&radius=5000')).status, 400);
});

test('blocks cross-site writes', async () => {
    assert.equal((await create({}, { headers: { Origin: 'https://evil.example' } })).status, 403);
    assert.equal((await create({}, { headers: { 'X-Requested-With': '' } })).status, 403);
});

test('only the management token can renew or delete', async () => {
    const { data } = await create({ title: 'خيمة للإعارة' });
    const url = `/posts/${data.id}`;
    assert.equal((await call(url, { method: 'DELETE' })).status, 403);
    assert.equal((await call(url, { method: 'DELETE', headers: { 'X-Manage-Token': 'a'.repeat(64) } })).status, 403);
    assert.equal((await call(`${url}/renew`, { method: 'POST', headers: { 'X-Manage-Token': data.token } })).status, 200);
    assert.equal((await call(url, { method: 'DELETE', headers: { 'X-Manage-Token': data.token } })).status, 200);
    assert.equal((await call(url)).status, 404);
});

test('five different reporters hide a post; admin can restore or delete', async () => {
    const { data } = await create({ title: 'إعلان مشبوه' });
    const report = (from) => call(`/posts/${data.id}/report`, { method: 'POST', body: { reason: 'احتيال' }, from });
    for (let i = 0; i < 6; i++) assert.equal((await report('10.9.9.9')).status, 200);
    assert.equal((await call(`/posts/${data.id}`)).status, 200, 'one reporter counts once');
    for (let i = 0; i < 4; i++) await report();
    assert.equal((await call(`/posts/${data.id}`)).status, 404);

    const auth = { Authorization: `Bearer ${ADMIN}` };
    assert.equal((await call('/admin/reports')).status, 403);
    assert.equal((await call('/admin/reports', { headers: { Authorization: 'Bearer wrong' } })).status, 403);
    const list = await call('/admin/reports', { headers: auth });
    assert.equal(list.data.items.find((p) => p.id === data.id).reports, 5);
    assert.equal((await call(`/admin/posts/${data.id}/restore`, { method: 'POST', headers: auth })).status, 200);
    assert.equal((await call(`/posts/${data.id}`)).status, 200);
    assert.equal((await call(`/admin/posts/${data.id}`, { method: 'DELETE', headers: auth })).status, 200);
    assert.equal((await call(`/posts/${data.id}`)).status, 404);
});

test('limits posting and phone reveals per visitor', async () => {
    const from = '10.8.8.8';
    let last;
    for (let i = 0; i < 11; i++) last = await create({ title: `إعلان ${i}` }, { from });
    assert.equal(last.status, 429);

    const { data } = await create();
    const statuses = [];
    for (let i = 0; i < 41; i++) statuses.push((await call(`/posts/${data.id}/contact`, { method: 'POST', from: '10.7.7.7' })).status);
    assert.equal(statuses.filter((s) => s === 200).length, 40);
    assert.equal(statuses.at(-1), 429);
});

test('pages are served with security headers', async () => {
    for (const page of ['/', '/add', '/road', '/my', '/terms', '/privacy', '/admin']) {
        const response = await fetch(BASE + page);
        assert.equal(response.status, 200, page);
        assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
    }
    assert.equal((await fetch(`${BASE}/nope`)).status, 404);
    assert.equal((await call('/nope')).status, 404);
});

const road = (extra = {}) => ({
    kind: 'road', category: 'tire', country: 'SA', city: '', lat: 25.123456, lng: 45.654321, precise: true,
    name: 'سالم', phone: '0512345678', whatsapp: true, call: true, acceptTerms: true, ...extra,
});

test('road help: exact location only with contact, separate from the city section, expires in hours', async () => {
    const made = await call('/posts', { method: 'POST', body: road({ title: 'ignored', image: JPEG }) });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.ok(made.data.expiresAt - Date.now() <= 6 * 3_600_000);

    const near = await call('/posts?section=road&lat=25.2&lng=45.65&radius=100');
    const item = near.data.items.find((p) => p.id === made.data.id);
    assert.equal(item.title, 'بنشر أو كفر');
    assert.equal(item.image, null);
    assert.equal(item.lat, undefined);
    const city = await call('/posts?section=city&lat=25.123&lng=45.654&radius=50');
    assert.ok(!city.data.items.some((p) => p.id === made.data.id));

    const contact = await call(`/posts/${made.data.id}/contact`, { method: 'POST' });
    assert.equal(contact.data.lat, 25.12346);
    assert.equal(contact.data.lng, 45.65432);

    const owner = await call(`/posts/${made.data.id}`, { headers: { 'X-Manage-Token': made.data.token } });
    assert.equal(owner.data.item.contacts, 1);

    assert.equal((await call('/posts', { method: 'POST', body: road({ precise: false }) })).status, 400);
    assert.equal((await call('/posts', { method: 'POST', body: road({ category: 'tools' }) })).status, 400);
});

test('city contact never includes the location', async () => {
    const { data } = await create({ title: 'مقص حديقة' });
    const contact = await call(`/posts/${data.id}/contact`, { method: 'POST' });
    assert.equal(contact.data.lat, undefined);
});

test('the owner can pause and resume a post', async () => {
    const { data } = await create({ title: 'دراجة أطفال' });
    const url = `/posts/${data.id}`;
    const owner = { 'X-Manage-Token': data.token };
    assert.equal((await call(`${url}/pause`, { method: 'POST', body: { paused: true } })).status, 403);
    assert.equal((await call(`${url}/pause`, { method: 'POST', body: { paused: true }, headers: owner })).status, 200);
    assert.equal((await call(url)).status, 404);
    assert.equal((await call(`${url}/contact`, { method: 'POST' })).status, 404);
    assert.ok(!(await searchAt()).data.items.some((p) => p.id === data.id));
    assert.equal((await call(url, { headers: owner })).data.item.paused, true);
    assert.equal((await call(`${url}/pause`, { method: 'POST', body: { paused: false }, headers: owner })).status, 200);
    assert.equal((await call(url)).status, 200);
});

// ---- الإشعارات ----
function subscriber(name, lat, lng, extra = {}) {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const auth = randomBytes(16);
    const endpoint = `http://127.0.0.1:${PUSH_PORT}/${name}`;
    const body = {
        subscription: { endpoint, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') } },
        lat, lng, road: 25, city: 3, ...extra,
    };
    return { ecdh, auth, endpoint, body, path: `/${name}` };
}

const settle = async (count) => {
    for (let i = 0; i < 50 && pushed.length < count; i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 300));
};

test('push: only real push services are accepted', async () => {
    const good = subscriber('x', 1, 1).body;
    const bad = [
        'http://fcm.googleapis.com/a', 'https://evil.example/a', 'https://fcm.googleapis.com.evil.example/a',
        'https://fcm.googleapis.com:8443/a', 'http://169.254.169.254/latest', 'http://127.0.0.1:1/a', 'not a url',
    ];
    for (const endpoint of bad) {
        const res = await call('/push', { method: 'POST', body: { ...good, subscription: { ...good.subscription, endpoint } } });
        assert.equal(res.status, 400, endpoint);
    }
    const keys = { p256dh: 'abc', auth: 'abc' };
    assert.equal((await call('/push', { method: 'POST', body: { ...good, subscription: { ...good.subscription, keys } } })).status, 400);
    assert.equal((await call('/push', { method: 'POST', body: { ...good, road: 0, city: 0 } })).status, 400);
    assert.equal((await call('/push', { method: 'POST', body: { ...good, road: 9999 } })).status, 400);
});

test('push: nearby subscribers get a signed, encrypted message without private data', async () => {
    const near = subscriber('near', 28.01, 36.0);
    const far = subscriber('far', 29.5, 36.0);
    const cityOnly = subscriber('city-only', 28.0, 36.0, { road: 0 });
    const gone = subscriber('gone', 28.02, 36.0);
    const poster = subscriber('poster', 28.0, 36.0);
    for (const s of [near, far, cityOnly, gone, poster]) assert.equal((await call('/push', { method: 'POST', body: s.body })).status, 200);

    pushed = [];
    const made = await call('/posts', { method: 'POST', body: road({ lat: 28.0, lng: 36.0, pushEndpoint: poster.endpoint }) });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    assert.equal(made.data.notified, 2);
    await settle(2);
    assert.deepEqual(pushed.map((p) => p.url).sort(), ['/gone', '/near']);

    const message = pushed.find((p) => p.url === '/near');
    assert.equal(message.headers['content-encoding'], 'aes128gcm');
    assert.equal(message.headers.urgency, 'high');
    const data = JSON.parse(ece.decrypt(message.body, { version: 'aes128gcm', privateKey: near.ecdh, authSecret: near.auth.toString('base64url') }));
    assert.equal(data.title, 'نَجدة قريبة: بنشر أو كفر');
    assert.equal(data.body, 'على بعد نحو 1 كم منك');
    assert.equal(data.url, `/#p=${made.data.id}`);
    assert.ok(!JSON.stringify(data).includes('966512345678'));

    // توقيع VAPID صحيح ويطابق المفتاح العام المعلن
    const { pushKey } = (await call('/config')).data;
    const [, jwt, key] = message.headers.authorization.match(/^vapid t=([^,]+), k=(.+)$/);
    assert.equal(key, pushKey);
    const [header, claims, signature] = jwt.split('.');
    const raw = Buffer.from(key, 'base64url');
    const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') } });
    assert.ok(verify('sha256', Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
    const payload = JSON.parse(Buffer.from(claims, 'base64url'));
    assert.equal(payload.aud, `http://127.0.0.1:${PUSH_PORT}`);
    assert.ok(payload.exp > Date.now() / 1000 && payload.exp < Date.now() / 1000 + 86_400);

    // الاشتراك الملغى (410) يُحذف، وإلغاء الاشتراك يوقف الإشعارات
    assert.equal((await call('/push', { method: 'DELETE', body: { endpoint: near.endpoint } })).status, 200);
    pushed = [];
    const again = await call('/posts', { method: 'POST', body: road({ lat: 28.0, lng: 36.0 }) });
    assert.equal(again.data.notified, 1, 'only the poster device is left');
    await settle(1);
    assert.deepEqual(pushed.map((p) => p.url), ['/poster']);
});

test('push: city requests notify neighbours, offers do not, and one poster cannot spam', async () => {
    const neighbour = subscriber('neighbour', 31.0, 35.0, { road: 0 });
    await call('/push', { method: 'POST', body: neighbour.body });
    const at = { lat: 31.0, lng: 35.0 };
    assert.equal((await create({ ...at, kind: 'lend' })).data.notified, 0);
    const from = '10.6.6.6';
    const counts = [];
    for (let i = 0; i < 4; i++) counts.push((await create({ ...at, kind: 'request', title: `أحتاج سلم ${i}` }, { from })).data.notified);
    assert.deepEqual(counts, [1, 1, 1, 0]);
});
