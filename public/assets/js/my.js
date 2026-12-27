// إعلاناتي: الحذف والتمديد باستخدام رموز الإدارة المحفوظة على الجهاز.
import { $, api, el, toast, confirmAction, myPosts, priceText, kindBadge, placeText } from './ui.js';

const list = $('list');
const date = new Intl.DateTimeFormat('ar-u-nu-latn-ca-gregory', { dateStyle: 'medium' });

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
        item = (await api(`/posts/${entry.id}`)).item;
    } catch (error) {
        problem = error.status === 404 ? 'الإعلان محذوف أو منتهٍ أو مخفي بسبب البلاغات.' : error.message;
    }
    const node = el('article', { class: 'panel' });
    const remove = el('button', { type: 'button', class: 'btn danger small' }, 'حذف');
    remove.addEventListener('click', async () => {
        if (!(await confirmAction('تحذف الإعلان نهائياً؟', 'حذف'))) return;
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
    const renew = el('button', { type: 'button', class: 'btn small' }, 'تمديد 60 يوماً');
    renew.addEventListener('click', async () => {
        renew.disabled = true;
        try {
            const { expiresAt } = await api(`/posts/${entry.id}/renew`, { method: 'POST', headers });
            expires.textContent = `ينتهي في ${date.format(expiresAt)}`;
            toast('تم التمديد');
        } catch (error) {
            toast(error.message);
        }
        renew.disabled = false;
    });
    node.append(...[
        item ? kindBadge(item.kind) : null,
        el('h2', {}, item ? item.title : 'إعلان غير متاح'),
        el('p', { class: 'muted' }, item ? `${priceText(item)} · ${placeText(item)}` : problem),
        expires,
        el('div', { class: 'row-actions' }, item && el('a', { class: 'btn small', href: `/#p=${entry.id}` }, 'عرض'), item && renew, remove),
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
