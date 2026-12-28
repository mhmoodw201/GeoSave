import { createKeys, sharedKey, seal, unseal, safetyCode } from '../public/assets/js/crypto.js';
// اختبارات تعمل على محاكي Cloudflare الحقيقي (wrangler + D1 محلي): npm test
import { EMERGENCY } from '../public/assets/js/shared/data.js';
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
import { contentProblem } from '../lib/moderation.js';
import { cleanJpeg, cleanWebp } from '../lib/image.js';
import { networkOf } from '../lib/db.js';

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN = 'test-admin-token-123456';
const PUSH_PORT = 8798;
const SECRET = 'telegram-test-secret';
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
            if (req.url.startsWith('/bot')) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ ok: true, result: { username: 'fazaa_test_bot' } }));
            }
            res.writeHead(req.url.startsWith('/gone') ? 410 : 201);
            res.end();
        });
    }).listen(PUSH_PORT, '127.0.0.1');
    const env = { ...process.env };
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete env[name];
    server = spawn('npx', ['wrangler', 'pages', 'dev', 'public', '--d1', 'DB', '--compatibility-date=2025-09-01',
        '--binding', `ADMIN_TOKEN=${ADMIN}`, '--binding', `PUSH_TEST_HOSTS=127.0.0.1:${PUSH_PORT}`, '--binding', 'GEO_TEST=1', '--binding', 'RESEND_API_KEY=re_test', '--binding', 'FEEDBACK_EMAIL=owner@example.com', '--binding', `RESEND_API=http://127.0.0.1:${PUSH_PORT}`,
        '--binding', 'TELEGRAM_BOT_TOKEN=123:test', '--binding', `TELEGRAM_WEBHOOK_SECRET=${SECRET}`, '--binding', `TELEGRAM_API=http://127.0.0.1:${PUSH_PORT}`,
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

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xd9]).toString('base64');
// لكل إعلان رقم مختلف حتى لا يصطدم بحد الإعلانات لكل رقم
let phones = 0;
const nextPhone = () => `05${String(10_000_000 + ++phones)}`;
const sample = (extra = {}) => ({
    kind: 'lend', category: 'tools', title: 'سُلَّم ألمنيوم طويل', description: 'للإعارة', country: 'SA', city: 'الرياض', area: 'النرجس', phoneCountry: 'SA',
    lat: 24.71361234, lng: 46.67531234, precise: true, name: 'أبو محمد', phone: nextPhone(), whatsapp: true, call: true, acceptTerms: true, ...extra,
});
const create = (extra, options) => call('/posts', { method: 'POST', body: sample(extra), ...options });
const newKey = () => { const e = createECDH('prime256v1'); e.generateKeys(); return e.getPublicKey('base64url'); };
const ask = (postId, extra = {}, options) => call(`/posts/${postId}/requests`, { method: 'POST', body: { name: 'خالد', note: '', key: newKey(), ...extra }, ...options });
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
    const made = await create({ image: JPEG, phone: '٠٥١٢٣٤٥٦٧٨' });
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

    // لا يوجد أي طريق يعطي الرقم لزائر
    assert.equal((await call(`/posts/${made.data.id}/contact`, { method: 'POST' })).status, 403);
    assert.ok(!JSON.stringify((await call(`/posts/${made.data.id}`)).data).includes('5123'));

    const picture = await call(`/posts/${made.data.id}/image`);
    assert.equal(picture.status, 200);
    assert.equal(picture.headers.get('content-type'), 'image/jpeg');
    assert.equal(picture.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(Buffer.from(picture.data).toString('base64'), JPEG);

    // مدينة أخرى لا ترى الإعلان
    const far = await call('/posts?lat=21.4858&lng=39.1925&radius=50');
    assert.equal(far.data.items.length, 0);
});

