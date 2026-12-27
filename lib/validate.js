// التحقق من مدخلات الإعلان. كل قيمة يجب أن تكون من النوع المتوقع.
import { COUNTRIES, KINDS, CATEGORIES, LIMITS } from '../public/assets/js/shared/data.js';
import { latinDigits, normalizePhone } from '../public/assets/js/shared/text.js';
import { HttpError } from './http.js';

const has = (object, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(object, key);
// محارف التحكم ومحارف قلب اتجاه النص (تستخدم للتضليل)
const UNSAFE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;

function text(value, label, { min = 0, max }) {
    if (value === undefined && min === 0) return '';
    if (typeof value !== 'string') throw new HttpError(400, `الحقل "${label}" مطلوب.`);
    const clean = value.replace(UNSAFE, '').trim();
    if (clean.length < min) throw new HttpError(400, `الحقل "${label}" قصير جداً.`);
    if (clean.length > max) throw new HttpError(400, `الحقل "${label}" أطول من ${max} حرفاً.`);
    return clean;
}

export function number(value, label, min, max) {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(latinDigits(value)) : NaN;
    if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `قيمة "${label}" غير صحيحة.`);
    return n;
}

/** صورة JPEG أو WebP بصيغة base64 — نتحقق من البايتات الأولى وليس من الاسم أو النوع المعلن */
export function image(value) {
    if (value === undefined || value === null || value === '') return { bytes: null, type: null };
    const bad = new HttpError(400, 'الصورة غير صالحة أو كبيرة جداً.');
    if (typeof value !== 'string' || value.length > Math.ceil(LIMITS.imageBytes / 3) * 4) throw bad;
    let bytes;
    try {
        bytes = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
    } catch {
        throw bad;
    }
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const tag = (from) => String.fromCharCode(...bytes.slice(from, from + 4));
    const webp = tag(0) === 'RIFF' && tag(8) === 'WEBP';
    if (bytes.length > LIMITS.imageBytes || (!jpeg && !webp)) throw bad;
    return { bytes, type: jpeg ? 'image/jpeg' : 'image/webp' };
}

export function parsePost(body) {
    if (!has(KINDS, body.kind)) throw new HttpError(400, 'اختر نوع الإعلان.');
    if (!has(CATEGORIES, body.category)) throw new HttpError(400, 'اختر التصنيف.');
    const country = COUNTRIES.find((c) => c.code === body.country);
    if (!country) throw new HttpError(400, 'اختر الدولة.');
    const phone = typeof body.phone === 'string' && body.phone.length <= 25 ? normalizePhone(body.phone, country.dial) : null;
    if (!phone) throw new HttpError(400, 'رقم الجوال غير صحيح.');
    const whatsapp = body.whatsapp === true;
    const call = body.call === true;
    if (!whatsapp && !call) throw new HttpError(400, 'اختر طريقة تواصل واحدة على الأقل.');
    if (body.acceptTerms !== true) throw new HttpError(400, 'يجب الموافقة على الشروط قبل النشر.');

    return {
        kind: body.kind,
        category: body.category,
        title: text(body.title, 'العنوان', { min: 3, max: LIMITS.title }),
        description: text(body.description, 'الوصف', { max: LIMITS.description }),
        price: body.kind === 'rent' ? Math.round(number(body.price, 'السعر اليومي', 0.1, 10_000_000) * 100) / 100 : 0,
        country: country.code,
        city: text(body.city, 'المدينة', { min: 2, max: LIMITS.city }),
        area: text(body.area, 'الحي', { max: LIMITS.area }),
        // نقرب الإحداثيات إلى نحو 100 متر حتى لا يُكشف موقع المنزل
        lat: Math.round(number(body.lat, 'الموقع', -90, 90) * 1000) / 1000,
        lng: Math.round(number(body.lng, 'الموقع', -180, 180) * 1000) / 1000,
        precise: body.precise === true,
        contactName: text(body.name, 'الاسم', { min: 2, max: LIMITS.name }),
        phone,
        whatsapp,
        call,
        ...image(body.image),
    };
}
