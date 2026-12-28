// إعلاناتي: الحذف والتمديد باستخدام رموز الإدارة المحفوظة على الجهاز.
import { $, api, el, toast, confirmAction, myPosts, statusText, kindBadge, placeText } from './ui.js';
import './tips.js';

const list = $('list');
const date = new Intl.DateTimeFormat('ar-u-nu-latn-ca-gregory', { dateStyle: 'medium', timeStyle: 'short' });

function importFromLink() {
    const match = location.hash.match(/^#manage=([0-9a-f-]{36})\.([0-9a-f]{64})$/);
    if (!match) return;
    // نزيل الرمز من شريط العنوان فوراً
    history.replaceState(null, '', location.pathname);
    if (!myPosts.add({ id: match[1], token: match[2] })) toast('المتصفح يمنع الحفظ. أبقِ رابط الإدارة عندك.');
}

async function row(entry) {
    const headers = { 'X-Manage-Token': entry.token };
    let item = null;
    let problem = '';
    try {
        item = (await api(`/posts/${entry.id}`, { headers })).item;
    } catch (error) {
        problem = error.status === 404 ? 'الإعلان محذوف أو انتهت مدته.' : error.message;
    }
    const road = item?.kind === 'road';
    const statusText = () => (item.hidden ? 'مخفي بسبب البلاغات' : item.expired ? 'انتهت مدته' : item.paused ? 'موقوف' : 'ظاهر للناس');
    const node = el('article', { class: 'panel' });
    const remove = el('button', { type: 'button', class: 'btn danger small' }, road ? 'وصلت الفزعة' : 'حذف');
    remove.addEventListener('click', async () => {
        if (!(await confirmAction(road ? 'توقف الطلب ويُحذف موقعك؟' : 'تحذف الإعلان نهائياً؟', road ? 'أوقف الطلب' : 'حذف'))) return;
        remove.disabled = true;
        try {
            await api(`/posts/${entry.id}`, { method: 'DELETE', headers }).catch((error) => { if (error.status !== 404) throw error; });
            myPosts.remove(entry.id);
            node.remove();
            toast('تم الحذف');
            if (!list.children.length) render();
        } catch (error) {
            toast(error.message);
            remove.disabled = false;
        }
    });
    const expires = el('p', { class: 'muted small' }, item ? `ينتهي في ${date.format(item.expiresAt)}` : '');
    const state = el('p', { class: 'small' }, item ? `${statusText()} · طُلب التواصل ${item.contacts} مرة` : '');
    const pause = el('button', { type: 'button', class: 'btn primary small' }, item?.paused ? 'شغّل الطلب' : 'أوقف الطلب');
    pause.addEventListener('click', async () => {
        pause.disabled = true;
        try {
            item.paused = (await api(`/posts/${entry.id}/pause`, { method: 'POST', body: { paused: !item.paused }, headers })).paused;
            pause.textContent = item.paused ? 'شغّل الطلب' : 'أوقف الطلب';
            state.textContent = `${statusText()} · طُلب التواصل ${item.contacts} مرة`;
            toast(item.paused ? 'توقف الطلب' : 'رجع الطلب للظهور');
        } catch (error) {
            toast(error.message);
        }
        pause.disabled = false;
    });
    const renew = el('button', { type: 'button', class: 'btn small' }, road ? 'تمديد 6 ساعات' : 'تمديد 60 يوماً');
    renew.addEventListener('click', async () => {
        renew.disabled = true;
        try {
            const { expiresAt } = await api(`/posts/${entry.id}/renew`, { method: 'POST', headers });
            expires.textContent = `ينتهي في ${date.format(expiresAt)}`;
            item.expired = false;
            state.textContent = `${statusText()} · طُلب التواصل ${item.contacts} مرة`;
            toast('تم التمديد');
        } catch (error) {
            toast(error.message);
        }
        renew.disabled = false;
    });
    node.append(...[
        item ? kindBadge(item.kind) : null,
        el('h2', {}, item ? item.title : 'إعلان غير متاح'),
        el('p', { class: 'muted' }, item ? [statusText(item), placeText(item)].filter(Boolean).join(' · ') : problem),
        item ? state : null,
        expires,
        el('div', { class: 'row-actions' }, ...[item && !road && pause, item && renew, remove].filter(Boolean)),
    ].filter(Boolean));
    return node;
}

async function render() {
    const entries = myPosts.all();
    if (!entries.length) {
        list.replaceChildren(el('div', { class: 'empty' }, el('p', {}, 'ما عندك إعلانات على هذا الجهاز.'), el('a', { class: 'btn primary', href: '/add' }, 'أضف إعلان')));
        return;
    }
    list.replaceChildren(el('p', { class: 'muted' }, 'جارٍ التحميل…'));
    list.replaceChildren(...(await Promise.all(entries.map(row))));
}

importFromLink();
render();
window.addEventListener('hashchange', () => { importFromLink(); render(); });
