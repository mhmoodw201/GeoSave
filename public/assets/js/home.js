// الرئيسية: تحديد المكان، البحث، عرض التفاصيل، والتواصل.
import { CATEGORIES, CITY_KINDS, ROAD_PROBLEMS, RADII, ROAD_RADII } from './shared/data.js';
import {
    $, api, el, icon, itemIcon, countText, toast, dialog, copy, store, fillSelect, position, placeAt, findPlace, locatedText,
    kindBadge, distanceText, placeText, emergencyText, mapsLink, since, myPosts, myAsks, titleText, t,
} from './ui.js';
import { lang } from './i18n.js';
import { createKeys, saveKeys } from './crypto.js';
import './tips.js';
import { detectCountry } from './country.js';
import { isLive, liveChoice, setLive, onMove, located } from './live.js';
import { pushSupported, isIos, pushPrefs, enablePush, disablePush, refreshPush, ownEndpoint } from './push.js';

const grid = $('grid');
const form = $('search');
const more = $('more');
const state = { point: null, city: null, kind: '', page: 1, request: 0, section: 'city' };
const isRoad = () => state.section === 'road';

/** إعلاناتي الحية من الخادم: id → { entry, item } */
let own = new Map();

const radii = () => store.get('fazaa:radius', {})[state.section] || (isRoad() ? 25 : 5);
function fillFilters() {
    fillSelect($('radius'), (isRoad() ? ROAD_RADII : RADII).map((r) => [r, t('{n} كم', { n: r })]), radii());
    fillSelect($('category'), [['', t(isRoad() ? 'كل الأعطال' : 'كل التصنيفات')], ...Object.entries(isRoad() ? ROAD_PROBLEMS : CATEGORIES).map(([value, label]) => [value, t(label)])]);
}
/** سطر المكان المختصر: المدينة والمسافة */
function placeLabel() {
    const where = !state.point ? t('حدد موقعك') : state.city ? t(state.city.city) : t('موقعي الحالي');
    $('place-label').textContent = t('{where} · {n} كم', { where, n: $('radius').value });
}

function saveRadius() {
    store.set('fazaa:radius', { ...store.get('fazaa:radius', {}), [state.section]: $('radius').value });
    placeLabel();
}

function use(point) {
    state.point = point;
    const show = (near) => {
        state.city = near?.city ? { country: near.country, city: near.city } : null;
        $('where-status').textContent = locatedText(point);
        placeLabel();
    };
    show(placeAt(point));
    findPlace(point).then((near) => { if (state.point === point) show(near); });
    detectCountry(point).then((country) => { $('emergency').textContent = emergencyText(country); });
}

/** الموافقة تُطلب مرة واحدة، ويمكن تغييرها من لوحة المكان */
function askLive() {
    $('live-ask').hidden = liveChoice() !== null;
    $('live').checked = isLive();
    $('where-toggle').classList.toggle('live', isLive());
}

function chooseLive(on) {
    setLive(on);
    askLive();
    toast(t(on ? 'سنحدّث موقعك أثناء تنقلك' : 'أوقفنا التحديث التلقائي'));
}

/** انتقل المستخدم: نحدّث النتائج دون أن نقطع ما يقرؤه */
onMove((point) => {
    use(point);
    if (state.page === 1) load(false, true);
});

