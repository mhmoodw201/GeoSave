// فلترة المحتوى الضار قبل النشر: الروابط، أرقام التواصل داخل النص، والممنوعات.
// الفلتر يقلل الإساءة ولا يمنعها كلها؛ البلاغات والإشراف مكملان له.
import { searchable } from '../public/assets/js/shared/text.js';
import { HttpError } from './http.js';

const LINK = /(https?:\/\/|www\.|\b(t|wa)\.me\b|\b[a-z0-9-]{2,}\.(com|net|org|info|io|me|co|xyz|link|shop|site|online|top|ly|app|sa|ae|eg)\b)/i;
// ثمانية أرقام فأكثر (قد تفصلها مسافات أو شرطات) = رقم تواصل خارج خانته
const PHONE = /(\d[\s\-.()]{0,2}){8,}/;

// كلمات كاملة فقط، حتى لا تُمنع أدوات عادية (مسدس دهان، رشاش ماء، ماكينة قص الحشيش، كرسي مساج)
const WORDS = [
    'مخدرات', 'كبتاجون', 'كبتاغون', 'شبو', 'ذخيرة', 'ذخائر', 'سلاح', 'أسلحة', 'قمار', 'مراهنات', 'خمر', 'خمور',
    'دعارة', 'سكس', 'بورن', 'إباحي', 'إباحية', 'porn', 'sex', 'casino', 'viagra',
];
const PHRASES = ['حبوب مخدرة', 'سداد قروض', 'تسديد قروض', 'استخراج قروض', 'ربح سريع', 'استثمار مضمون', 'بيع أعضاء'];

const normalize = (text) => searchable(text).replace(/(\p{L})\1{2,}/gu, '$1');
const words = (text) => normalize(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** الكلمة وصيغها دون حروف العطف وأل التعريف */
const forms = (word) => [word, word.replace(/^[وفبل]/, ''), word.replace(/^(و|ف|ب)?(ال|لل)/, '')];

const BANNED = new Set(WORDS.map(normalize));
const BANNED_PHRASES = PHRASES.map((phrase) => words(phrase).map((w) => forms(w)[2]).join(' '));

export const hasLink = (text) => LINK.test(searchable(text));

export function contentProblem(...texts) {
    for (const text of texts) {
        const plain = searchable(text);
        if (LINK.test(plain)) return 'لا يُسمح بالروابط داخل الإعلان.';
        if (PHONE.test(plain)) return 'اكتب رقم التواصل في خانته فقط، لا داخل النص.';
        const list = words(text);
        const phrase = ` ${list.map((w) => forms(w)[2]).join(' ')} `;
        if (list.some((w) => forms(w).some((form) => BANNED.has(form))) || BANNED_PHRASES.some((p) => phrase.includes(` ${p} `))) {
            return 'الإعلان يحتوي على محتوى ممنوع. راجع شروط الاستخدام.';
        }
    }
    return null;
}

export function moderate(...texts) {
    const problem = contentProblem(...texts);
    if (problem) throw new HttpError(400, problem);
}
