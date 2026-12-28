// الرئيسية: تحديد المكان، البحث، عرض التفاصيل، والتواصل.
import { CATEGORIES, CITY_KINDS, ROAD_PROBLEMS, RADII, ROAD_RADII } from './shared/data.js';
import {
    $, api, el, icon, itemIcon, countText, toast, dialog, copy, store, fillSelect, countryCity, position, nearestCity,
    kindBadge, distanceText, placeText, emergencyText, mapsLink, since, myPosts,
} from './ui.js';
import './tips.js';
import { pushSupported, isIos, pushPrefs, enablePush, disablePush, refreshPush } from './push.js';

const grid = $('grid');
const form = $('search');
const more = $('more');
const saved = store.get('fazaa:place', null);
const state = { point: null, city: null, kind: '', page: 1, request: 0, section: 'city', gps: false };
const isRoad = () => state.section === 'road';

const radii = () => store.get('fazaa:radius', {})[state.section] || (isRoad() ? 25 : 5);
function fillFilters() {
    fillSelect($('radius'), (isRoad() ? ROAD_RADII : RADII).map((r) => [r, `${r} كم`]), radii());
    fillSelect($('category'), isRoad() ? [['', 'كل الأعطال'], ...Object.entries(ROAD_PROBLEMS)] : [['', 'كل التصنيفات'], ...Object.entries(CATEGORIES)]);
}
const place = countryCity($('country'), $('city'), saved, () => useCity());

/** سطر المكان المختصر: المدينة والمسافة */
function placeLabel() {
    const where = state.gps ? (state.city ? `موقعي في ${state.city.city}` : 'موقعي الحالي') : $('city').value;
    $('place-label').textContent = `${where} · ضمن ${$('radius').value} كم`;
}

function savePlace() {
    store.set('fazaa:place', { country: $('country').value, city: $('city').value });
    store.set('fazaa:radius', { ...store.get('fazaa:radius', {}), [state.section]: $('radius').value });
    $('emergency').textContent = emergencyText($('country').value);
    placeLabel();
}

function useCity() {
    const city = place.city();
    state.gps = false;
    state.point = { lat: city.lat, lng: city.lng };
    state.city = { country: $('country').value, city: city.name };
    $('where-status').textContent = '';
    savePlace();
    search();
}

async function useGps() {
    $('use-gps').disabled = true;
    $('where-status').textContent = 'جارٍ تحديد موقعك…';
    try {
        state.point = await position();
        state.gps = true;
        const near = nearestCity(state.point);
        if (near) place.set(near.country, near.city);
        state.city = near && { country: near.country, city: near.city };
        savePlace();
        $('where-status').textContent = '';
        search();
    } catch (error) {
        useCity();
        $('where-status').textContent = error.message;
    } finally {
        $('use-gps').disabled = false;
    }
}

function picture(item) {
    const holder = el('div', { class: `thumb ${item.kind}` });
    const fallback = () => holder.replaceChildren(itemIcon(item.kind, item.category));
    if (!item.image) fallback();
    else holder.append(el('img', { src: item.image, alt: '', width: 480, height: 360, loading: 'lazy', onerror: fallback }));
    return holder;
}

const fact = (name, text) => text && el('span', { class: 'fact' }, icon(name), text);

function card(item) {
    return el('article', { class: 'card' },
        el('a', { class: 'card-link', href: `#p=${item.id}`, onclick: (event) => { event.preventDefault(); open(item); } },
            picture(item),
            el('div', { class: 'card-body' },
                kindBadge(item.kind),
                el('h3', {}, item.title),
                el('p', { class: 'facts' }, fact('pin', [distanceText(item), item.area || item.city].filter(Boolean).join(' · ')), fact('clock', since(item.createdAt))))));
}

function emptyState(title, text, action) {
    return el('div', { class: 'empty' }, el('h3', {}, title), el('p', { class: 'muted' }, text), action);
}