/** لا قوائم مدن: القريب يُحسب من موقع الجهاز فقط */
async function locate() {
    $('use-gps').disabled = true;
    if (!state.point) grid.replaceChildren(emptyState(t('جارٍ تحديد موقعك…'), t('اسمح بالوصول للموقع لنعرض القريب منك.')));
    try {
        const point = await position();
        located(point);
        use(point);
        search();
        askLive();
    } catch (error) {
        $('where-status').textContent = '';
        if (state.point) toast(error.message);
        else {
            $('count').textContent = '';
            grid.replaceChildren(emptyState(t('حدد موقعك لترى القريب منك'), error.message,
                el('button', { type: 'button', class: 'btn primary', onclick: locate }, icon('locate'), t('حدد موقعي بدقة'))));
        }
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
/** المسافة ثم الحي (أو المدينة) ثم الوقت */
const facts = (item) => el('p', { class: 'facts' },
    fact('pin', [distanceText(item), item.area || t(item.city)].filter(Boolean).join(' · ')),
    fact('clock', since(item.createdAt)));

function card(item) {
    const mine = own.get(item.id)?.item;
    const status = mine && (mine.hidden ? 'مخفي بسبب البلاغات' : mine.paused ? 'موقوف' : '');
    return el('article', { class: `card${mine ? ' mine' : ''}` },
        el('a', { class: 'card-link', href: `#p=${item.id}`, onclick: (event) => { event.preventDefault(); open(item); } },
            picture(item),
            el('div', { class: 'card-body' },
                el('div', { class: 'badges' }, mine && el('span', { class: 'badge yours' }, t('إعلانك')), kindBadge(item.kind), status && el('span', { class: 'badge' }, t(status))),
                el('h3', { dir: 'auto' }, titleText(item)),
                facts(item),
                mine?.pending ? el('p', { class: 'new-requests' }, t('طلبات تواصل جديدة: {n}', { n: mine.pending })) : null)));
}

function emptyState(title, text, action) {
    return el('div', { class: 'empty' }, el('h3', {}, title), el('p', { class: 'muted' }, text), action);
}

async function load(append = false, quiet = false) {
    const request = ++state.request;
    more.hidden = true;
    if (!append && !quiet) {
        grid.setAttribute('aria-busy', 'true');
        $('count').textContent = t('جارٍ البحث…');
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
        // إعلاني يظهر أولاً دائماً ولو كان خارج المسافة المختارة، ما لم أكن أبحث أو أصفي
        const filtered = params.has('q') || params.has('category') || params.has('kind');
        const first = filtered ? [] : [...own.values()].map((o) => o.item).filter((i) => (i.kind === 'road') === isRoad());
        const cards = [...(append ? [] : first), ...data.items.filter((i) => !first.some((f) => f.id === i.id))].map(card);
        if (append) grid.append(...cards);
        else if (cards.length) grid.replaceChildren(...cards);
        else {
            grid.replaceChildren(isRoad()
                ? emptyState(t('ما فيه طلبات طريق قريبة'), t('الحمد لله على السلامة. ارجع هنا وقت ما تكون على الطريق.'))
                : emptyState(t('ما فيه إعلانات قريبة'), t('وسّع المسافة، أو كن أول من يضيف طلباً في حيّك.')));
        }
        const total = data.total + first.filter((f) => !data.items.some((i) => i.id === f.id)).length;
        $('count').textContent = total ? countText(total, isRoad() ? ['طلب', 'طلبان', 'طلبات', 'طلباً'] : ['إعلان', 'إعلانان', 'إعلانات', 'إعلاناً'], isRoad() ? ['request', 'requests'] : ['post', 'posts']) : '';
        more.hidden = !data.hasMore;
    } catch (error) {
        if (request !== state.request || quiet) return;
        if (append) {
            state.page -= 1;
            more.hidden = false;
            toast(error.message);
        } else {
            $('count').textContent = '';
            grid.replaceChildren(emptyState(t('تعذر التحميل'), error.message,
                el('button', { type: 'button', class: 'btn', onclick: () => search() }, t('إعادة المحاولة'))));
        }
    } finally {
        if (request === state.request) grid.removeAttribute('aria-busy');
    }
}

function search() {
    if (!state.point) return;
    state.page = 1;
    $('search-toggle').classList.toggle('on', Boolean(form.elements.q.value.trim() || form.elements.category.value || state.kind));
    load();
}

/** إعلان عام: صاحبه اختار إظهار رقمه */
function directContact(item) {
    const box = el('div', { class: 'contact' });
    const show = el('button', { type: 'button', class: 'btn primary block direct' }, icon('phone'), t('تواصل مباشرة'));
    show.addEventListener('click', async () => {
        show.disabled = true;
        try {
            const c = await api(`/posts/${item.id}/contact`, { method: 'POST' });
            const message = encodeURIComponent(t('السلام عليكم، شفت إعلانك "{title}" في فزعة.', { title: titleText(item) }));
            const number = el('input', { readonly: true, dir: 'ltr', value: `+${c.phone}`, 'aria-label': t('رقم التواصل') });
            box.replaceChildren(...[
                el('div', { class: 'row-actions' },
                    el('a', { class: 'btn whatsapp', href: `https://wa.me/${c.phone}?text=${message}`, target: '_blank', rel: 'noopener noreferrer' }, icon('chat'), t('واتساب')),
                    el('a', { class: 'btn primary', href: `tel:+${c.phone}` }, icon('phone'), t('اتصال'))),
                c.lat !== undefined && el('a', { class: 'btn block', href: mapsLink(c), target: '_blank', rel: 'noopener noreferrer' }, icon('pin'), t('افتح موقعه في الخرائط')),
                el('div', { class: 'number' }, number, el('button', { type: 'button', class: 'btn small', onclick: () => copy(number.value, number) }, t('نسخ'))),
            ].filter(Boolean));
        } catch (error) {
            toast(error.message);
            show.disabled = false;
        }
    });
    box.append(show);
    return box;
}

/** الفازع لا يرى رقماً: يرسل طلباً ويقرر صاحب الإعلان */
function contactSection(item) {
    if (item.open) return directContact(item);
    const box = el('div', { class: 'contact' });
    const follow = (ask) => box.replaceChildren(el('a', { class: 'btn primary block', href: `/chat#r=${ask.id}` }, icon('chat'), t('متابعة طلبك')));
    const sent = myAsks.all().find((a) => a.postId === item.id);
    if (sent) {
        follow(sent);
        return box;
    }
    const show = el('button', { type: 'button', class: 'btn primary block ask' }, icon('chat'), t(item.kind === 'road' ? 'أنا أفزع له' : 'طلب تواصل'));
    show.addEventListener('click', () => box.replaceChildren(askForm(item, follow)));
    box.append(show);
    return box;
}

function askForm(item, follow) {
    const me = store.get('fazaa:me', {});
    const name = el('input', { name: 'name', maxlength: 40, autocomplete: 'nickname', value: me.name || '', required: true });
    const note = el('input', { name: 'note', maxlength: 140, autocomplete: 'off', placeholder: t('مثال: معي اشتراك بطارية، أوصلك خلال 10 دقائق…') });
    const gender = (value, label) => el('label', { class: 'choice' }, el('input', { type: 'radio', name: 'gender', value, checked: me.gender === value }), el('span', {}, t(label)));
    const distance = el('input', { type: 'checkbox', name: 'distance', checked: true });
    const submit = el('button', { type: 'submit', class: 'btn primary block' }, t('إرسال الطلب'));
    const form = el('form', { class: 'form ask-form' },
        el('label', {}, t('اسمك أو كنيتك'), name),
        el('div', { class: 'choices genders' }, gender('m', 'ذكر'), gender('f', 'أنثى')),
        el('label', {}, t('ملاحظة (اختياري)'), note),
        item.precise ? el('label', { class: 'check' }, distance, el('span', {}, t('أظهر له كم أبعد عنه (لا نرسل موقعي)'))) : null,
        submit);
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const chosen = form.elements.gender.value;
        if (name.value.trim().length < 2) return toast(t('اكتب اسمك أو كنيتك.'));
        if (!chosen) return toast(t('اختر: ذكر أو أنثى.'));
        submit.disabled = true;
        try {
            // مفتاحا التشفير: الخاص يبقى في هذا الجهاز
            const keys = await createKeys();
            const point = item.precise && distance.checked ? await position().catch(() => null) : null;
            const result = await api(`/posts/${item.id}/requests`, {
                method: 'POST',
                body: { name: name.value, gender: chosen, note: note.value, ...(point ? { lat: point.lat, lng: point.lng } : {}), lang, key: keys.publicKey, pushEndpoint: await ownEndpoint() },
            });
            await saveKeys(result.id, keys);
            store.set('fazaa:me', { ...me, name: name.value.trim(), gender: chosen });
            const ask = { id: result.id, token: result.token, postId: item.id, title: titleText(item) };
            const saved = myAsks.add(ask);
            follow(ask);
            if (saved) location.assign(`/chat#r=${ask.id}`);
            else toast(t('المتصفح يمنع الحفظ. أبقِ رابط الإدارة عندك.'));
        } catch (error) {
            toast(error.message);
            submit.disabled = false;
        }
    });
    return form;
}

