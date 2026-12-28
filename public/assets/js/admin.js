// الإشراف على البلاغات (يتطلب ADMIN_TOKEN). لا نحفظ الرمز على الجهاز.
import { $, api, el, toast, confirmAction, t } from './ui.js';
import './tips.js';

const form = $('login');
const list = $('list');
let headers = {};

async function load() {
    const { items } = await api('/admin/reports', { headers });
    list.replaceChildren(...(items.length ? items.map(row) : [el('p', { class: 'muted' }, t('لا توجد بلاغات.'))]));
}

function action(label, style, path, method, question) {
    const button = el('button', { type: 'button', class: `btn small ${style}` }, t(label));
    button.addEventListener('click', async () => {
        if (question && !(await confirmAction(t(question), t(label)))) return;
        try {
            await api(path, { method, headers });
            await load();
        } catch (error) {
            toast(error.message);
        }
    });
    return button;
}

function row(item) {
    return el('article', { class: 'panel' },
        el('h2', {}, item.title),
        el('p', {}, item.description),
        el('p', { class: 'muted small' }, [item.contact_name, `+${item.phone}`, item.city].filter(Boolean).join(' · ')),
        el('p', { class: 'small' }, `${t('البلاغات {n}', { n: item.reports })}${item.hidden ? ` ${t('(مخفي)')}` : ''}: ${item.reasons || ''}`),
        el('div', { class: 'row-actions' },
            action('حذف', 'danger', `/admin/posts/${item.id}`, 'DELETE', 'تحذف الإعلان نهائياً؟'),
            action('إبقاء الإعلان', '', `/admin/posts/${item.id}/restore`, 'POST'),
            action('حظر الرقم', 'danger', `/admin/posts/${item.id}/block`, 'POST', 'تحظر هذا الرقم وتحذف كل إعلاناته؟')));
}

async function loadFeedback() {
    const { items } = await api('/admin/feedback', { headers });
    const names = { idea: 'اقتراح', problem: 'مشكلة', thanks: 'شكر' };
    $('feedback-section').hidden = false;
    $('feedback-list').replaceChildren(...(items.length ? items.map((item) => {
        const remove = el('button', { type: 'button', class: 'btn small danger' }, t('حذف'));
        remove.addEventListener('click', async () => {
            if (!(await confirmAction(t('تحذف الرسالة؟'), t('حذف')))) return;
            try {
                await api(`/admin/feedback/${item.id}`, { method: 'DELETE', headers });
                await loadFeedback();
            } catch (error) {
                toast(error.message);
            }
        });
        return el('article', { class: 'panel' },
            el('p', { class: 'small' }, el('strong', {}, t(names[item.kind])), ` · ${new Date(item.createdAt).toLocaleString()}${item.sent ? ` · ${t('أُرسلت للبريد')}` : ''}`),
            el('p', { dir: 'auto', class: 'description' }, item.message),
            el('p', { class: 'muted small', dir: 'auto' }, [item.name, item.reply].filter(Boolean).join(' · ')),
            remove);
    }) : [el('p', { class: 'muted' }, t('لا توجد رسائل.'))]));
}

form.addEventListener('submit', async (event) => {
    event.preventDefault();
    headers = { Authorization: `Bearer ${form.elements.token.value}` };
    try {
        await load();
        await loadFeedback();
        form.hidden = true;
        $('telegram').hidden = false;
    } catch (error) {
        toast(error.message);
    }
});

$('telegram').addEventListener('click', async () => {
    try {
        const { bot } = await api('/admin/telegram', { method: 'POST', headers });
        toast(t('تم ربط البوت @{bot}', { bot }));
    } catch (error) {
        toast(error.message);
    }
});