test('the platform works worldwide: any country code, far from the known cities', async () => {
    assert.equal(normalizePhone('0412 345 678', '61'), '61412345678');
    assert.equal(normalizePhone('9123456789', '91'), '919123456789');
    assert.equal(normalizePhone('919123456789', '91'), '919123456789');
    assert.equal(normalizePhone('(415) 555-1234', '1'), '14155551234');
    const sydney = { lat: -33.87, lng: 151.21, phone: '0412345678' };
    // وسط المحيط لا دولة له، فلا بد من اختيار المفتاح
    assert.equal((await create({ ...sydney, lat: -40, lng: -140, phoneCountry: undefined })).status, 400);
    const made = await create({ ...sydney, phoneCountry: 'AU', title: 'دراجة في سيدني' }, { });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const owner = await call(`/posts/${made.data.id}`, { headers: { 'X-Manage-Token': made.data.token } });
    assert.deepEqual([owner.data.item.phone, owner.data.item.country, owner.data.item.city], ['61412345678', 'AU', 'Sydney']);
    // الاتصال من أستراليا نفسها مقبول ولو بعيداً عن مزوده
    const perth = await call('/posts', { method: 'POST', body: { ...sample(), lat: -31.95, lng: 115.86, phone: '0412345679', phoneCountry: 'AU' }, headers: { 'X-Test-Geo': '-33.87,151.21,AU' } });
    assert.equal(perth.status, 201, JSON.stringify(perth.data));
    assert.deepEqual((await call('/where', { headers: { 'X-Test-Geo': '-33.87,151.21,AU' } })).data, { country: 'AU', city: '' });
    const places = [['35.68,139.76', 'JP', 'Tokyo'], ['51.51,-0.13', 'GB', 'London'], ['24.71,46.68', 'SA', 'الرياض'], ['31.77,35.21', 'PS', 'القدس'], ['36.01,-5.6', 'ES', null], ['-40,-140', '', '']];
    for (const [point, country, city] of places) {
        const [lat, lng] = point.split(',');
        const { data } = await call(`/where?lat=${lat}&lng=${lng}`);
        assert.equal(data.country, country, point);
        if (city !== null) assert.equal(data.city, city, point);
    }
    assert.equal((await call('/where?lat=999&lng=0')).status, 400);
});

test('chat images: larger sealed messages are accepted, limited in size and number', async () => {
    const made = (await create({ title: 'خيمة للإعارة' })).data;
    const owner = { 'X-Manage-Token': made.token };
    const asked = (await ask(made.id, {}, { from: '10.77.0.1' })).data;
    await call(`/requests/${asked.id}/status`, { method: 'POST', body: { status: 'accepted' }, headers: owner });
    const post = (sealed) => call(`/requests/${asked.id}/messages`, { method: 'POST', body: { sealed }, headers: owner });
    assert.equal((await post('A'.repeat(200001))).status >= 400, true);
    for (let i = 0; i < 15; i += 1) assert.equal((await post('A'.repeat(150000))).status, 201, `image ${i}`);
    assert.equal((await post('A'.repeat(150000))).status, 429);
    assert.equal((await post('A'.repeat(100))).status, 201);
});

test('emergency numbers: one verified number, or police and ambulance, never an invented one', () => {
    for (const [code, value] of Object.entries(EMERGENCY)) {
        for (const n of typeof value === 'string' ? [value] : Object.values(value)) assert.match(n, /^\d{2,5}$/, code);
    }
    assert.deepEqual([EMERGENCY.AU, EMERGENCY.OM, EMERGENCY.US, EMERGENCY.FR], ['000', '9999', '911', '112']);
    assert.deepEqual(EMERGENCY.JP, ['110', '119']);
    assert.deepEqual(EMERGENCY.SA, { police: '999', ambulance: '997', unified: '911' });
    assert.equal(EMERGENCY.LY, undefined);
});

