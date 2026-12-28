// أدوات الواجهة: طلبات الواجهة البرمجية، بناء العناصر بأمان (نصوص فقط)، والتنبيهات.
import { COUNTRIES, KINDS, EMERGENCY } from './shared/data.js';

export async function api(path, { method = 'GET', body, headers } = {}) {
    let response;
    try {
        response = await fetch(`/api${path}`, {
            method,
            headers: { 'X-Requested-With': 'Fazaa', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
            body: body ? JSON.stringify(body) : undefined,
        });
    } catch {
        throw new Error('تعذر الاتصال. تحقق من الإنترنت وحاول مرة أخرى.');
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || 'حدث خطأ، حاول لاحقاً.'), { status: response.status });
    return data;
}

export const $ = (id) => document.getElementById(id);

export function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value === false || value === null || value === undefined) continue;
        if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value === true ? '' : value);
    }
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return node;
}

export function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', `/assets/icons.svg#${name}`);
    svg.append(use);
    return svg;
}

let toastTimer;
export function toast(message) {
    const box = $('toast');
    box.textContent = message;
    box.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => box.classList.remove('show'), 4000);
}

export function dialog(label, ...content) {
    const node = el('dialog', { class: 'dialog', 'aria-label': label });
    const close = el('button', { type: 'button', class: 'close', 'aria-label': 'إغلاق', onclick: () => node.close() }, icon('x'));
    node.append(close, ...content.filter(Boolean));
    node.addEventListener('click', (event) => { if (event.target === node) node.close(); });
    node.addEventListener('close', () => node.remove());
    document.body.append(node);
    node.showModal();
    return node;
}

export function confirmAction(message, label) {
    return new Promise((resolve) => {
        let answer = false;
        const yes = el('button', { type: 'button', class: 'btn danger' }, label);
        const no = el('button', { type: 'button', class: 'btn' }, 'تراجع');
        const node = dialog('تأكيد', el('div', { class: 'body' }, el('p', {}, message), el('div', { class: 'row-actions' }, yes, no)));
        yes.addEventListener('click', () => { answer = true; node.close(); });
        no.addEventListener('click', () => node.close());
        node.addEventListener('close', () => resolve(answer));
    });
}

export async function copy(text, input) {
    try {
        await navigator.clipboard.writeText(text);
        toast('تم النسخ');
    } catch {
        input?.select();
        toast('حدّد النص وانسخه يدوياً');
    }
}

// التخزين على الجهاز قد يكون محظوراً (التصفح الخاص)
export const store = {
    get(key, fallback) {
        try {
            return JSON.parse(localStorage.getItem(key)) ?? fallback;
        } catch {
            return fallback;
        }
    },
    set(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
            return true;
        } catch {
            return false;
        }
    },
};

export function fillSelect(select, entries, selected) {
    select.replaceChildren(...entries.map(([value, label]) => el('option', { value }, label)));
    if (selected !== undefined && entries.some(([value]) => String(value) === String(selected))) select.value = selected;
}

/** يربط قائمتي الدولة والمدينة */
export function countryCity(countrySelect, citySelect, saved, onChange) {
    const current = () => COUNTRIES.find((c) => c.code === countrySelect.value);
    const cities = (selected) => fillSelect(citySelect, current().cities.map((c) => [c.name, c.name]), selected);
    fillSelect(countrySelect, COUNTRIES.map((c) => [c.code, c.name]), saved?.country || 'SA');
    cities(saved?.city);
    countrySelect.addEventListener('change', () => { cities(); onChange?.(); });
    citySelect.addEventListener('change', () => onChange?.());
    return {
        country: current,
        city: () => current().cities.find((c) => c.name === citySelect.value),
        set(country, city) {
            countrySelect.value = country;
            cities(city);
        },
    };
}

export function position() {
    return new Promise((resolve, reject) => {
        if (!navigator.geolocation) return reject(new Error('متصفحك لا يدعم تحديد الموقع. اختر المدينة.'));
        navigator.geolocation.getCurrentPosition(
            ({ coords }) => resolve({ lat: coords.latitude, lng: coords.longitude }),
            (error) => reject(new Error(error.code === 1 ? 'لم تسمح بالوصول للموقع. اختر المدينة بدلاً منه.' : 'تعذر تحديد موقعك. اختر المدينة.')),
            { timeout: 12000, maximumAge: 300000 }
        );
    });
}

/** أقرب مدينة معروفة لإحداثيات (ضمن 120 كم تقريباً) */
export function nearestCity({ lat, lng }) {
    let best = null;
    for (const country of COUNTRIES) {
        for (const city of country.cities) {
            const distance = Math.hypot(city.lat - lat, (city.lng - lng) * Math.cos((lat * Math.PI) / 180)) * 111;
            if (distance < 120 && (!best || distance < best.distance)) best = { country: country.code, city: city.name, distance };
        }
    }
    return best;
}

const numbers = new Intl.NumberFormat('ar-u-nu-latn', { maximumFractionDigits: 1 });

export function statusText(item) {
    if (item.kind === 'request') return 'طلب';
    return item.kind === 'road' ? 'يحتاج فزعة' : 'مجاناً';
}

export const kindBadge = (kind) => el('span', { class: `badge ${kind}` }, KINDS[kind]);

export function distanceText(item) {
    if (item.distance === undefined) return '';
    // إعلان حُدد بمركز المدينة: المسافة غير دقيقة فلا نعرضها
    if (!item.precise) return 'داخل المدينة';
    return item.distance < 1 ? 'أقل من 1 كم' : `${numbers.format(item.distance)} كم`;
}

export const emergencyText = (code) => `للحوادث والخطر اتصل بالطوارئ: ${EMERGENCY[code] || '112'}`;

export const mapsLink = ({ lat, lng }) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

/** دقائق مضت بصيغة مختصرة */
export function since(time) {
    const minutes = Math.max(0, Math.round((Date.now() - time) / 60000));
    if (minutes < 1) return 'الآن';
    return minutes < 60 ? `قبل ${minutes} د` : `قبل ${Math.floor(minutes / 60)} س`;
}

const CATEGORY_ICONS = { home: 'kitchen', other: 'box' };
const PROBLEM_ICONS = { fuel: 'fuel', tire: 'tire', battery: 'battery', stuck: 'stuck', breakdown: 'car', other: 'alert' };

/** أيقونة تدل على التصنيف أو نوع العطل */
export const itemIcon = (kind, category) => icon(kind === 'road' ? PROBLEM_ICONS[category] || 'alert' : CATEGORY_ICONS[category] || category);

/** صيغة العدد العربية: إعلان واحد، إعلانان، 3 إعلانات، 11 إعلاناً */
export function countText(n, [one, two, few, many]) {
    if (n === 1) return `${one} واحد`;
    if (n === 2) return two;
    const last = n % 100;
    return `${n} ${last >= 3 && last <= 10 ? few : last >= 11 ? many : one}`;
}

export const placeText = (item) => [item.area, item.city].filter(Boolean).join('، ');

export const myPosts = {
    all: () => store.get('fazaa:mine', []),
    add(entry) {
        return store.set('fazaa:mine', [entry, ...this.all().filter((p) => p.id !== entry.id)].slice(0, 100));
    },
    remove(id) {
        store.set('fazaa:mine', this.all().filter((p) => p.id !== id));
    },
};