function reportPanel(item) {
    // القيمة تُرسل بالعربية ليقرأها المشرف، والنص المعروض بلغة الزائر
    const reason = el('select', { 'aria-label': t('سبب البلاغ') },
        ...['إعلان مخالف أو مسيء', 'احتيال أو طلب مقابل مالي', 'رقم لا يخص المعلن', 'غير متوفر'].map((r) => el('option', { value: r }, t(r))));
    const send = el('button', { type: 'button', class: 'btn small' }, t('إرسال البلاغ'));
    send.addEventListener('click', async () => {
        send.disabled = true;
        try {
            await api(`/posts/${item.id}/report`, { method: 'POST', body: { reason: reason.value } });
            send.textContent = t('وصلنا بلاغك');
        } catch (error) {
            toast(error.message);
            send.disabled = false;
        }
    });
    return el('div', { class: 'number' }, reason, send);
}

/** شريط أزرار صغيرة: التفاصيل والإبلاغ يُظهران لوحتهما، والمشاركة تنفذ مباشرة */
function extras(item) {
    const category = item.kind !== 'road' && CATEGORIES[item.category];
    const details = el('div', { class: 'reveal' },
        item.description && el('p', { class: 'description', dir: 'auto' }, item.description),
        el('p', { class: 'facts wide' },
            fact('user', item.name),
            fact('pin', placeText(item)),
            category && el('span', { class: 'fact' }, itemIcon(item.kind, item.category), t(category))));
    const report = el('div', { class: 'reveal' }, reportPanel(item));
    const panels = [details, report];
    const action = (name, label, panel, run) => {
        const button = el('button', { type: 'button', class: 'action', 'aria-expanded': panel ? 'false' : null }, icon(name), el('span', {}, t(label)));
        button.addEventListener('click', () => {
            if (!panel) return run();
            const show = panel.hidden;
            for (const other of panels) other.hidden = true;
            for (const other of button.parentElement.children) if (other.hasAttribute('aria-expanded')) other.setAttribute('aria-expanded', 'false');
            panel.hidden = !show;
            button.setAttribute('aria-expanded', String(show));
            if (show) panel.scrollIntoView({ block: 'nearest' });
        });
        return button;
    };
    for (const panel of panels) panel.hidden = true;
    const share = async () => {
        const link = `${location.origin}/#p=${item.id}`;
        if (navigator.share) await navigator.share({ title: titleText(item), url: link }).catch(() => {});
        else copy(link);
    };
    return [
        el('div', { class: 'actionbar' }, action('info', 'التفاصيل', details), action('share', 'مشاركة', null, share), action('flag', 'إبلاغ', report)),
        ...panels,
    ];
}

