// طلب فزعة: موقع دقيق، نوع العطل، ووسيلة تواصل.
import { ROAD_PROBLEMS } from './shared/data.js';
import { normalizePhone } from './shared/text.js';
import { $, api, el, toast, copy, store, countryCity, position, nearestCity, myPosts, confirmAction, emergencyText, mapsLink } from './ui.js';
import './tips.js';
import { ownEndpoint } from './push.js';

const form = $('form');
const fields = form.elements;
const submit = form.querySelector('button[type=submit]');
const me = store.get('fazaa:me', {});
let point = null;
let turnstileToken = '';
let widget;

$('problems').replaceChildren(...Object.entries(ROAD_PROBLEMS).map(([value, label]) => el('label', { class: 'choice' },
    el('input', { type: 'radio', name: 'problem', value }), el('span', {}, label))));

const place = countryCity($('country'), $('city'), store.get('fazaa:place', null), () => sync());
function sync() {
    $('dial').textContent = `+${place.country().dial}`;
    $('emergency').textContent = emergencyText(place.country().code);
}
sync();
fields.namedItem('name').value = me.name || '';
fields.phone.value = me.phone || '';

async function locate() {
    $('use-gps').disabled = true;
    $('where-status').textContent = 'جارٍ تحديد موقعك…';
    try {
        point = await position();
        const near = nearestCity(point);
        if (near) place.set(near.country, near.city);
        sync();
        $('where-status').replaceChildren('تم تحديد موقعك. ', el('a', { href: mapsLink(point), target: '_blank', rel: 'noopener noreferrer' }, 'تأكد منه على الخريطة'));
    } catch (error) {
        point = null;
        $('where-status').textContent = error.message.replace(' اختر المدينة بدلاً منه.', ' فعّل الإذن ثم حاول مرة أخرى.').replace(' اختر المدينة.', ' حاول مرة أخرى.');
    } finally {
        $('use-gps').disabled = false;
    }
}
$('use-gps').addEventListener('click', locate);

function showError(message, field) {
    $('error').textContent = message;
    $('error').hidden = false;
    (field || $('error')).focus();
}

function problem() {
    if (!point) return ['اضغط «شارك موقعي» أولاً.', $('use-gps')];
    if (!fields.problem.value) return ['اختر نوع المشكلة.', form.querySelector('input[name=problem]')];
    if (fields.namedItem('name').value.trim().length < 2) return ['اكتب اسمك أو كنيتك.', fields.namedItem('name')];
    if (!normalizePhone(fields.phone.value, place.country().dial)) return ['رقم الجوال غير صحيح.', fields.phone];
    if (!fields.acceptTerms.checked) return ['وافق على مشاركة موقعك ورقمك.', fields.acceptTerms];
    return null;
}

form.addEventListener('submit', async (event) => {
    event.preventDefault();
    $('error').hidden = true;
    const found = problem();
    if (found) return showError(...found);
    submit.disabled = true;
    submit.textContent = 'جارٍ الإرسال…';
    // المدينة تُرسل فقط إن كان الموقع قريباً منها (الطرق السريعة قد تكون بعيدة)
    const near = nearestCity(point);
    try {
        const result = await api('/posts', {
            method: 'POST',
            body: {
                kind: 'road', category: fields.problem.value, description: fields.description.value,
                country: fields.country.value, city: near ? near.city : '', area: '',
                lat: point.lat, lng: point.lng, precise: true,
                name: fields.namedItem('name').value, phone: fields.phone.value, whatsapp: true, call: true,
                acceptTerms: true, website: fields.website.value, turnstile: turnstileToken, pushEndpoint: await ownEndpoint(),
            },
        });
        store.set('fazaa:me', { name: fields.namedItem('name').value.trim(), phone: fields.phone.value.trim() });
        myPosts.add({ id: result.id, token: result.token, road: true });
        done(result);
    } catch (error) {
        showError(error.message);
        submit.disabled = false;
        submit.textContent = 'أطلب الفزعة';
        if (widget !== undefined) window.turnstile.reset(widget);
    }
});

function done({ id, token, notified }) {
    const headers = { 'X-Manage-Token': token };
    const link = `${location.origin}/#p=${id}`;
    const text = `أطلب فزعة في الطريق: ${ROAD_PROBLEMS[fields.problem.value]}\nموقعي: ${mapsLink(point)}\n${link}`;
    $('share-request').href = `https://wa.me/?text=${encodeURIComponent(text)}`;
    $('manage-link').value = `${location.origin}/my#manage=${id}.${token}`;
    form.hidden = true;
    $('notified').textContent = notified
        ? `أرسلنا تنبيهاً إلى ${notified} من القريبين المفعّلين للإشعارات.`
        : 'لا يوجد قريبون مفعّلون للإشعارات بعد، فأرسل الطلب لقروباتك.';
    $('done').hidden = false;
    $('done').focus();

    const timer = setInterval(async () => {
        if (document.hidden) return;
        try {
            const { item } = await api(`/posts/${id}`, { headers });
            if (item.contacts) $('seen').textContent = `طُلب رقمك ${item.contacts} مرة. انتظر الاتصال.`;
        } catch (error) {
            if (error.status === 404) clearInterval(timer);
        }
    }, 20_000);

    $('stop').addEventListener('click', async () => {
        if (!(await confirmAction('توقف الطلب ويُحذف موقعك؟', 'أوقف الطلب'))) return;
        try {
            await api(`/posts/${id}`, { method: 'DELETE', headers });
            clearInterval(timer);
            myPosts.remove(id);
            toast('توقف الطلب. الحمد لله على السلامة');
            setTimeout(() => location.assign('/#road'), 1200);
        } catch (error) {
            toast(error.message);
        }
    });
}

$('copy').addEventListener('click', () => copy($('manage-link').value, $('manage-link')));

api('/config').then(({ turnstileSiteKey }) => {
    if (!turnstileSiteKey) return;
    const script = el('script', { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', async: true });
    script.addEventListener('load', () => {
        widget = window.turnstile.render('#turnstile', { sitekey: turnstileSiteKey, language: 'ar', callback: (token) => { turnstileToken = token; } });
    });
    document.head.append(script);
}).catch(() => {});