async function load(append = false, quiet = false) {
    const request = ++state.request;
    more.hidden = true;
    if (!append && !quiet) {
        grid.setAttribute('aria-busy', 'true');
        $('count').textContent = 'جارٍ البحث…';
    }
    const params = new URLSearchParams({
        lat: state.point.lat.toFixed(3), lng: state.point.lng.toFixed(3), radius: $('radius').value, page: state.page,
    });
    if (form.elements.q.value.trim()) params.set('q', form.elements.q.value.trim());
    if (form.elements.category.value) params.set('category', form.elements.category.value);
    params.set('section', state.section);
    if (state.kind && !isRoad()) params.set('kind', state.kind);
    if (state.city) {
        params.set('country', state.city.country);
        params.set('city', state.city.city);
    }

    try {
        const data = await api(`/posts?${params}`);
        if (request !== state.request) return;
        const cards = data.items.map(card);
        if (append) grid.append(...cards);
        else if (cards.length) grid.replaceChildren(...cards);
        else {
            grid.replaceChildren(isRoad()
                ? emptyState('ما فيه طلبات طريق قريبة', 'الحمد لله على السلامة. ارجع هنا وقت ما تكون على الطريق.')
                : emptyState('ما فيه إعلانات قريبة', 'وسّع المسافة، أو كن أول من يضيف طلباً في حيّك.',
                    el('a', { class: 'btn primary', href: '/add' }, 'أضف')));
        }
        $('count').textContent = data.total ? countText(data.total, isRoad() ? ['طلب', 'طلبان', 'طلبات', 'طلباً'] : ['إعلان', 'إعلانان', 'إعلانات', 'إعلاناً']) : '';
        more.hidden = !data.hasMore;
    } catch (error) {
        if (request !== state.request || quiet) return;
        if (append) {
            state.page -= 1;
            more.hidden = false;
            toast(error.message);
        } else {
            $('count').textContent = '';
            grid.replaceChildren(emptyState('تعذر التحميل', error.message,
                el('button', { type: 'button', class: 'btn', onclick: () => search() }, 'إعادة المحاولة')));
        }
    } finally {
        if (request === state.request) grid.removeAttribute('aria-busy');
    }
}

function search() {
    if (!state.point) return;
    state.page = 1;
    load();
}

function contactSection(item) {
    const box = el('div', { class: 'contact' });
    const show = el('button', { type: 'button', class: 'btn primary block' }, 'إظهار التواصل');
    show.addEventListener('click', async () => {
        show.disabled = true;
        try {
            const c = await api(`/posts/${item.id}/contact`, { method: 'POST' });
            const message = encodeURIComponent(`السلام عليكم، شفت إعلانك "${item.title}" في فزعة.`);
            const number = el('input', { readonly: true, dir: 'ltr', value: `+${c.phone}`, 'aria-label': 'رقم التواصل' });
            box.replaceChildren(...[
                el('p', {}, `تواصل مع ${c.name}`),
                c.lat !== undefined && el('a', { class: 'btn block', href: mapsLink(c), target: '_blank', rel: 'noopener noreferrer' }, icon('pin'), 'افتح موقعه في الخرائط'),
                el('div', { class: 'row-actions' },
                    c.whatsapp && el('a', { class: 'btn whatsapp', href: `https://wa.me/${c.phone}?text=${message}`, target: '_blank', rel: 'noopener noreferrer' }, icon('chat'), 'واتساب'),
                    c.call && el('a', { class: 'btn primary', href: `tel:+${c.phone}` }, icon('phone'), 'اتصال')),
                el('div', { class: 'number' }, number, el('button', { type: 'button', class: 'btn small', onclick: () => copy(number.value, number) }, 'نسخ')),
            ].filter(Boolean));
        } catch (error) {
            toast(error.message);
            show.disabled = false;
        }
    });
    box.append(show);
    return box;
}

function reportSection(item) {
    const reason = el('select', { 'aria-label': 'سبب البلاغ' },
        ...['إعلان مخالف أو مسيء', 'احتيال أو طلب مقابل مالي', 'رقم لا يخص المعلن', 'غير متوفر'].map((r) => el('option', {}, r)));
    const send = el('button', { type: 'button', class: 'btn small' }, 'إرسال البلاغ');
    send.addEventListener('click', async () => {
        send.disabled = true;
        try {
            await api(`/posts/${item.id}/report`, { method: 'POST', body: { reason: reason.value } });
            send.textContent = 'وصلنا بلاغك';
        } catch (error) {
            toast(error.message);
            send.disabled = false;
        }
    });
    return el('details', { class: 'report' }, el('summary', {}, 'الإبلاغ عن الإعلان'), el('div', { class: 'number' }, reason, send));
}

/** زر الإيقاف لصاحب الطلب بدل زر التواصل */
function ownerSection(item, entry, node) {
    const stop = el('button', { type: 'button', class: 'btn primary block' }, item.kind === 'road' ? 'وصلت الفزعة، أوقف الطلب' : 'أوقف الطلب');
    stop.addEventListener('click', async () => {
        stop.disabled = true;
        const headers = { 'X-Manage-Token': entry.token };
        try {
            if (item.kind === 'road') {
                await api(`/posts/${item.id}`, { method: 'DELETE', headers });
                myPosts.remove(item.id);
            } else {
                await api(`/posts/${item.id}/pause`, { method: 'POST', body: { paused: true }, headers });
            }
            node().close();
            toast(item.kind === 'road' ? 'توقف الطلب. الحمد لله على السلامة' : 'توقف الطلب. تقدر تشغّله من إعلاناتي');
            showMine();
            search();
        } catch (error) {
            toast(error.message);
            stop.disabled = false;
        }
    });
    return el('div', { class: 'contact' }, el('p', { class: 'muted' }, 'هذا طلبك.'), stop);
}