test('location is required, and country and city come from it, not from the form', async () => {
    assert.equal((await create({ precise: false })).status, 400);
    assert.equal((await create({ lat: undefined, lng: undefined })).status, 400);
    const made = await create({ country: 'EG', city: 'القاهرة', lat: 21.49, lng: 39.19, phone: '0512121212' });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const item = (await call(`/posts/${made.data.id}`)).data.item;
    assert.deepEqual([item.country, item.city, item.precise], ['SA', 'جدة', true]);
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
        { kind: 'constructor' }, { category: 'x' }, { title: 'ab' }, { title: 'x'.repeat(81) }, { precise: false }, { phone: '123' },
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
    const threeDays = () => Date.now() + 3 * 86_400_000 + 1000;
    assert.ok(data.expiresAt <= threeDays() && data.expiresAt > Date.now() + 2 * 86_400_000);
    const renewed = await call(`/posts/${data.id}/renew`, { method: 'POST', headers: { 'X-Manage-Token': data.token } });
    assert.ok(renewed.data.expiresAt <= threeDays(), 'renewal never goes beyond three days');
    const url = `/posts/${data.id}`;
    assert.equal((await call(url, { method: 'DELETE' })).status, 403);
    assert.equal((await call(url, { method: 'DELETE', headers: { 'X-Manage-Token': 'a'.repeat(64) } })).status, 403);
    assert.equal((await call(`${url}/renew`, { method: 'POST', headers: { 'X-Manage-Token': data.token } })).status, 200);
    assert.equal((await call(url, { method: 'DELETE', headers: { 'X-Manage-Token': data.token } })).status, 200);
    assert.equal((await call(url)).status, 404);
});

test('three different reporters hide a city post; admin can restore or delete', async () => {
    const { data } = await create({ title: 'إعلان مشبوه' });
    const report = (from) => call(`/posts/${data.id}/report`, { method: 'POST', body: { reason: 'احتيال' }, from });
    for (let i = 0; i < 6; i++) assert.equal((await report('10.9.9.9')).status, 200);
    assert.equal((await call(`/posts/${data.id}`)).status, 200, 'one reporter counts once');
    for (let i = 0; i < 2; i++) await report();
    assert.equal((await call(`/posts/${data.id}`)).status, 404);

    const auth = { Authorization: `Bearer ${ADMIN}` };
    assert.equal((await call('/admin/reports')).status, 403);
    assert.equal((await call('/admin/reports', { headers: { Authorization: 'Bearer wrong' } })).status, 403);
    const list = await call('/admin/reports', { headers: auth });
    assert.equal(list.data.items.find((p) => p.id === data.id).reports, 3);
    assert.equal((await call(`/admin/posts/${data.id}/restore`, { method: 'POST', headers: auth })).status, 200);
    assert.equal((await call(`/posts/${data.id}`)).status, 200);
    assert.equal((await call(`/admin/posts/${data.id}`, { method: 'DELETE', headers: auth })).status, 200);
    assert.equal((await call(`/posts/${data.id}`)).status, 404);
});

test('limits posting and contact requests per visitor', async () => {
    const from = '10.8.8.8';
    let last;
    for (let i = 0; i < 11; i++) last = await create({ title: `إعلان ${i}` }, { from });
    assert.equal(last.status, 429);

    const posts = [];
    for (let i = 0; i < 11; i++) posts.push((await create({ title: `غرض ${i} للإعارة` })).data.id);
    const statuses = [];
    for (const id of posts) statuses.push((await ask(id, {}, { from: '10.7.7.7' })).status);
    assert.deepEqual(statuses, [...Array(10).fill(201), 429]);
});

test('pages are served with security headers', async () => {
    for (const page of ['/', '/add', '/road', '/my', '/chat', '/terms', '/privacy', '/admin']) {
        const response = await fetch(BASE + page);
        assert.equal(response.status, 200, page);
        assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
    }
    assert.equal((await fetch(`${BASE}/nope`)).status, 404);
    assert.equal((await call('/nope')).status, 404);
});

