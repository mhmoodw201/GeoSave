// إضافة إعلان.
import { CATEGORIES, CITY_KINDS, LIMITS } from './shared/data.js';
import { normalizePhone } from './shared/text.js';
import { $, api, el, icon, toast, copy, store, fillSelect, countryCity, position, nearestCity, myPosts, t } from './ui.js';
import { lang } from './i18n.js';
import './tips.js';
import { ownEndpoint, alertButtons } from './push.js';

const form = $('form');
const submit = form.querySelector('button[type=submit]');
const fields = form.elements;
let gps = null;
let picture = '';
let turnstileToken = '';
let widget;

const wanted = new URLSearchParams(location.search).get('type');
const initial = Object.prototype.hasOwnProperty.call(CITY_KINDS, wanted || '') ? wanted : 'request';
$('kind-options').replaceChildren(...Object.entries(CITY_KINDS).map(([value, label]) => el('label', { class: 'choice' },
    el('input', { type: 'radio', name: 'kind', value, checked: value === initial }), icon({ request: 'search', lend: 'gift', service: 'repair' }[value]), el('span', {}, t(label)))));
fillSelect($('category'), [['', t('اختر…')], ...Object.entries(CATEGORIES).map(([value, label]) => [value, t(label)])]);

const sync = () => {
    $('dial').textContent = `+${place.country().dial}`;
};
// نبقي الموقع الدقيق إذا اختار مدينة قريبة منه (بلدة غير موجودة في القائمة)، ونلغيه إذا اختار مدينة بعيدة
const clearGps = () => {
    const city = place.city();
    if (gps && Math.hypot(city.lat - gps.lat, city.lng - gps.lng) * 111 > 200) {
        gps = null;
        $('where-status').textContent = t('المدينة بعيدة عن موقعك، سيُستخدم مركز المدينة.');
    }
    sync();
};
const place = countryCity($('country'), $('city'), store.get('fazaa:place', null), clearGps);
form.addEventListener('change', sync);
sync();

$('use-gps').addEventListener('click', async () => {
    $('use-gps').disabled = true;
    $('where-status').textContent = t('جارٍ تحديد موقعك…');
    try {
        gps = await position();
        const near = nearestCity(gps);
        if (near) place.set(near.country, near.city);
        sync();
        $('where-status').textContent = t(near ? 'تم تحديد موقعك (يُحفظ تقريبياً بدقة نحو 100 متر).' : 'تم تحديد موقعك. اختر أقرب مدينة لك من القائمة.');
    } catch (error) {
        $('where-status').textContent = error.message;
    } finally {
        $('use-gps').disabled = false;
    }
});

/** يصغر الصورة ويعيد ترميزها (فتُحذف بيانات الموقع المخزنة داخلها) حتى تناسب الحد */
async function compress(file) {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    for (const [size, quality] of [[960, 0.8], [800, 0.7], [640, 0.65], [480, 0.55], [360, 0.5]]) {
        const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        let url = canvas.toDataURL('image/webp', quality);
        if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/jpeg', quality);
        if ((url.length - url.indexOf(',')) * 0.75 <= LIMITS.imageBytes) return url;
    }
    throw new Error(t('الصورة كبيرة جداً'));
}

$('image').addEventListener('change', async () => {
    const file = $('image').files[0];
    picture = '';
    $('preview').hidden = true;
    $('upload-text').textContent = t(file ? 'تغيير الصورة' : 'أضف صورة للغرض');
    if (!file) return;
    try {
        const url = await compress(file);
        picture = url.slice(url.indexOf(',') + 1);
        $('preview').src = url;
        $('preview').hidden = false;
    } catch {
        $('image').value = '';
        $('upload-text').textContent = t('أضف صورة للغرض');
        toast(t('تعذرت قراءة الصورة. جرّب صورة أخرى بصيغة JPG أو PNG.'));
    }
});

function showError(message, field) {
    $('error').textContent = t(message);
    $('error').hidden = false;
    (field || $('error')).focus();
}

function problem() {
    if (fields.title.value.trim().length < 3) return ['اكتب عنواناً من 3 أحرف على الأقل.', fields.title];
    if (!fields.category.value) return ['اختر التصنيف.', fields.category];
    if (fields.name.value.trim().length < 2) return ['اكتب اسمك أو كنيتك.', fields.name];
    if (!normalizePhone(fields.phone.value, place.country().dial)) return ['رقم الجوال غير صحيح.', fields.phone];
    if (!fields.acceptTerms.checked) return ['وافق على الشروط للنشر.', fields.acceptTerms];
    return null;
}

form.addEventListener('submit', async (event) => {
    event.preventDefault();
    $('error').hidden = true;
    const found = problem();
    if (found) return showError(...found);
    const city = place.city();
    const point = gps || city;
    submit.disabled = true;
    submit.textContent = t('جارٍ النشر…');
    try {
        const result = await api('/posts', {
            method: 'POST',
            body: {
                kind: fields.kind.value, category: fields.category.value, title: fields.title.value,
                description: fields.description.value, image: picture,
                country: fields.country.value, city: fields.city.value, area: fields.area.value,
                lat: point.lat, lng: point.lng, precise: Boolean(gps),
                name: fields.name.value, phone: fields.phone.value,
                whatsapp: true, call: true, lang,
                acceptTerms: true, website: fields.website.value, turnstile: turnstileToken, pushEndpoint: await ownEndpoint(),
            },
        });
        const manage = `${location.origin}/my#manage=${result.id}.${result.token}`;
        myPosts.add({ id: result.id, token: result.token });
        form.hidden = true;
        $('manage-link').value = manage;
        $('view').href = `/#p=${result.id}`;
        $('alerts-box').replaceChildren(el('p', { class: 'muted small' }, t('فعّل التنبيه ليصلك طلب التواصل:')), alertButtons({ telegram: `/posts/${result.id}/telegram`, headers: { 'X-Manage-Token': result.token } }));
        $('done').hidden = false;
        $('done').focus();
    } catch (error) {
        showError(error.message);
        submit.disabled = false;
        submit.textContent = t('نشر');
        if (widget !== undefined) window.turnstile.reset(widget);
    }
});

// ننبه من لديه إعلان قبل أن يعبّئ النموذج (الخادم هو من يفرض القاعدة)
(async () => {
    for (const entry of myPosts.all().filter((p) => !p.road).slice(0, 3)) {
        const found = await api(`/posts/${entry.id}`, { headers: { 'X-Manage-Token': entry.token } }).catch(() => null);
        if (found && !found.item.expired) {
            $('has-post').hidden = false;
            return;
        }
    }
})();

$('copy').addEventListener('click', () => copy($('manage-link').value, $('manage-link')));

api('/config').then(({ turnstileSiteKey }) => {
    if (!turnstileSiteKey) return;
    const script = el('script', { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', async: true });
    script.addEventListener('load', () => {
        widget = window.turnstile.render('#turnstile', { sitekey: turnstileSiteKey, language: lang, callback: (token) => { turnstileToken = token; } });
    });
    document.head.append(script);
}).catch(() => {});
