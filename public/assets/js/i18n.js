// الترجمة: النص العربي هو المفتاح، والإنجليزية من القاموس.
import { EN, PATTERNS } from './shared/en.js';

export const lang = document.documentElement.lang === 'en' ? 'en' : 'ar';
export const isEnglish = lang === 'en';

function translate(text) {
    if (Object.prototype.hasOwnProperty.call(EN, text)) return EN[text];
    for (const [pattern, build] of PATTERNS) {
        const match = text.match(pattern);
        if (match) return build(...match.slice(1));
    }
    return text;
}

/** t('ضمن {n} كم', { n: 5 }) */
export function t(text, values) {
    const out = isEnglish ? translate(text) : text;
    return values ? out.replace(/\{(\w+)\}/g, (whole, key) => (key in values ? values[key] : whole)) : out;
}

/** يترجم النصوص الثابتة المكتوبة في HTML. الأجزاء ذات data-only لها نسختان جاهزتان. */
function translatePage() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.nodeValue.replace(/\s+/g, ' ').trim();
        if (!text || node.parentElement.closest('[data-only], script')) continue;
        const out = translate(text);
        if (out !== text) node.nodeValue = node.nodeValue.replace(/\S[\s\S]*\S|\S/, () => out);
    }
    for (const name of ['placeholder', 'aria-label', 'title', 'alt']) {
        for (const element of document.querySelectorAll(`[${name}]`)) element.setAttribute(name, translate(element.getAttribute(name)));
    }
    document.title = translate(document.title);
}

if (isEnglish) translatePage();
document.documentElement.classList.remove('pending');