const road = (extra = {}) => ({
    kind: 'road', category: 'tire', country: 'SA', city: '', phoneCountry: 'SA', lat: 25.123456, lng: 45.654321, precise: true,
    name: 'سالم', phone: nextPhone(), whatsapp: true, call: true, acceptTerms: true, ...extra,
});

test('road help: separate from the city section, expires in hours, location never public', async () => {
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

    assert.equal((await call('/posts', { method: 'POST', body: road({ precise: false }) })).status, 400);
    assert.equal((await call('/posts', { method: 'POST', body: road({ category: 'tools' }) })).status, 400);
});

test('contact requests: owner accepts one, phone and location travel only when shared', async () => {
    const made = (await call('/posts', { method: 'POST', body: road({ phone: '0533300001' }) })).data;
    const owner = { 'X-Manage-Token': made.token };
    assert.equal((await ask(made.id, { note: 'www.spam.com' })).status, 400);

    const first = await ask(made.id, { lat: 25.2, lng: 45.654321, note: 'معي اشتراك' }, { from: '10.3.0.1' });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal((await ask(made.id, {}, { from: '10.3.0.1' })).status, 409);
    const second = (await ask(made.id, { name: 'سارة' })).data;

    assert.equal((await call(`/posts/${made.id}/requests`)).status, 403);
    const list = await call(`/posts/${made.id}/requests`, { headers: owner });
    assert.equal(list.data.items.length, 2);
    const row = list.data.items.find((r) => r.id === first.data.id);
    assert.deepEqual([row.name, row.gender, row.status, row.distance], ['خالد', undefined, 'pending', 8.5]);
    assert.equal(row.lat, undefined);
    assert.equal(row.token_hash, undefined);
    assert.equal((await call(`/posts/${made.id}`, { headers: owner })).data.item.pending, 2);

    const url = `/requests/${first.data.id}`;
    const helper = { 'X-Chat-Token': first.data.token };
    const post = (path, body, headers) => call(`${url}/${path}`, { method: 'POST', body, headers });
    assert.equal((await call(url)).status, 403);
    assert.equal((await call(url, { headers: { 'X-Chat-Token': second.token } })).status, 403);
    // قبل القبول: لا رسائل ولا بيانات، ولا يقبل الفازع نفسه
    assert.equal((await post('messages', { type: 'text', text: 'أنا قريب' }, helper)).status, 403);
    assert.equal((await post('messages', { type: 'phone' }, owner)).status, 403);
    assert.equal((await post('status', { status: 'accepted' }, helper)).status, 403);
    assert.ok(!JSON.stringify((await call(url, { headers: helper })).data).includes('533300001'));

    assert.equal((await post('status', { status: 'accepted' }, owner)).status, 200);

    // الخادم لا يقبل إلا نصاً مشفراً، ولا يملك ما يفكه
    assert.equal((await post('messages', { type: 'text', text: 'نص صريح' }, helper)).status, 400);
    assert.equal((await post('messages', { sealed: 'short' }, helper)).status, 400);
    assert.equal((await post('key', { key: 'bad' }, owner)).status, 400);
    assert.equal((await post('key', { key: newKey() }, {})).status, 403);
    const ownerKeys = await createKeys();
    const helperKeys = await createKeys();
    assert.equal((await post('key', { key: ownerKeys.publicKey }, owner)).status, 200);
    assert.equal((await post('key', { key: helperKeys.publicKey }, helper)).status, 200);
    const ownerView = (await call(url, { headers: owner })).data;
    assert.equal(ownerView.peerKey, helperKeys.publicKey);

    const forHelper = await sharedKey(helperKeys.privateKey, ownerKeys.publicKey);
    const forOwner = await sharedKey(ownerKeys.privateKey, helperKeys.publicKey);
    const context = `${first.data.id}|helper`;
    const sealed = await seal(forHelper, { type: 'text', value: 'أنا في الطريق' }, context);
    assert.equal((await post('messages', { sealed }, helper)).status, 201);
    // زر الإشعارات: يعدّ غير المقروء دون أن يحسبه قراءة
    for (let i = 0; i < 2; i++) assert.equal((await call(`${url}?peek=1`, { headers: owner })).data.unread, 1);
    const summary = (await call(`/posts/${made.id}`, { headers: owner })).data.item;
    assert.deepEqual([summary.unread, summary.chat], [1, first.data.id]);
    assert.equal((await call(`${url}?peek=1`, { headers: helper })).data.unread, 0);
    assert.equal((await call(`${url}?peek=1`)).status, 403);
    const seen = (await call(url, { headers: owner })).data;
    assert.equal(seen.messages.length, 1);
    assert.ok(!JSON.stringify(seen).includes('الطريق"'));
    assert.equal((await call(`${url}?peek=1`, { headers: owner })).data.unread, 0);
    assert.deepEqual(await unseal(forOwner, seen.messages[0].body, context), { type: 'text', value: 'أنا في الطريق' });
    assert.equal(await unseal(forOwner, seen.messages[0].body, `${second.id}|helper`), null, 'bound to its chat');
    assert.equal(await unseal(forOwner, seen.messages[0].body, `${first.data.id}|owner`), null, 'bound to its sender');
    assert.equal(await safetyCode(ownerKeys.publicKey, helperKeys.publicKey), await safetyCode(helperKeys.publicKey, ownerKeys.publicKey));
    assert.equal((await call(url, { headers: helper })).data.peerRead, seen.messages[0].id, 'read receipt');

    // قبول آخر ينهي الأول
    assert.equal((await call(`/requests/${second.id}/status`, { method: 'POST', body: { status: 'accepted' }, headers: owner })).status, 200);
    assert.equal((await call(url, { headers: helper })).data.status, 'declined');
    assert.equal((await post('messages', { sealed: 'A'.repeat(60) }, helper)).status, 403);

    // سحب الطلب، ثم حذف الإعلان يمحو المحادثات
    assert.equal((await call(url, { method: 'DELETE', headers: helper })).status, 200);
    assert.equal((await call(url, { headers: owner })).status, 404);
    assert.equal((await call(`/posts/${made.id}`, { method: 'DELETE', headers: owner })).status, 200);
    assert.equal((await call(`/requests/${second.id}`, { headers: { 'X-Chat-Token': second.token } })).status, 404);
});

