// التحقق من مدخلات الإعلان. كل قيمة يجب أن تكون من النوع المتوقع.
import { dialOf } from '../public/assets/js/shared/dial.js';
import { nearestPlace } from './places.js';
import { KINDS, CATEGORIES, ROAD_PROBLEMS, LIMITS } from '../public/assets/js/shared/data.js';
import { latinDigits, normalizePhone } from '../public/assets/js/shared/text.js';
import { HttpError } from './http.js';
import { moderate } from './moderation.js';
import { cleanJpeg, cleanWebp } from './image.js';

const has = (object, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(object, key);
// محارف التحكم ومحارف قلب اتجاه النص (تستخدم للتضليل)
const UNSAFE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;

export function clean(value, label, { min = 0, max }) {
    if (value === undefined && min === 0) return '';
    if (typeof value !== 'string') throw new HttpError(400, `الحقل "${label}" مطلوب.`);
    const result = value.replace(UNSAFE, '').trim();
    if (result.length < min) throw new HttpError(400, `الحقل "${label}" قصير جداً.`);
    if (result.length > max) throw new HttpError(400, `الحقل "${label}" أطول من ${max} حرفاً.`);
    return result;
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
    const clean = jpeg ? cleanJpeg(bytes) : cleanWebp(bytes);
    if (!clean) throw bad;
    return { bytes: clean, type: jpeg ? 'image/jpeg' : 'image/webp' };
}

export function parsePost(body) {
    if (!has(KINDS, body.kind)) throw new HttpError(400, 'اختر نوع الإعلان.');
    const road = body.kind === 'road';
    if (!has(road ? ROAD_PROBLEMS : CATEGORIES, body.category)) throw new HttpError(400, road ? 'اختر نوع المشكلة.' : 'اختر التصنيف.');
    // الموقع من الجهاز إلزامي، ومنه تُستخرج الدولة والمدينة: لا يختارها الناشر
    if (body.precise !== true) throw new HttpError(400, 'حدد موقعك بدقة أولاً.');
    const lat = number(body.lat, 'الموقع', -90, 90);
    const lng = number(body.lng, 'الموقع', -180, 180);
    // مفتاح الرقم يختاره الناشر؛ ودولة الإعلان من موقعه إن كان قرب مدينة نعرفها
    const known = nearestPlace({ lat, lng });
    const dial = dialOf(body.phoneCountry) || dialOf(known.country);
    if (!dial) throw new HttpError(400, 'اختر مفتاح دولة رقمك.');
    const phone = typeof body.phone === 'string' && body.phone.length <= 25 ? normalizePhone(body.phone, dial) : null;
    if (!phone) throw new HttpError(400, 'رقم الجوال غير صحيح.');
    const whatsapp = body.whatsapp === true;
    const call = body.call === true;
    if (!whatsapp && !call) throw new HttpError(400, 'اختر طريقة تواصل واحدة على الأقل.');
    if (body.acceptTerms !== true) throw new HttpError(400, 'يجب الموافقة على الشروط قبل النشر.');

    const post = {
        kind: body.kind,
        category: body.category,
        title: road ? ROAD_PROBLEMS[body.category] : clean(body.title, 'العنوان', { min: 3, max: LIMITS.title }),
        description: clean(body.description, 'الوصف', { max: LIMITS.description }),
        country: known.country,
        city: known.city.slice(0, LIMITS.city),
        area: clean(body.area, 'الحي', { max: LIMITS.area }),
        // المدينة: نقرب إلى نحو 100 متر حتى لا يُكشف المنزل. الطريق: موقع دقيق (نحو متر) ليصل المساعد
        lat: Number(lat.toFixed(road ? 5 : 3)),
        lng: Number(lng.toFixed(road ? 5 : 3)),
        precise: true,
        // عام: الرقم (وموقع طلب الطريق) يظهران لمن يطلب. خاص (الافتراضي): طلب ثم قبول
        open: body.open === true,
        contactName: clean(body.name, 'الاسم', { min: 2, max: LIMITS.name }),
        phone,
        whatsapp,
        call,
        ...image(road ? '' : body.image),
    };
    moderate(post.title, post.description, post.contactName, post.area, post.city);
    return post;
}
