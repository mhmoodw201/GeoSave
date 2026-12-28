// زر الإشعارات في رأس كل صفحة: ما وصلك داخل المنصة، ومنه تفعّل تنبيه الجهاز أو تلجرام.
import { api, el, icon, toast, dialog, store, position, myPosts, myAsks, titleText, since, t } from './ui.js';
import { alertButtons, pushHeader } from './push.js';
import { livePoint } from './live.js';

const EVERY = 45_000;
const button = el('button', { type: 'button', class: 'nav', id: 'inbox' });
const badge = el('span', { class: 'inbox-count', hidden: true, 'aria-hidden': 'true' });
let items = [];
let posts = []; // إعلاناتي الخاصة النشطة
let point = null;
let pointAt = 0;
let known = null; // لا ننبه على ما كان موجوداً عند فتح الصفحة
let panel = null;

const seen = () => store.get('fazaa:seen', { road: 0, asks: [] });

/** لا نطلب إذن الموقع هنا: نستخدمه فقط إن كان مسموحاً */
async function here() {
    if (livePoint()) return livePoint();
    if (point && Date.now() - pointAt < 5 * 60_000) return point;
    const permission = await navigator.permissions?.query({ name: 'geolocation' }).catch(() => null);
    if (permission?.state !== 'granted') return null;
    point = await position();
    pointAt = Date.now();
    return point;
}

async function collect() {
    const found = [];
    const mine = myPosts.all().slice(0, 5);
    const asks = myAsks.all().slice(0, 5);
    const active = [];
    await Promise.all(mine.map(async (entry) => {
        try {
            const { item } = await api(`/posts/${entry.id}`, { headers: { 'X-Manage-Token': entry.token } });
            if (item.open || item.expired) return;
            active.push(entry);
            if (item.pending) found.push({ key: `p:${entry.id}:${item.pending}`, n: item.pending, icon: 'user', title: t('طلبات تواصل جديدة: {n}', { n: item.pending }), note: titleText(item), href: `/chat#post=${entry.id}` });
            if (item.unread) found.push({ key: `m:${item.chat}:${item.unread}`, n: item.unread, icon: 'chat', title: t('رسائل جديدة: {n}', { n: item.unread }), note: titleText(item), href: `/chat#r=${item.chat}&post=${entry.id}` });
        } catch { /* حذف أو انتهى */ }
    }));
    await Promise.all(asks.map(async (ask) => {
        try {
            const data = await api(`/requests/${ask.id}?peek=1`, { headers: { 'X-Chat-Token': ask.token } });
            const href = `/chat#r=${ask.id}`;
            if (data.unread) found.push({ key: `m:${ask.id}:${data.unread}`, n: data.unread, icon: 'chat', title: t('رسائل جديدة: {n}', { n: data.unread }), note: titleText(data.post), href });
            else if (data.status === 'accepted') found.push({ key: `a:${ask.id}`, ask: ask.id, n: seen().asks.includes(ask.id) ? 0 : 1, icon: 'check', title: t('قُبل طلبك'), note: titleText(data.post), href });
        } catch { /* حذف أو انتهى */ }
    }));
    try {
        const at = await here();
        if (at) {
            const radius = Number(store.get('fazaa:radius', {}).road) || 25;
            const { items: near } = await api(`/posts?section=road&lat=${at.lat}&lng=${at.lng}&radius=${radius}`);
            const own = new Set(myPosts.all().map((p) => p.id));
            for (const item of near.filter((p) => !own.has(p.id)).slice(0, 5)) {
                found.push({ key: `r:${item.id}`, n: item.createdAt > seen().road ? 1 : 0, icon: 'car', title: `${t('طلب فزعة')}: ${titleText(item)}`, note: [item.distance !== undefined && t('يبعد {n} كم', { n: item.distance }), since(item.createdAt)].filter(Boolean).join(' · '), href: `/#p=${item.id}` });
            }
        }
    } catch { /* بلا موقع أو اتصال */ }
    posts = active;
    return found;
}

