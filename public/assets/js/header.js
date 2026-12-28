// زرا المظهر واللغة في رأس كل صفحة.
import { el, icon, toast, store, t } from './ui.js';
import { isEnglish } from './i18n.js';

const root = document.documentElement;
const system = window.matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : system.matches);

const theme = el('button', { type: 'button', class: 'nav', id: 'theme' });

function paint() {
    const label = t(isDark() ? 'الوضع الفاتح' : 'الوضع الداكن');
    theme.replaceChildren(icon(isDark() ? 'sun' : 'moon'));
    theme.setAttribute('aria-label', label);
    theme.title = label;
    // لون شريط المتصفح يتبع المظهر المختار
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = isDark() ? '#132020' : '#ffffff';
}

theme.addEventListener('click', () => {
    const next = isDark() ? 'light' : 'dark';
    root.dataset.theme = next;
    store.set('fazaa:theme', next);
    paint();
});
system.addEventListener('change', paint);

// تُعرض اللغة الأخرى بحروفها
const language = el('button', { type: 'button', class: 'nav', id: 'lang', lang: isEnglish ? 'ar' : 'en', 'aria-label': isEnglish ? 'العربية' : 'English', title: isEnglish ? 'العربية' : 'English' }, isEnglish ? 'ع' : 'EN');
language.addEventListener('click', () => {
    if (store.set('fazaa:lang', isEnglish ? 'ar' : 'en')) location.reload();
    else toast(t('المتصفح يمنع الحفظ. أبقِ رابط الإدارة عندك.'));
});

paint();
document.querySelector('header nav')?.prepend(language, theme);
