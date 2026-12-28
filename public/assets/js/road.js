// طلب فزعة: موقع دقيق، نوع العطل، ووسيلة تواصل.
import { ROAD_PROBLEMS } from './shared/data.js';
import { normalizePhone } from './shared/text.js';
import { dialPicker, detectCountry } from './country.js';
import { $, api, el, itemIcon, toast, copy, store, position, locatedText, myPosts, confirmAction, emergencyText, mapsLink, dialog, icon, t } from './ui.js';
import { lang } from './i18n.js';
import './tips.js';
import { ownEndpoint, alertButtons } from './push.js';

const form = $('form');
const fields = form.elements;
const submit = form.querySelector('button[type=submit]');
const me = store.get('fazaa:me', {});
let point = null;
let turnstileToken = '';
let widget;

$('problems').replaceChildren(...Object.entries(ROAD_PROBLEMS).map(([value, label]) => el('label', { class: 'choice' },
    el('input', { type: 'radio', name: 'problem', value }), itemIcon('road', value), el('span', {}, t(label)))));

/** مفتاح الدولة ورقم الطوارئ يتبعان الموقع */
const picker = dialPicker($('dial'));
detectCountry(null).then(picker.set);
fields.namedItem('name').value = me.name || '';
fields.phone.value = me.phone || '';

async function locate() {
    $('use-gps').disabled = true;
    $('where-status').textContent = t('جارٍ تحديد موقعك…');
    try {
        point = await position();
        detectCountry(point).then((country) => {
            picker.set(country);
            if (country) $('emergency').textContent = emergencyText(country);
        });
        $('where-status').replaceChildren(locatedText(point), ' ', el('a', { href: mapsLink(point), target: '_blank', rel: 'noopener noreferrer' }, t('تأكد منه على الخريطة')));
    } catch (error) {
        point = null;
        $('where-status').textContent = error.message;
    } finally {
        $('use-gps').disabled = false;
    }
}
$('use-gps').addEventListener('click', locate);
locate();

function showError(message, field) {
    $('error').textContent = t(message);
    $('error').hidden = false;
    (field || $('error')).focus();
}

function problem() {
    if (!point) return ['اضغط «شارك موقعي» أولاً.', $('use-gps')];
    if (!fields.problem.value) return ['اختر نوع المشكلة.', form.querySelector('input[name=problem]')];
    if (fields.namedItem('name').value.trim().length < 2) return ['اكتب اسمك أو كنيتك.', fields.namedItem('name')];
    if (!picker.dial) return ['اختر مفتاح دولة رقمك.', $('dial').querySelector('select')];
    if (!normalizePhone(fields.phone.value, picker.dial)) return ['رقم الجوال غير صحيح.', fields.phone];
    if (!fields.acceptTerms.checked) return ['وافق على مشاركة موقعك ورقمك.', fields.acceptTerms];
    return null;
}

form.addEventListener('submit', async (event) => {
    event.preventDefault();
    $('error').hidden = true;
    const found = problem();
    if (found) return showError(...found);
    submit.disabled = true;
    submit.textContent = t('جارٍ الإرسال…');
    try {
        const result = await api('/posts', {
            method: 'POST',
            body: {
                kind: 'road', category: fields.problem.value, description: fields.description.value,
                area: '',
                lat: point.lat, lng: point.lng, precise: true,
                name: fields.namedItem('name').value, phone: fields.phone.value, phoneCountry: picker.country, whatsapp: true, call: true, lang, open: fields.mode.value === 'public',
                acceptTerms: true, website: fields.website.value, turnstile: turnstileToken, pushEndpoint: await ownEndpoint(),
            },
        });
        store.set('fazaa:me', { name: fields.namedItem('name').value.trim(), phone: fields.phone.value.trim() });
        myPosts.add({ id: result.id, token: result.token, road: true });
        done(result);
    } catch (error) {
        showError(error.message);
        submit.disabled = false;
        submit.textContent = t('أطلب الفزعة');
        if (widget !== undefined) window.turnstile.reset(widget);
    }
});

function done({ id, token, notified }) {
    const headers = { 'X-Manage-Token': token };
    const open = fields.mode.value === 'public';
    $('requests').hidden = open;
    $('requests').href = `/chat#post=${id}`;
    if (open) $('seen').textContent = t('رقمك وموقعك ظاهران لمن يطلب التواصل.');
    else $('alerts-box').replaceChildren(alertButtons({ telegram: `/posts/${id}/telegram`, headers }));
    $('manage-link').value = `${location.origin}/my#manage=${id}.${token}`;
    form.hidden = true;
    $('notified').textContent = notified
        ? t('أرسلنا تنبيهاً إلى {n} من القريبين المفعّلين للإشعارات.', { n: notified })
        : t('لا يوجد قريبون مفعّلون للإشعارات بعد. طلبك ظاهر لكل من يفتح فزعة بالقرب منك.');
    $('done').hidden = false;
    $('done').focus();

    const timer = setInterval(async () => {
        if (document.hidden) return;
        try {
            const { item } = await api(`/posts/${id}`, { headers });
            if (item.contacts) $('seen').textContent = t(item.open ? 'طُلب رقمك {n} مرة. انتظر الاتصال.' : 'وصلك {n} من طلبات التواصل. اقبل أحدها.', { n: item.contacts });
        } catch (error) {
            if (error.status === 404) clearInterval(timer);
        }
    }, 10_000);

    $('stop').addEventListener('click', async () => {
        if (!(await confirmAction(t('توقف الطلب ويُحذف موقعك؟'), t('أوقف الطلب')))) return;
        try {
            await api(`/posts/${id}`, { method: 'DELETE', headers });
            clearInterval(timer);
            myPosts.remove(id);
            toast(t('توقف الطلب. الحمد لله على السلامة'));
            setTimeout(() => location.assign('/#road'), 1200);
        } catch (error) {
            toast(error.message);
        }
    });
}

$('share-location').addEventListener('click', async () => {
    const button = $('share-location');
    button.disabled = true;
    try {
        const here = await position();
        const text = t('هذا موقعي: {link}', { link: mapsLink(here) });
        const link = el('a', { class: 'btn whatsapp block', href: `https://wa.me/?text=${encodeURIComponent(text)}`, target: '_blank', rel: 'noopener noreferrer' }, icon('chat'), t('اختر من ترسل له'));
        dialog(t('إرسال موقعي'), el('div', { class: 'body' }, el('h2', {}, t('موقعك جاهز')), el('p', { class: 'muted' }, t('لا يُنشر ولا يُحفظ لدينا.')), link));
    } catch (error) {
        toast(error.message);
    } finally {
        button.disabled = false;
    }
});

$('copy').addEventListener('click', () => copy($('manage-link').value, $('manage-link')));

api('/config').then(({ turnstileSiteKey }) => {
    if (!turnstileSiteKey) return;
    const script = el('script', { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', async: true });
    script.addEventListener('load', () => {
        widget = window.turnstile.render('#turnstile', { sitekey: turnstileSiteKey, language: lang, callback: (token) => { turnstileToken = token; } });
    });
    document.head.append(script);
}).catch(() => {});