/** تذكير صاحب طلب الطريق النشط بإيقافه */
async function showMine() {
    const banner = $('mine-active');
    const active = [];
    for (const entry of myPosts.all().filter((p) => p.road).slice(0, 3)) {
        try {
            const { item } = await api(`/posts/${entry.id}`, { headers: { 'X-Manage-Token': entry.token } });
            if (!item.expired) active.push({ entry, item });
        } catch (error) {
            if (error.status === 404) myPosts.remove(entry.id);
        }
    }
    banner.hidden = !active.length;
    if (!active.length) return;
    const [{ entry, item }] = active;
    const stop = el('button', { type: 'button', class: 'btn primary small' }, 'وصلت الفزعة');
    stop.addEventListener('click', async () => {
        stop.disabled = true;
        try {
            await api(`/posts/${entry.id}`, { method: 'DELETE', headers: { 'X-Manage-Token': entry.token } });
            myPosts.remove(entry.id);
            toast('توقف الطلب. الحمد لله على السلامة');
            showMine();
            search();
        } catch (error) {
            toast(error.message);
            stop.disabled = false;
        }
    });
    banner.replaceChildren(el('p', {}, `طلبك «${item.title}» شغال. مرات طلب رقمك: ${item.contacts}`), stop);
}

function open(item) {
    document.querySelector('dialog[open]')?.close();
    const link = `${location.origin}/#p=${item.id}`;
    const entry = myPosts.all().find((p) => p.id === item.id);
    const share = el('button', { type: 'button', class: 'btn block' }, icon('share'), 'مشاركة الإعلان');
    share.addEventListener('click', async () => {
        if (navigator.share) await navigator.share({ title: item.title, url: link }).catch(() => {});
        else copy(link);
    });
    const category = item.kind !== 'road' && CATEGORIES[item.category];
    const node = dialog(item.title,
        item.image ? picture(item) : null,
        el('div', { class: 'body' },
            el('div', { class: 'heading' },
                item.image ? null : picture(item),
                el('div', {}, kindBadge(item.kind), el('h2', {}, item.title))),
            item.description && el('p', { class: 'description' }, item.description),
            el('p', { class: 'facts wide' },
                fact('user', item.name),
                fact('pin', [placeText(item), distanceText(item)].filter(Boolean).join(' · ')),
                category && el('span', { class: 'fact' }, itemIcon(item.kind, item.category), category),
                fact('clock', since(item.createdAt))),
            entry ? ownerSection(item, entry, () => node) : contactSection(item),
            share,
            reportSection(item)));
    history.replaceState(null, '', `#p=${item.id}`);
    node.addEventListener('close', () => history.replaceState(null, '', `${location.pathname}#${state.section}`));
}

async function openFromHash() {
    const id = location.hash.match(/^#p=([0-9a-f-]{36})$/)?.[1];
    if (!id) return;
    try {
        open((await api(`/posts/${id}`)).item);
    } catch (error) {
        toast(error.message);
    }
}

$('kinds').replaceChildren(...[['', 'الكل'], ...Object.entries(CITY_KINDS)].map(([value, label]) => {
    const chip = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(value === '') }, label);
    chip.addEventListener('click', () => {
        state.kind = value;
        for (const other of $('kinds').children) other.setAttribute('aria-pressed', String(other === chip));
        search();
    });
    return chip;
}));

let typing;
form.elements.q.addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(search, 400); });
form.elements.category.addEventListener('change', search);
form.addEventListener('submit', (event) => { event.preventDefault(); clearTimeout(typing); search(); });
$('radius').addEventListener('change', () => { savePlace(); search(); });
$('use-gps').addEventListener('click', useGps);
more.addEventListener('click', () => { state.page += 1; load(true); });
function setSection(section) {
    state.section = section;
    state.page = 1;
    state.kind = '';
    for (const chip of $('kinds').children) chip.setAttribute('aria-pressed', String(chip === $('kinds').firstElementChild));
    for (const name of ['city', 'road']) {
        $(`tab-${name}`).setAttribute('aria-current', String(name === section));
        $(`${name}-actions`).hidden = name !== section;
    }
    $('kinds').hidden = isRoad();
    form.elements.q.value = '';
    form.elements.q.closest('label').hidden = isRoad();
    fillFilters();
}

function onHash() {
    const section = location.hash === '#road' ? 'road' : location.hash === '#city' || !location.hash ? 'city' : null;
    if (section && section !== state.section) {
        setSection(section);
        search();
    }
    openFromHash();
}
window.addEventListener('hashchange', onHash);