test('public posts give the number with limits; private posts never do', async () => {
    const open = (await create({ open: true, phone: '0544400001', title: 'خيمة عامة' })).data;
    assert.equal((await call(`/posts/${open.id}`)).data.item.open, true);
    const contact = await call(`/posts/${open.id}/contact`, { method: 'POST' });
    assert.deepEqual(contact.data, { name: 'أبو محمد', phone: '966544400001' });
    assert.equal((await ask(open.id)).status, 409);

    const help = (await call('/posts', { method: 'POST', body: road({ open: true }) })).data;
    assert.equal((await call(`/posts/${help.id}/contact`, { method: 'POST' })).data.lat, 25.12346);
    const statuses = [];
    for (let i = 0; i < 41; i++) statuses.push((await call(`/posts/${open.id}/contact`, { method: 'POST', from: '10.2.2.2' })).status);
    assert.equal(statuses.filter((v) => v === 200).length, 40);
    assert.equal(statuses.at(-1), 429);

    const closed = (await create({ title: 'خيمة خاصة' })).data;
    assert.equal((await call(`/posts/${closed.id}/contact`, { method: 'POST' })).status, 403);
});

test('a location far from the internet connection is refused, except on roadside requests', async () => {
    const headers = { 'X-Test-Geo': '52.5,13.4,DE' };
    const post = (body) => call('/posts', { method: 'POST', body, headers });
    const city = { kind: 'lend', title: 'مثقاب', category: 'tools', country: 'SA', lat: 24.7, lng: 46.7, precise: true, name: 'سعد', phone: nextPhone(), whatsapp: true, call: true, acceptTerms: true };
    assert.equal((await post(city)).status, 403);
    assert.equal((await post(road())).status, 201);
    assert.equal((await call('/posts', { method: 'POST', body: city, headers: { 'X-Test-Geo': '21.5,39.2,SA' } })).status, 201);
});