function paint() {
    const total = items.reduce((sum, item) => sum + item.n, 0);
    badge.textContent = total > 9 ? '9+' : String(total);
    badge.hidden = !total;
    const label = total ? t('الإشعارات: {n} جديدة', { n: total }) : t('الإشعارات');
    button.setAttribute('aria-label', label);
    button.title = label;
}

function fill(list) {
    list.replaceChildren(...(items.length
        ? items.map((item) => el('a', { class: `inbox-item${item.n ? ' fresh' : ''}`, href: item.href, onclick: () => panel?.close() },
            icon(item.icon), el('span', {}, el('strong', {}, item.title), el('small', { class: 'muted', dir: 'auto' }, item.note))))
        : [el('p', { class: 'muted' }, t('لا توجد إشعارات جديدة.'))]));
}

async function refresh() {
    items = await collect();
    const keys = new Set(items.filter((i) => i.n).map((i) => i.key));
    const fresh = known && items.find((i) => i.n && !known.has(i.key));
    if (fresh && !panel && !document.body.classList.contains('in-chat')) toast(`${fresh.title} · ${fresh.note}`);
    known = new Set([...(known || []), ...keys]);
    paint();
}

/** ما عُرض لا يُحسب جديداً. طلبات التواصل والرسائل تبقى حتى تُفتح */
function markSeen() {
    store.set('fazaa:seen', { road: Date.now(), asks: [...new Set([...seen().asks, ...items.filter((i) => i.ask).map((i) => i.ask)])].slice(-50) });
    for (const item of items) if (item.key.startsWith('r:') || item.ask) item.n = 0;
    paint();
}

function nearbySettings() {
    panel?.close();
    // الرئيسية تفتح نافذة الإعدادات بنفسها، وباقي الصفحات تنتقل إليها
    if (window.dispatchEvent(new CustomEvent('fazaa:alerts', { cancelable: true }))) location.assign('/#alerts');
}

function channels() {
    const box = el('div', { class: 'channels' });
    const owner = posts[0];
    const headers = owner && { 'X-Manage-Token': owner.token };
    if (owner) {
        const alerts = alertButtons({ telegram: `/posts/${owner.id}/telegram`, headers });
        // نربط هذا الجهاز بإعلاناتي ليصله تنبيه طلبات التواصل
        alerts.addEventListener('subscribed', async () => {
            const endpoint = await pushHeader();
            for (const p of posts) await api(`/posts/${p.id}/requests`, { headers: { 'X-Manage-Token': p.token, ...endpoint } }).catch(() => {});
        });
        box.append(el('p', { class: 'muted small' }, t('تنبيه طلبات التواصل على إعلانك:')), alerts);
    }
    box.append(el('button', { type: 'button', class: 'btn block', id: 'nearby-alerts', onclick: nearbySettings }, icon('bell'), t('تنبيه طلبات الفزعة القريبة')));
    api('/config').then(({ telegram }) => {
        if (telegram) box.append(el('a', { class: 'btn block', href: `https://t.me/${telegram}`, target: '_blank', rel: 'noopener noreferrer' }, icon('send'), t('أو نبّهني عبر تلجرام')));
    }).catch(() => {});
    return box;
}

async function open() {
    const list = el('div', { class: 'notices', 'aria-live': 'polite' }, el('p', { class: 'muted' }, t('جارٍ التحميل…')));
    const body = el('div', { class: 'body' }, el('h2', {}, t('الإشعارات')), list);
    panel = dialog(t('الإشعارات'), body);
    panel.addEventListener('close', () => { panel = null; });
    await refresh().catch(() => {});
    if (!panel) return;
    fill(list);
    body.append(channels());
    markSeen();
}

function tick() {
    if (!document.hidden) refresh().catch(() => {});
}

const nav = document.querySelector('header nav');
if (nav) {
    button.append(icon('bell'), el('span', { class: 'tab-label' }, t('الإشعارات')), badge);
    button.addEventListener('click', open);
    nav.prepend(button);
    paint();
    tick();
    setInterval(tick, EVERY);
    document.addEventListener('visibilitychange', tick);
}
