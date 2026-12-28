// شريط النصيحة العلوي ونافذة التعليمات والنصائح.
import { el, icon, dialog, store } from './ui.js';

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

const SECTIONS = [
    ['على الآيفون (لتصلك الإشعارات)', ['افتح فزعة في متصفح Safari.', 'اضغط زر المشاركة (المربع والسهم).', 'اختر «إضافة إلى الشاشة الرئيسية».', 'افتح فزعة من الأيقونة، ثم اضغط «نبّهني بالطلبات القريبة» واسمح بالإشعارات.', 'يلزم iOS 16.4 أو أحدث.'], true],
    ['على الأندرويد والحاسوب', ['اضغط «نبّهني بالطلبات القريبة».', 'اختر المسافة، ثم اسمح بالإشعارات والموقع.', 'إذا انتقلت لمكان آخر، افتح النافذة واضغط «حفظ وتحديث موقعي».'], true],
    ['سلامتك أولاً', ['في الحوادث والخطر اتصل بالطوارئ قبل أي شيء.', 'لا تحوّل أي مبلغ؛ فزعة مجانية تماماً.', 'لا تشارك رمز التحقق أو رقم الهوية أو بيانات البنك مع أحد.', 'التق في مكان عام، وأخبر قريباً بوجهتك إن خرجت لمساعدة أحد.', 'أبلغ عن أي إعلان مشبوه من داخل الإعلان.'], false],
];

export function openTips() {
    dialog('التعليمات والنصائح', el('div', { class: 'body' },
        el('h2', {}, 'التعليمات والنصائح'),
        ...SECTIONS.map(([title, items, ordered]) => el('section', { class: 'tips' },
            el('h3', {}, title),
            el(ordered ? 'ol' : 'ul', {}, ...items.map((text) => el('li', {}, text)))))));
}

const link = (text) => el('button', { type: 'button', class: 'link', onclick: openTips }, text);

function addBar() {
    if (store.get('fazaa:tip-closed', false)) return;
    const text = isIos() && !installed()
        ? 'على الآيفون: أضف فزعة إلى الشاشة الرئيسية لتصلك الإشعارات.'
        : 'نصيحة: فزعة مجانية، فلا تحوّل أي مبلغ لأحد.';
    const bar = el('aside', { class: 'tip-bar', 'aria-label': 'نصيحة' },
        el('p', {}, text, ' ', link('التعليمات والنصائح')),
        el('button', { type: 'button', class: 'tip-close', 'aria-label': 'إغلاق النصيحة', onclick: () => { bar.remove(); store.set('fazaa:tip-closed', true); } }, icon('x')));
    document.querySelector('header').before(bar);
}

addBar();
// رابط دائم في أسفل الصفحة بعد إغلاق الشريط
document.querySelector('.foot .wrap')?.append(el('p', {}, link('التعليمات والنصائح')));