/** زر الإيقاف لصاحب الطلب بدل زر التواصل */
function ownerSection(item, entry, node) {
    const pending = own.get(item.id)?.item.pending;
    const requests = el('a', { class: 'btn primary block', href: `/chat#post=${item.id}` }, icon('chat'), pending ? t('طلبات التواصل ({n})', { n: pending }) : t('طلبات التواصل'));
    const stop = el('button', { type: 'button', class: 'btn block' }, t(item.kind === 'road' ? 'وصلت الفزعة، أوقف الطلب' : 'أوقف الطلب'));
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
            toast(t(item.kind === 'road' ? 'توقف الطلب. الحمد لله على السلامة' : 'توقف الطلب. تقدر تشغّله من إعلاناتي'));
            await showMine();
            search();
        } catch (error) {
            toast(error.message);
            stop.disabled = false;
        }
    });
    return el('div', { class: 'contact' }, item.open ? el('p', { class: 'muted' }, t('هذا طلبك.')) : requests, stop);
}

/** يجلب إعلاناتي، ويذكر صاحب طلب الطريق النشط بإيقافه */
async function showMine() {
    const found = new Map();
    for (const entry of myPosts.all().slice(0, 5)) {
        try {
            const { item } = await api(`/posts/${entry.id}`, { headers: { 'X-Manage-Token': entry.token } });
            if (!item.expired) found.set(entry.id, { entry, item });
        } catch (error) {
            if (error.status === 404) myPosts.remove(entry.id);
        }
    }
    own = found;
    const banner = $('mine-active');
    const road = [...found.values()].find((o) => o.item.kind === 'road');
    banner.hidden = !road;
    if (!road) return;
    const { entry, item } = road;
    const stop = el('button', { type: 'button', class: 'btn primary small' }, t('وصلت الفزعة'));
    stop.addEventListener('click', async () => {
        stop.disabled = true;
        try {
            await api(`/posts/${entry.id}`, { method: 'DELETE', headers: { 'X-Manage-Token': entry.token } });
            myPosts.remove(entry.id);
            toast(t('توقف الطلب. الحمد لله على السلامة'));
            await showMine();
            search();
        } catch (error) {
            toast(error.message);
            stop.disabled = false;
        }
    });
    banner.replaceChildren(
        el('p', {}, t('طلبك «{title}» شغال. طلبات تواصل جديدة: {n}', { title: titleText(item), n: item.pending })),
        el('div', { class: 'row-actions' }, item.open ? '' : el('a', { class: 'btn small', href: `/chat#post=${entry.id}` }, t('طلبات التواصل')), stop));
}