$('share-location').addEventListener('click', async () => {
    const button = $('share-location');
    button.disabled = true;
    try {
        const point = await position();
        const text = `هذا موقعي: ${mapsLink(point)}`;
        const link = el('a', { class: 'btn whatsapp block', href: `https://wa.me/?text=${encodeURIComponent(text)}`, target: '_blank', rel: 'noopener noreferrer' }, icon('chat'), 'اختر من ترسل له');
        dialog('إرسال موقعي', el('div', { class: 'body' }, el('h2', {}, 'موقعك جاهز'), el('p', { class: 'muted' }, 'لا يُنشر ولا يُحفظ لدينا.'), link));
    } catch (error) {
        toast(error.message);
    } finally {
        button.disabled = false;
    }
});

$('where-toggle').addEventListener('click', () => {
    const open = $('where').hidden;
    $('where').hidden = !open;
    $('where-toggle').setAttribute('aria-expanded', String(open));
});

function alertsLabel() {
    $('alerts').querySelector('span').textContent = pushPrefs() ? 'الإشعارات مفعّلة · تعديل' : 'نبّهني بالطلبات القريبة';
}

function alertsDialog() {
    const body = el('div', { class: 'body form' }, el('h2', {}, 'نبّهني بالطلبات القريبة'));
    const node = dialog('الإشعارات', body);
    if (!pushSupported()) {
        body.append(el('p', {}, isIos()
            ? 'على الآيفون: اضغط زر المشاركة في المتصفح ثم «إضافة إلى الشاشة الرئيسية»، وافتح فزعة من الأيقونة وفعّل الإشعارات (iOS 16.4 أو أحدث).'
            : 'متصفحك لا يدعم الإشعارات. جرّب كروم أو إيدج أو فايرفوكس.'));
        return;
    }
    const prefs = pushPrefs();
    const option = (name, label, radii, value) => {
        const check = el('input', { type: 'checkbox', name, checked: prefs ? prefs[name] > 0 : true });
        const select = el('select', { 'aria-label': `مسافة ${label}` }, ...radii.map((r) => el('option', { value: r }, `ضمن ${r} كم`)));
        select.value = String(prefs?.[name] || value);
        return { row: el('div', { class: 'alert-row' }, el('label', { class: 'check' }, check, el('span', {}, label)), select), check, select };
    };
    const road = option('road', 'طلبات الفزعة في الطريق', [10, 25, 50, 100], 25);
    const city = option('city', 'طلبات جيراني', [1, 3, 5, 10], 3);
    const save = el('button', { type: 'button', class: 'btn primary block' }, prefs ? 'حفظ وتحديث موقعي' : 'تفعيل الإشعارات');
    save.addEventListener('click', async () => {
        if (!road.check.checked && !city.check.checked) return toast('اختر نوعاً واحداً على الأقل');
        save.disabled = true;
        try {
            // الإذن أولاً لأنه يجب أن يأتي مباشرة بعد الضغط، ثم الموقع
            if ((await Notification.requestPermission()) !== 'granted') throw new Error('لم تسمح بالإشعارات. فعّلها من إعدادات المتصفح.');
            const point = await position().catch(() => state.point);
            await enablePush({
                road: road.check.checked ? Number(road.select.value) : 0,
                city: city.check.checked ? Number(city.select.value) : 0,
                lat: point.lat, lng: point.lng,
            });
            alertsLabel();
            node.close();
            toast('تم التفعيل. بننبهك بالقريب منك');
        } catch (error) {
            toast(error.message);
            save.disabled = false;
        }
    });
    const off = prefs && el('button', { type: 'button', class: 'btn block' }, 'إيقاف الإشعارات');
    off?.addEventListener('click', async () => {
        off.disabled = true;
        try {
            await disablePush();
            alertsLabel();
            node.close();
            toast('توقفت الإشعارات');
        } catch (error) {
            toast(error.message);
            off.disabled = false;
        }
    });
    body.append(...[road.row, city.row,
        el('p', { class: 'muted small' }, 'نحفظ موقعك الحالي تقريباً (نحو كيلومتر). إذا انتقلت لمكان آخر، افتح هذه النافذة واضغط «حفظ وتحديث موقعي».'),
        save, off].filter(Boolean));
}

$('alerts').addEventListener('click', alertsDialog);
alertsLabel();
refreshPush();

// طلبات الطريق تتحدث تلقائياً كل دقيقة
setInterval(() => {
    if (isRoad() && state.page === 1 && !document.hidden && !document.querySelector('dialog[open]')) load(false, true);
}, 60_000);

// نبدأ بالمدينة المحفوظة فوراً دون طلب إذن الموقع
setSection(location.hash === '#road' ? 'road' : 'city');
useCity();
showMine();
openFromHash();
