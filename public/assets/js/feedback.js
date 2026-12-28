// «اقتراحات وتحسينات»: زر في التذييل يفتح نموذجاً. عنوان البريد لا يصل للمتصفح.
import { api, el, icon, dialog, t } from './ui.js';

const KINDS = [['idea', 'bulb', 'اقتراح'], ['problem', 'alert', 'مشكلة'], ['thanks', 'heart', 'شكر']];
const MAX = 1500;

export function openFeedback() {
    const kinds = el('div', { class: 'choices three', role: 'radiogroup', 'aria-label': t('نوع الرسالة') },
        ...KINDS.map(([value, symbol, label], index) => el('label', { class: 'choice' }, el('input', { type: 'radio', name: 'kind', value, checked: index === 0 }), icon(symbol), el('span', {}, t(label)))));
    const message = el('textarea', { name: 'message', rows: 4, maxlength: MAX, required: true, dir: 'auto', placeholder: t('وش نقدر نحسّن في فزعة؟') });
    const counter = el('span', { class: 'muted small counter', dir: 'ltr' }, `0 / ${MAX}`);
    message.addEventListener('input', () => { counter.textContent = `${message.value.length} / ${MAX}`; });
    const name = el('input', { name: 'name', maxlength: 40, autocomplete: 'nickname' });
    const reply = el('input', { name: 'reply', maxlength: 80, autocomplete: 'email', dir: 'auto' });
    const trap = el('input', { name: 'website', class: 'trap', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' });
    const error = el('p', { class: 'error', role: 'alert', hidden: true });
    const submit = el('button', { type: 'submit', class: 'btn primary block' }, icon('send'), t('إرسال'));
    const field = (label, control, optional) => el('label', {}, el('span', {}, t(label), ' ', optional ? el('span', { class: 'muted small' }, t('(اختياري)')) : null), control);
    const form = el('form', { class: 'form feedback', novalidate: true },
        error, kinds, field('رسالتك', message), counter,
        field('اسمك', name, true), field('للرد عليك: بريد أو جوال', reply, true), trap, submit);
    const head = el('div', { class: 'brand-head' },
        el('span', { class: 'brand-tile' }, icon('pin')),
        el('div', {}, el('h2', {}, t('اقتراحات وتحسينات')), el('p', { class: 'muted small' }, t('رأيك يطوّر فزعة. تصل رسالتك لفريق المنصة مباشرة.'))));
    const body = el('div', { class: 'body' }, head, form);
    const box = dialog(t('اقتراحات وتحسينات'), body);

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const fail = (text) => { error.textContent = text; error.hidden = false; error.scrollIntoView({ block: 'nearest' }); };
        if (message.value.trim().length < 10) { message.focus(); return fail(t('اكتب رسالتك (10 أحرف على الأقل).')); }
        error.hidden = true;
        submit.disabled = true;
        try {
            await api('/feedback', { method: 'POST', body: { kind: form.elements.kind.value, message: message.value, name: name.value, reply: reply.value, website: trap.value } });
            body.replaceChildren(el('div', { class: 'thanks', role: 'status' },
                el('span', { class: 'brand-tile big' }, icon('check')),
                el('h2', {}, t('وصلتنا رسالتك، شكراً لك')),
                el('p', { class: 'muted' }, t('«الناس للناس»، ورأيك جزء من فزعة.')),
                el('button', { type: 'button', class: 'btn primary block', onclick: () => box.close() }, t('تم'))));
        } catch (failure) {
            fail(failure.message);
            submit.disabled = false;
        }
    });
}

document.querySelector('.foot-links')?.append(el('button', { type: 'button', class: 'link', id: 'feedback', onclick: openFeedback }, t('اقتراحات وتحسينات')));
