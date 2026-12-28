// نافذة التعليمات والنصائح، وشريط الآيفون العلوي.
import { el, icon, dialog, store, t } from './ui.js';
import './header.js';
import './inbox.js';
import './feedback.js';
import './tabbar.js';

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

const SECTIONS = [
    ['على الآيفون (لتصلك الإشعارات)', ['افتح فزعة في متصفح Safari.', 'اضغط زر المشاركة (المربع والسهم).', 'اختر «إضافة إلى الشاشة الرئيسية».', 'افتح فزعة من الأيقونة، ثم اضغط زر الجرس واسمح بالإشعارات.', 'يلزم iOS 16.4 أو أحدث.'], true],
    ['على الأندرويد والحاسوب', ['اضغط زر الجرس أعلى الصفحة ثم «تنبيه طلبات الفزعة القريبة».', 'اختر المسافة، ثم اسمح بالإشعارات والموقع.', 'إذا انتقلت لمكان آخر، افتح النافذة واضغط «حفظ وتحديث موقعي».'], true],
    ['سلامتك أولاً', ['في الحوادث والخطر اتصل بالطوارئ قبل أي شيء.', 'لا تحوّل أي مبلغ؛ فزعة مجانية تماماً.', 'لا تشارك رمز التحقق أو رقم الهوية أو بيانات البنك مع أحد.', 'التق في مكان عام، وأخبر قريباً بوجهتك إن خرجت لمساعدة أحد.', 'أبلغ عن أي إعلان مشبوه من داخل الإعلان.'], false],
];

export function openTips() {
    dialog(t('التعليمات والنصائح'), el('div', { class: 'body' },
        el('h2', {}, t('التعليمات والنصائح')),
        ...SECTIONS.map(([title, items, ordered]) => el('section', { class: 'tips' },
            el('h3', {}, t(title)),
            el(ordered ? 'ol' : 'ul', {}, ...items.map((text) => el('li', {}, t(text))))))));
}

const link = () => el('button', { type: 'button', class: 'link', onclick: openTips }, t('التعليمات والنصائح'));

/** الشريط للآيفون فقط، لأن الإشعارات فيه تحتاج خطوة لا يعرفها أغلب الناس */
function addBar() {
    if (!isIos() || installed() || store.get('fazaa:tip-closed', false)) return;
    const bar = el('aside', { class: 'tip-bar', 'aria-label': t('نصيحة') },
        el('p', {}, t('على الآيفون: أضف فزعة إلى الشاشة الرئيسية لتصلك الإشعارات.'), ' ', link()),
        el('button', { type: 'button', class: 'tip-close', 'aria-label': t('إغلاق النصيحة'), onclick: () => { bar.remove(); store.set('fazaa:tip-closed', true); } }, icon('x')));
    document.querySelector('header').before(bar);
}

addBar();
document.querySelector('.foot-links')?.append(link());
