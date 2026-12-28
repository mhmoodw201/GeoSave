// إعلاناتي: الحذف والتمديد باستخدام رموز الإدارة المحفوظة على الجهاز.
import { $, api, el, toast, confirmAction, myPosts, kindBadge, placeText, titleText, t, isEnglish, myAsks, icon } from './ui.js';
import './tips.js';

const list = $('list');
const date = new Intl.DateTimeFormat(isEnglish ? 'en-GB' : 'ar-u-nu-latn-ca-gregory', { dateStyle: 'medium', timeStyle: 'short' });

function importFromLink() {
    const match = location.hash.match(/^#manage=([0-9a-f-]{36})\.([0-9a-f]{64})$/);
    if (!match) return;
    // نزيل الرمز من شريط العنوان فوراً
    history.replaceState(null, '', location.pathname);
    if (!myPosts.add({ id: match[1], token: match[2] })) toast(t('المتصفح يمنع الحفظ. أبقِ رابط الإدارة عندك.'));
}

async function row(entry) {
    const headers = { 'X-Manage-Token': entry.token };
    let item = null;
    let problem = '';
    try {
        item = (await api(`/posts/${entry.id}`, { headers })).item;
    } catch (error) {
        problem = error.status === 404 ? t('الإعلان محذوف أو انتهت مدته.') : error.message;
    }
    const road = item?.kind === 'road';
    const statusText = () => t(item.hidden ? 'مخفي بسبب البلاغات' : item.expired ? 'انتهت مدته' : item.paused ? 'موقوف' : 'ظاهر للناس');
    const stateText = () => t('{state} · طلبات التواصل: {n}', { state: statusText(), n: item.contacts });
    const expiresText = (at) => t('ينتهي في {date}', { date: date.format(at) });
    const node = el('article', { class: 'panel' });
    const remove = el('button', { type: 'button', class: 'btn danger small' }, t(road ? 'وصلت الفزعة' : 'حذف'));
    remove.addEventListener('click', async () => {
        if (!(await confirmAction(t(road ? 'توقف الطلب ويُحذف موقعك؟' : 'تحذف الإعلان نهائياً؟'), t(road ? 'أوقف الطلب' : 'حذف')))) return;
        remove.disabled = true;
        try {
            await api(`/posts/${entry.id}`, { method: 'DELETE', headers }).catch((error) => { if (error.status !== 404) throw error; });
            myPosts.remove(entry.id);
            node.remove();
            toast(t('تم الحذف'));
            if (!list.children.length) render();
        } catch (error) {
            toast(error.message);
            remove.disabled = false;
        }
    });
    const expires = el('p', { class: 'muted small' }, item ? expiresText(item.expiresAt) : '');
    const state = el('p', { class: 'small' }, item ? stateText() : '');
    const pause = el('button', { type: 'button', class: 'btn small' }, t(item?.paused ? 'شغّل الطلب' : 'أوقف الطلب'));
    pause.addEventListener('click', async () => {
        pause.disabled = true;
        try {
            item.paused = (await api(`/posts/${entry.id}/pause`, { method: 'POST', body: { paused: !item.paused }, headers })).paused;
            pause.textContent = t(item.paused ? 'شغّل الطلب' : 'أوقف الطلب');
            state.textContent = stateText();
            toast(t(item.paused ? 'توقف الطلب' : 'رجع الطلب للظهور'));
        } catch (error) {
            toast(error.message);
        }
        pause.disabled = false;
    });
    const renew = el('button', { type: 'button', class: 'btn small' }, t(road ? 'تمديد 6 ساعات' : 'تمديد 3 أيام'));
    renew.addEventListener('click', async () => {
        renew.disabled = true;
        try {
            const { expiresAt } = await api(`/posts/${entry.id}/renew`, { method: 'POST', headers });
            expires.textContent = expiresText(expiresAt);
            item.expired = false;
            state.textContent = stateText();
            toast(t('تم التمديد'));
        } catch (error) {
            toast(error.message);
        }
        renew.disabled = false;
    });
    node.append(...[
        item ? kindBadge(item.kind) : null,
        el('h2', { dir: 'auto' }, item ? titleText(item) : t('إعلان غير متاح')),
        el('p', { class: 'muted small' }, item ? placeText(item) : problem),
        item ? state : null,
        expires,
        item && !item.open ? el('a', { class: 'btn primary block', href: `/chat#post=${entry.id}` }, icon('chat'), item.pending ? t('طلبات التواصل ({n})', { n: item.pending }) : t('طلبات التواصل')) : null,
        el('div', { class: 'row-actions compact' }, ...[item && !road && pause, item && renew, remove].filter(Boolean)),
    ].filter(Boolean));
    return node;
}

async function render() {
    const entries = myPosts.all();
    if (!entries.length) {
        list.replaceChildren(el('div', { class: 'empty' }, el('p', {}, t('ما عندك إعلانات على هذا الجهاز.')), el('a', { class: 'btn primary', href: '/add' }, t('أضف إعلان'))));
        return;
    }
    list.replaceChildren(el('p', { class: 'muted' }, t('جارٍ التحميل…')));
    list.replaceChildren(...(await Promise.all(entries.map(row))));
}

/** الطلبات التي أرسلتها لإعلانات الآخرين */
function asks() {
    const sent = myAsks.all();
    $('asks').hidden = !sent.length;
    $('asks-list').replaceChildren(...sent.map((ask) => el('a', { class: 'btn block', href: `/chat#r=${ask.id}`, dir: 'auto' }, icon('chat'), ask.title)));
}

importFromLink();
render();
asks();
window.addEventListener('hashchange', () => { importFromLink(); render(); });
