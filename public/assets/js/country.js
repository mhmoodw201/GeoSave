// دولة الزائر: لمفتاح الرقم ورقم الطوارئ. القائمة قابلة للتغيير دائماً.
import { api, el, findPlace, t, isEnglish } from './ui.js';
import { DIAL, dialOf } from './shared/dial.js';

const names = new Intl.DisplayNames([isEnglish ? 'en' : 'ar'], { type: 'region' });
const label = (code) => {
    try { return names.of(code); } catch { return code; }
};

/** أقرب مدينة نعرفها، ثم دولة الاتصال، ثم منطقة لغة الجهاز */
export async function detectCountry(point) {
    const near = point && await findPlace(point);
    if (dialOf(near?.country)) return near.country;
    const { country } = await api('/where').catch(() => ({ country: '' }));
    if (dialOf(country)) return country;
    const region = (navigator.languages || [navigator.language]).map((tag) => tag.split('-')[1]?.toUpperCase()).find(dialOf);
    return region || '';
}

/** خانة المفتاح: يظهر الرقم وحده، والقائمة فوقه بأسماء الدول */
export function dialPicker(holder) {
    const shown = el('b', {}, '+');
    const select = el('select', { 'aria-label': t('مفتاح الدولة') },
        el('option', { value: '' }, t('اختر الدولة')),
        ...Object.keys(DIAL).map((code) => [code, label(code)]).sort((a, b) => a[1].localeCompare(b[1], isEnglish ? 'en' : 'ar'))
            .map(([code, name]) => el('option', { value: code }, `${name} +${DIAL[code]}`)));
    let chosen = false; // اختيار المستخدم لا يتبدل بتغير الموقع
    const paint = () => { shown.textContent = `+${dialOf(select.value)}`; };
    select.addEventListener('change', () => { chosen = true; paint(); });
    holder.classList.add('dial');
    holder.replaceChildren(shown, el('span', { class: 'caret', 'aria-hidden': 'true' }), select);
    return {
        get country() { return select.value; },
        get dial() { return dialOf(select.value); },
        set(code) {
            if (chosen || !dialOf(code)) return;
            select.value = code;
            paint();
        },
    };
}
