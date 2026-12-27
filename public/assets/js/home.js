// الرئيسية: تحديد المكان، البحث، عرض التفاصيل، والتواصل.
import { CATEGORIES, KINDS, RADII } from './shared/data.js';
import {
    $, api, el, icon, toast, dialog, copy, store, fillSelect, countryCity, position, nearestCity,
    priceText, kindBadge, distanceText, placeText,
} from './ui.js';

const grid = $('grid');
const form = $('search');
const more = $('more');
const saved = store.get('fazaa:place', null);
const state = { point: null, city: null, kind: '', page: 1, request: 0 };

fillSelect($('radius'), RADII.map((r) => [r, `${r} كم`]), saved?.radius || 5);
fillSelect($('category'), [['', 'كل التصنيفات'], ...Object.entries(CATEGORIES)]);
const place = countryCity($('country'), $('city'), saved, () => useCity());

function savePlace() {
    store.set('fazaa:place', { country: $('country').value, city: $('city').value, radius: $('radius').value });
}

function useCity() {
    const city = place.city();
    state.point = { lat: city.lat, lng: city.lng };
    state.city = { country: $('country').value, city: city.name };
    $('where-status').textContent = `نعرض القريب من وسط ${city.name}. للدقة اضغط «استخدم موقعي».`;
    savePlace();
    search();
}

async function useGps() {
    $('use-gps').disabled = true;
    $('where-status').textContent = 'جارٍ تحديد موقعك…';
    try {
        state.point = await position();
        const near = nearestCity(state.point);
        if (near) place.set(near.country, near.city);
        state.city = near && { country: near.country, city: near.city };
        savePlace();
        $('where-status').textContent = near ? `نعرض القريب من موقعك في ${near.city}.` : 'نعرض القريب من موقعك.';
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
    const fallback = () => holder.replaceChildren(icon(item.kind === 'request' ? 'search' : item.kind === 'service' ? 'user' : 'box'));
    if (!item.image) fallback();
    else holder.append(el('img', { src: item.image, alt: '', width: 480, height: 360, loading: 'lazy', onerror: fallback }));
    return holder;
}

function card(item) {
    return el('article', { class: 'card' },
        el('a', { class: 'card-link', href: `#p=${item.id}`, onclick: (event) => { event.preventDefault(); open(item); } },
            picture(item),
            el('div', { class: 'card-body' },
                kindBadge(item.kind),
                el('h3', {}, item.title),
                el('p', { class: 'muted small' }, [distanceText(item), placeText(item)].filter(Boolean).join(' · ')),
                el('p', { class: 'price' }, priceText(item)))));
}

function emptyState(title, text, action) {
    return el('div', { class: 'empty' }, el('h3', {}, title), el('p', { class: 'muted' }, text), action);
}

async function load(append = false) {
    const request = ++state.request;
    more.hidden = true;
    if (!append) {
        grid.setAttribute('aria-busy', 'true');
        $('count').textContent = 'جارٍ البحث…';
    }
    const params = new URLSearchParams({
        lat: state.point.lat.toFixed(3), lng: state.point.lng.toFixed(3), radius: $('radius').value, page: state.page,
    });
    if (form.elements.q.value.trim()) params.set('q', form.elements.q.value.trim());
    if (form.elements.category.value) params.set('category', form.elements.category.value);
    if (state.kind) params.set('kind', state.kind);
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
            grid.replaceChildren(emptyState('ما فيه إعلانات قريبة', 'وسّع المسافة، أو كن أول من يضيف إعلاناً في حيّك.',
                el('a', { class: 'btn primary', href: '/add' }, 'أضف إعلان')));
        }
        $('count').textContent = data.total ? `${data.total} إعلان ضمن ${$('radius').value} كم` : '';
        more.hidden = !data.hasMore;
    } catch (error) {
        if (request !== state.request) return;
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
            box.replaceChildren(
                el('p', {}, `تواصل مع ${c.name}`),
                el('div', { class: 'row-actions' },
                    c.whatsapp && el('a', { class: 'btn whatsapp', href: `https://wa.me/${c.phone}?text=${message}`, target: '_blank', rel: 'noopener noreferrer' }, icon('chat'), 'واتساب'),
                    c.call && el('a', { class: 'btn primary', href: `tel:+${c.phone}` }, icon('phone'), 'اتصال')),
                el('div', { class: 'number' }, number, el('button', { type: 'button', class: 'btn small', onclick: () => copy(number.value, number) }, 'نسخ')));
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
        ...['إعلان مخالف أو مسيء', 'احتيال أو طلب مبلغ مقدم', 'رقم لا يخص المعلن', 'غير متوفر'].map((r) => el('option', {}, r)));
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

function open(item) {
    document.querySelector('dialog[open]')?.close();
    const link = `${location.origin}/#p=${item.id}`;
    const share = el('button', { type: 'button', class: 'btn block' }, 'مشاركة الإعلان');
    share.addEventListener('click', async () => {
        if (navigator.share) await navigator.share({ title: item.title, url: link }).catch(() => {});
        else copy(link);
    });
    const node = dialog(item.title,
        item.image ? picture(item) : null,
        el('div', { class: 'body' },
            kindBadge(item.kind),
            el('h2', {}, item.title),
            el('p', { class: 'price' }, priceText(item)),
            item.description && el('p', { class: 'description' }, item.description),
            el('p', { class: 'muted' }, [item.name, placeText(item), distanceText(item), CATEGORIES[item.category]].filter(Boolean).join(' · ')),
            contactSection(item),
            share,
            reportSection(item)));
    history.replaceState(null, '', `#p=${item.id}`);
    node.addEventListener('close', () => history.replaceState(null, '', location.pathname));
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

$('kinds').replaceChildren(...[['', 'الكل'], ...Object.entries(KINDS)].map(([value, label]) => {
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
window.addEventListener('hashchange', openFromHash);

// نبدأ بالمدينة المحفوظة فوراً دون طلب إذن الموقع
useCity();
openFromHash();