function open(item) {
    document.querySelector('dialog[open]')?.close();
    const entry = myPosts.all().find((p) => p.id === item.id);
    const node = dialog(titleText(item),
        item.image ? picture(item) : null,
        el('div', { class: 'body' },
            el('div', { class: 'heading' },
                item.image ? null : picture(item),
                el('div', {}, kindBadge(item.kind), el('h2', { dir: 'auto' }, titleText(item)))),
            facts(item),
            entry ? ownerSection(item, entry, () => node) : contactSection(item),
            ...extras(item)));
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
    const chip = el('button', { type: 'button', class: 'chip', 'aria-pressed': String(value === '') }, t(label));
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
$('radius').addEventListener('change', () => { saveRadius(); search(); });
$('use-gps').addEventListener('click', locate);
$('live').addEventListener('change', () => chooseLive($('live').checked));
$('live-yes').addEventListener('click', () => chooseLive(true));
$('live-no').addEventListener('click', () => chooseLive(false));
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
    placeLabel();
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

/** لوحتان مخفيتان: المكان والبحث، تظهر واحدة فقط */
function togglePanel(name) {
    for (const other of ['where', 'search']) {
        const show = other === name && $(`${other}-panel`).hidden;
        $(`${other}-panel`).hidden = !show;
        $(`${other}-toggle`).setAttribute('aria-expanded', String(show));
    }
}
$('where-toggle').addEventListener('click', () => togglePanel('where'));
$('search-toggle').addEventListener('click', () => {
    togglePanel('search');
    if (!$('search-panel').hidden && !isRoad()) form.elements.q.focus();
});

/** يظهر إن كان البوت مربوطاً: التنبيه عبر تلجرام لا يحتاج إضافة للشاشة الرئيسية */
function telegramLink() {
    const link = el('a', { class: 'btn block', target: '_blank', rel: 'noopener noreferrer', hidden: true }, icon('send'), t('أو نبّهني عبر تلجرام'));
    api('/config').then(({ telegram }) => {
        if (!telegram) return;
        link.href = `https://t.me/${telegram}`;
        link.hidden = false;
    }).catch(() => {});
    return link;
}

function alertsDialog() {
    const body = el('div', { class: 'body form' }, el('h2', {}, t('نبّهني بالطلبات القريبة')));
    const node = dialog(t('الإشعارات'), body);
    if (!pushSupported()) {
        body.append(el('p', {}, t(isIos()
            ? 'على الآيفون: اضغط زر المشاركة في المتصفح ثم «إضافة إلى الشاشة الرئيسية»، وافتح فزعة من الأيقونة وفعّل الإشعارات (iOS 16.4 أو أحدث).'
            : 'متصفحك لا يدعم الإشعارات. جرّب كروم أو إيدج أو فايرفوكس.')));
        body.append(telegramLink());
        return;
    }
    // اشتراك المحادثات وحده (بلا مسافات) لا يُعد تفعيلاً لتنبيهات القريبين
    const prefs = pushPrefs()?.road || pushPrefs()?.city ? pushPrefs() : null;
    const option = (name, label, radii, value) => {
        const check = el('input', { type: 'checkbox', name, checked: prefs ? prefs[name] > 0 : true });
        const select = el('select', { 'aria-label': t('مسافة {label}', { label: t(label) }) }, ...radii.map((r) => el('option', { value: r }, t('ضمن {n} كم', { n: r }))));
        select.value = String(prefs?.[name] || value);
        return { row: el('div', { class: 'alert-row' }, el('label', { class: 'check' }, check, el('span', {}, t(label))), select), check, select };
    };
    const road = option('road', 'طلبات الفزعة في الطريق', [10, 25, 50, 100], 25);
    const city = option('city', 'طلبات جيراني', [1, 3, 5, 10], 3);
    const save = el('button', { type: 'button', class: 'btn primary block' }, t(prefs ? 'حفظ وتحديث موقعي' : 'تفعيل الإشعارات'));
    save.addEventListener('click', async () => {
        if (!road.check.checked && !city.check.checked) return toast(t('اختر نوعاً واحداً على الأقل'));
        save.disabled = true;
        try {
            // الإذن أولاً لأنه يجب أن يأتي مباشرة بعد الضغط، ثم الموقع
            if ((await Notification.requestPermission()) !== 'granted') throw new Error(t('لم تسمح بالإشعارات. فعّلها من إعدادات المتصفح.'));
            const point = await position();
            await enablePush({
                road: road.check.checked ? Number(road.select.value) : 0,
                city: city.check.checked ? Number(city.select.value) : 0,
                lat: point.lat, lng: point.lng,
            });
            node.close();
            toast(t('تم التفعيل. بننبهك بالقريب منك'));
        } catch (error) {
            toast(error.message);
            save.disabled = false;
        }
    });
    const off = prefs && el('button', { type: 'button', class: 'btn block' }, t('إيقاف الإشعارات'));
    off?.addEventListener('click', async () => {
        off.disabled = true;
        try {
            await disablePush();
            node.close();
            toast(t('توقفت الإشعارات'));
        } catch (error) {
            toast(error.message);
            off.disabled = false;
        }
    });
    body.append(...[road.row, city.row,
        telegramLink(),
        el('p', { class: 'muted small' }, t('نحفظ موقعك الحالي تقريباً (نحو كيلومتر). إذا انتقلت لمكان آخر، افتح هذه النافذة واضغط «حفظ وتحديث موقعي».')),
        save, off].filter(Boolean));
}

window.addEventListener('fazaa:alerts', (event) => {
    event.preventDefault();
    alertsDialog();
});
if (location.hash === '#alerts') alertsDialog();
refreshPush();

// طلبات الطريق تتحدث تلقائياً كل دقيقة
setInterval(async () => {
    if (state.page !== 1 || document.hidden || document.querySelector('dialog[open]')) return;
    if (own.size) await showMine();
    if (isRoad() || own.size) load(false, true);
}, 30_000);

setSection(location.hash === '#road' ? 'road' : 'city');
locate();
// بعد معرفة إعلاناتي نعيد العرض لتمييزها، ثم نفتح الإعلان المطلوب بالرابط
showMine().then(() => {
    if (own.size) search();
    openFromHash();
});