test('a contact request and messages notify the other device', async () => {
    const mine = subscriber('owner-phone', -20, -20, { road: 0, city: 0, direct: true });
    assert.equal((await call('/push', { method: 'POST', body: subscriber('nothing', -20, -20, { road: 0, city: 0 }).body })).status, 400);
    assert.equal((await call('/push', { method: 'POST', body: mine.body })).status, 200);
    pushed = [];
    const made = (await create({ title: 'خلاط للإعارة', pushEndpoint: mine.endpoint })).data;
    await ask(made.id);
    await settle(1);
    assert.equal(pushed.filter((p) => p.url === mine.path).length, 1);
});

test('the owner can pause and resume a post', async () => {
    const { data } = await create({ title: 'دراجة أطفال' });
    const url = `/posts/${data.id}`;
    const owner = { 'X-Manage-Token': data.token };
    assert.equal((await call(`${url}/pause`, { method: 'POST', body: { paused: true } })).status, 403);
    assert.equal((await call(`${url}/pause`, { method: 'POST', body: { paused: true }, headers: owner })).status, 200);
    assert.equal((await call(url)).status, 404);
    assert.equal((await ask(data.id)).status, 404);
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
    assert.equal(data.title, 'فزعة قريبة: بنشر أو كفر');
    assert.equal(data.body, 'على بعد نحو 1 كم منك');
    assert.equal(data.url, `/#p=${made.data.id}`);
    assert.ok(!/\d{9}/.test(data.title + data.body));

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

// ---- الحماية ----
test('content filter blocks links, phone numbers and banned goods without blocking normal tools', () => {
    const bad = ['ادخل www.win.com', 'رابط https://x.y', 'تابعني t.me/abc', 'كلمني ٠٥٠ ١٢٣ ٤٥٦٧', 'call +966-50-123-4567', 'للتواصل 0501234567',
        'عندي مخدرات', 'والمخدراااات', 'سلاح للإعارة', 'أسلحه', 'سداد القروض', 'تسديد قروض', 'ربح سريع ومضمون', 'خَمْر'];
    for (const text of bad) assert.ok(contentProblem(text), text);
    const good = ['مسدس دهان', 'رشاش ماء للحديقة', 'ماكينة قص الحشيش', 'كرسي مساج طبي', 'كاميرا EOS 250D', 'خيمة 4×6 لـ 12 شخص',
        'كيلو 120 طريق الدمام', 'سلم 3.5 متر', 'خمسة كراسي', 'سلاسل للسيارة', 'عربة أطفال'];
    for (const text of good) assert.equal(contentProblem(text), null, text);
});

test('harmful content is refused by the API in any field', async () => {
    for (const extra of [{ title: 'سداد قروض' }, { description: 'زورونا www.spam.com' }, { name: '0501234567' }, { area: 'porn' }]) {
        assert.equal((await create(extra)).status, 400, JSON.stringify(extra));
    }
});

test('metadata is stripped from images on the server', async () => {
    const exif = Buffer.from('Exif\0\0GPS-SECRET-LOCATION');
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, exif.length + 2]), exif, Buffer.from([0xff, 0xda, 0, 2, 1, 2, 0xff, 0xd9]), Buffer.from('TRAILING-SECRET')]);
    const cleaned = Buffer.from(cleanJpeg(new Uint8Array(jpeg)));
    assert.ok(!cleaned.includes('SECRET'));
    assert.deepEqual([...cleaned], [0xff, 0xd8, 0xff, 0xda, 0, 2, 1, 2, 0xff, 0xd9]);
    assert.equal(cleanJpeg(new Uint8Array([0xff, 0xd8, 1, 2, 3])), null);

    const chunk = (name, data) => Buffer.concat([Buffer.from(name), Buffer.from(Uint32Array.of(data.length).buffer), data, Buffer.alloc(data.length % 2)]);
    const body = Buffer.concat([chunk('VP8X', Buffer.from([0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0])), chunk('VP8 ', Buffer.from([1, 2, 3, 4])), chunk('EXIF', Buffer.from('GPS-SECRET'))]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from(Uint32Array.of(body.length + 4).buffer), Buffer.from('WEBP'), body]);
    const out = Buffer.from(cleanWebp(new Uint8Array(webp)));
    assert.ok(!out.includes('SECRET'));
    assert.equal(out.readUInt32LE(4), out.length - 8);
    assert.equal(out[20], 0);

    const made = await create({ image: jpeg.toString('base64') });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const served = Buffer.from((await call(`/posts/${made.data.id}/image`)).data);
    assert.ok(!served.includes('SECRET'));
});

test('IPv6 addresses are limited per /64 network', async () => {
    assert.equal(networkOf('2001:db8:1:2:aaaa::1'), networkOf('2001:0db8:0001:0002:ffff:ffff:ffff:ffff'));
    assert.notEqual(networkOf('2001:db8:1:2::1'), networkOf('2001:db8:1:3::1'));
    assert.equal(networkOf('2001:db8::1'), '2001:db8:0:0');
    assert.equal(networkOf('1.2.3.4'), '1.2.3.4');
    let last;
    for (let i = 0; i < 11; i++) last = await create({ title: `غرض ${i} للإعارة` }, { from: `2001:db8:9:9::${i + 1}` });
    assert.equal(last.status, 429);
});

test('one person has one post at a time, plus one roadside request', async () => {
    const phone = '0577700001';
    const first = await create({ phone, title: 'كرسي للإعارة' });
    assert.equal(first.status, 201);
    assert.equal((await create({ phone, title: 'غرض آخر' })).status, 429);
    const help = () => call('/posts', { method: 'POST', body: road({ phone }) });
    assert.equal((await help()).status, 201);
    assert.equal((await help()).status, 429);
    assert.equal((await call(`/posts/${first.data.id}`, { method: 'DELETE', headers: { 'X-Manage-Token': first.data.token } })).status, 200);
    assert.equal((await create({ phone, title: 'غرض آخر' })).status, 201);
});

test('admin can block a phone number, which removes its posts', async () => {
    const phone = '0588800001';
    const first = await create({ phone, title: 'إعلان أول' });
    const url = `/admin/posts/${first.data.id}/block`;
    assert.equal((await call(url, { method: 'POST' })).status, 403);
    assert.equal((await call(url, { method: 'POST', headers: { Authorization: `Bearer ${ADMIN}` } })).status, 200);
    assert.equal((await call(`/posts/${first.data.id}`)).status, 404);
    assert.equal((await create({ phone, title: 'محاولة جديدة' })).status, 403);
});

test('telegram webhook: secret required, location subscribes, nearby requests are sent', async () => {
    const hook = (body, secret = SECRET) => call('/telegram', { method: 'POST', body, headers: { 'X-Telegram-Bot-Api-Secret-Token': secret } });
    const message = (extra) => ({ message: { chat: { id: 77, type: 'private' }, from: { language_code: 'ar' }, ...extra } });
    assert.equal((await hook(message({ text: '/start' }), 'wrong')).status, 403);
    pushed = [];
    assert.equal((await hook(message({ location: { latitude: -30.001, longitude: -30.001 } }))).status, 200);
    const auth = { Authorization: `Bearer ${ADMIN}` };
    assert.equal((await call('/admin/telegram', { method: 'POST' })).status, 403);
    assert.equal((await call('/admin/telegram', { method: 'POST', headers: auth })).data.bot, 'fazaa_test_bot');
    assert.equal((await call('/config')).data.telegram, 'fazaa_test_bot');

    pushed = [];
    const made = (await call('/posts', { method: 'POST', body: road({ lat: -30.02, lng: -30 }) })).data;
    await settle(1);
    const sent = pushed.filter((p) => p.url.endsWith('/sendMessage')).map((p) => JSON.parse(p.body.toString()));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chat_id, '77');
    assert.ok(sent[0].text.includes(`#p=${made.id}`));
    assert.ok(!/\d{9}/.test(sent[0].text.replace(/https?:\S+/g, '')), 'no phone in the message');

    // ربط المحادثة: الرمز يُستعمل مرة واحدة
    const link = await call(`/posts/${made.id}/telegram`, { method: 'POST', headers: { 'X-Manage-Token': made.token } });
    const code = new URL(link.data.url).searchParams.get('start');
    assert.equal((await hook(message({ text: `/start ${code}` }))).status, 200);
    pushed = [];
    await ask(made.id);
    await settle(1);
    assert.ok(pushed.some((p) => p.url.endsWith('/sendMessage') && p.body.toString().includes('طلب تواصل')));
    assert.equal((await hook(message({ text: '/stop' }))).status, 200);
});

test('feedback is stored, emailed safely, limited, and only the admin reads it', async () => {
    const send = (extra = {}, from = '10.1.1.1') => call('/feedback', { method: 'POST', body: { kind: 'idea', message: 'أضيفوا <b>خريطة</b> للطلبات', name: 'سعد', reply: 'saad@example.com', ...extra }, from });
    pushed = [];
    assert.equal((await send({ kind: 'spam' })).status, 400);
    assert.equal((await send({ message: 'قصير' })).status, 400);
    const trapped = await send({ website: 'http://bot' });
    assert.equal(trapped.status, 201);
    const made = await send();
    assert.equal(made.status, 201);
    assert.ok(!JSON.stringify(made.data).includes('owner@'), 'the address never reaches the browser');
    await settle(1);
    const mails = pushed.filter((p) => p.url === '/emails').map((p) => JSON.parse(p.body.toString()));
    assert.equal(mails.length, 1);
    assert.deepEqual(mails[0].to, ['owner@example.com']);
    assert.equal(mails[0].reply_to, 'saad@example.com');
    assert.ok(mails[0].html.includes('&#60;b&#62;') && !mails[0].html.includes('<b>'), 'user text is escaped');

    assert.equal((await call('/admin/feedback')).status, 403);
    const auth = { Authorization: `Bearer ${ADMIN}` };
    const { items } = (await call('/admin/feedback', { headers: auth })).data;
    assert.equal(items.length, 1);
    assert.equal(items[0].sent, 1);
    assert.equal((await call(`/admin/feedback/${items[0].id}`, { method: 'DELETE', headers: auth })).status, 200);
    assert.equal((await call('/admin/feedback', { headers: auth })).data.items.length, 0);

    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await send({}, '10.1.1.2')).status);
    assert.deepEqual(statuses, [201, 201, 201, 429]);
});

test('one network cannot fill the notification list with fake devices', async () => {
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await call('/push', { method: 'POST', body: subscriber(`bot-${i}`, -10, -10).body, from: '10.4.4.4' })).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
});

test('hardening headers on pages', async () => {
    const res = await fetch(`${BASE}/`);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.match(res.headers.get('content-security-policy'), /style-src 'self'/);
    assert.match((await fetch(`${BASE}/admin`)).headers.get('x-robots-tag'), /noindex/);
    assert.match(await (await fetch(`${BASE}/robots.txt`)).text(), /Disallow: \/admin/);
});
