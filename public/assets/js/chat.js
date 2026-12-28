// طلبات التواصل (لصاحب الإعلان) والمحادثة (للطرفين). الرقم والموقع لا يظهران إلا بزر المشاركة.
import { $, api, el, icon, toast, dialog, copy, store, position, mapsLink, confirmAction, myPosts, myAsks, genderText, titleText, since, t } from './ui.js';
import './tips.js';
import { alertButtons, pushHeader, refreshPush } from './push.js';

const root = $('chat');
let timer;
let generation = 0;

function note(text, action) {
    return el('div', { class: 'empty' }, el('p', {}, t(text)), action);
}

const home = () => el('a', { class: 'btn primary', href: '/' }, t('العودة للرئيسية'));

const about = (peer) => [
    peer.gender && genderText(peer.gender),
    peer.distance !== null && peer.distance !== undefined && t('يبعد {n} كم', { n: peer.distance }),
].filter(Boolean).join(' · ');

/** يكرر الدالة ما دامت هذه الشاشة هي المعروضة */
function poll(run, every) {
    const mine = generation;
    const tick = async () => {
        if (mine !== generation) return;
        if (!document.hidden) await run().catch(() => {});
        if (mine === generation) timer = setTimeout(tick, every);
    };
    timer = setTimeout(tick, every);
}

// ---- صاحب الإعلان: قائمة الطلبات ----
async function requestsView(postId) {
    const entry = myPosts.all().find((p) => p.id === postId);
    if (!entry) return root.replaceChildren(note('هذه المحادثة غير متاحة على هذا الجهاز.', home()));
    const headers = { 'X-Manage-Token': entry.token };
    const title = el('h1', { dir: 'auto' }, t('طلبات التواصل'));
    const list = el('div', { class: 'list' });
    const alerts = alertButtons({ telegram: `/posts/${postId}/telegram`, headers });
    let shown = '';

    async function load() {
        const data = await api(`/posts/${postId}/requests`, { headers: { ...headers, ...(await pushHeader()) } });
        const state = JSON.stringify(data);
        if (state === shown) return;
        shown = state;
        title.textContent = titleText(data.post);
        list.replaceChildren(...(data.items.length ? data.items.map(row) : [note('لم يصلك طلب بعد. ستظهر الطلبات هنا.')]));
    }

    function row(item) {
        const act = (status, label, style, question) => {
            const button = el('button', { type: 'button', class: `btn small ${style}` }, t(label));
            button.addEventListener('click', async () => {
                if (question && !(await confirmAction(t(question), t(label)))) return;
                button.disabled = true;
                try {
                    await api(`/requests/${item.id}/status`, { method: 'POST', body: { status }, headers });
                    if (status === 'accepted') location.hash = `r=${item.id}&post=${postId}`;
                    else await load();
                } catch (error) {
                    toast(error.message);
                    button.disabled = false;
                }
            });
            return button;
        };
        const actions = item.status === 'accepted'
            ? [el('a', { class: 'btn primary small', href: `#r=${item.id}&post=${postId}` }, icon('chat'), t('فتح المحادثة')), act('declined', 'إنهاء', '', 'إنهاء المحادثة مع هذا الشخص؟')]
            : [act('accepted', 'قبول', 'primary'), item.status === 'pending' ? act('declined', 'رفض', '') : null];
        return el('article', { class: `panel request ${item.status}` },
            el('div', { class: 'who' },
                el('strong', { dir: 'auto' }, item.name),
                el('span', { class: 'muted small' }, [about(item), since(item.createdAt)].filter(Boolean).join(' · '))),
            item.note && el('p', { dir: 'auto' }, item.note),
            item.status === 'declined' ? el('p', { class: 'muted small' }, t('مرفوض')) : null,
            el('div', { class: 'row-actions' }, ...actions.filter(Boolean)));
    }

    root.replaceChildren(title,
        el('p', { class: 'muted small' }, t('رقمك وموقعك لا يظهران لأحد. اقبل شخصاً واحداً لتبدأ المحادثة.')),
        alerts, list);
    alerts.addEventListener('subscribed', () => { shown = ''; load().catch(() => {}); });
    await load().catch((error) => list.replaceChildren(note(error.status === 404 ? 'الإعلان محذوف أو انتهت مدته.' : error.message, home())));
    poll(load, 5000);
}

// ---- المحادثة ----
function bubble(message) {
    let content;
    if (message.type === 'location') {
        const [lat, lng] = message.body.split(',').map(Number);
        content = [el('a', { class: 'btn small', href: mapsLink({ lat, lng }), target: '_blank', rel: 'noopener noreferrer' }, icon('pin'), t('الموقع على الخريطة'))];
    } else if (message.type === 'phone') {
        content = [
            el('strong', { dir: 'ltr' }, `+${message.body}`),
            el('div', { class: 'row-actions' },
                el('a', { class: 'btn whatsapp small', href: `https://wa.me/${message.body}`, target: '_blank', rel: 'noopener noreferrer' }, icon('chat'), t('واتساب')),
                el('a', { class: 'btn primary small', href: `tel:+${message.body}` }, icon('phone'), t('اتصال')),
                el('button', { type: 'button', class: 'btn small', onclick: () => copy(`+${message.body}`) }, t('نسخ'))),
        ];
    } else {
        content = [el('p', { dir: 'auto' }, message.body)];
    }
    return el('div', { class: `bubble ${message.mine ? 'mine' : ''}` }, ...content);
}

async function threadView(id, postId) {
    const ask = myAsks.all().find((a) => a.id === id);
    const post = postId && myPosts.all().find((p) => p.id === postId);
    if (!ask && !post) return root.replaceChildren(note('هذه المحادثة غير متاحة على هذا الجهاز.', home()));
    const headers = post ? { 'X-Manage-Token': post.token } : { 'X-Chat-Token': ask.token };
    let last = 0;
    let state = '';
    let country = 'SA';

    const head = el('div', { class: 'thread-head' });
    const status = el('p', { class: 'muted' });
    const messages = el('div', { class: 'messages', 'aria-live': 'polite' });
    const input = el('input', { name: 'text', maxlength: 500, autocomplete: 'off', placeholder: t('اكتب رسالة…'), 'aria-label': t('اكتب رسالة…') });
    const form = el('form', { class: 'send' }, input, el('button', { type: 'submit', class: 'btn primary', 'aria-label': t('إرسال') }, icon('send')));
    const shareLocation = el('button', { type: 'button', class: 'btn small', id: 'share-my-location' }, icon('pin'), t('مشاركة موقعي'));
    const sharePhone = el('button', { type: 'button', class: 'btn small', id: 'share-my-phone' }, icon('phone'), t('مشاركة رقمي'));
    const composer = el('div', { class: 'composer', hidden: true }, el('div', { class: 'row-actions' }, shareLocation, sharePhone), form);
    const extra = el('div', { class: 'thread-extra' });

    async function send(body) {
        await api(`/requests/${id}/messages`, { method: 'POST', body, headers });
        await load();
    }
    let loading = Promise.resolve();
    // طلب واحد في المرة حتى لا تتكرر الرسائل
    const load = () => (loading = loading.catch(() => {}).then(fetchThread));

    async function fetchThread() {
        const data = await api(`/requests/${id}?after=${last}`, { headers: { ...headers, ...(await pushHeader()) } });
        country = data.post.country;
        const fresh = data.messages.filter((m) => m.id > last);
        if (fresh.length) {
            last = fresh.at(-1).id;
            messages.append(...fresh.map(bubble));
            messages.lastElementChild.scrollIntoView({ block: 'nearest' });
        }
        const next = `${data.role}|${data.status}|${data.peer.name}`;
        if (next === state) return;
        state = next;
        head.replaceChildren(
            el('a', { class: 'muted small', href: data.role === 'owner' ? `#post=${data.post.id}` : '/' }, t(data.role === 'owner' ? 'كل الطلبات' : 'العودة للرئيسية')),
            el('h1', { dir: 'auto' }, data.peer.name),
            el('p', { class: 'muted small', dir: 'auto' }, [titleText(data.post), about(data.peer)].filter(Boolean).join(' · ')));
        const accepted = data.status === 'accepted';
        composer.hidden = !accepted;
        status.hidden = accepted;
        status.textContent = data.status === 'pending'
            ? t(data.role === 'helper' ? 'أرسلنا طلبك. تبدأ المحادثة بعد قبوله.' : 'لم تقبل هذا الطلب بعد.')
            : t(data.role === 'helper' ? 'لم يُقبل طلبك.' : 'أنهيت هذه المحادثة.');
        if (data.role === 'helper') {
            const cancel = el('button', { type: 'button', class: 'btn ghost small' }, t('سحب طلبي'));
            cancel.addEventListener('click', async () => {
                if (!(await confirmAction(t('تسحب طلبك وتُحذف المحادثة؟'), t('سحب طلبي')))) return;
                try {
                    await api(`/requests/${id}`, { method: 'DELETE', headers });
                    myAsks.remove(id);
                    location.assign('/');
                } catch (error) {
                    toast(error.message);
                }
            });
            extra.replaceChildren(alertButtons({ telegram: `/requests/${id}/telegram`, headers }), cancel);
        } else {
            extra.replaceChildren(alertButtons({ telegram: `/posts/${postId}/telegram`, headers }));
        }
    }

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        input.value = '';
        try {
            await send({ type: 'text', text });
        } catch (error) {
            input.value = text;
            toast(error.message);
        }
    });
    shareLocation.addEventListener('click', async () => {
        shareLocation.disabled = true;
        try {
            const point = await position();
            await send({ type: 'location', lat: point.lat, lng: point.lng });
        } catch (error) {
            toast(error.message);
        }
        shareLocation.disabled = false;
    });
    sharePhone.addEventListener('click', async () => {
        if (post) {
            if (!(await confirmAction(t('سيرى الطرف الآخر رقم جوالك. تشاركه؟'), t('مشاركة رقمي')))) return;
            return send({ type: 'phone' }).catch((error) => toast(error.message));
        }
        const number = el('input', { type: 'tel', dir: 'ltr', inputmode: 'tel', autocomplete: 'tel', maxlength: 20, value: store.get('fazaa:me', {}).phone || '', 'aria-label': t('رقم الجوال') });
        const ok = el('button', { type: 'button', class: 'btn primary block' }, t('مشاركة رقمي'));
        const box = dialog(t('مشاركة رقمي'), el('div', { class: 'body' }, el('h2', {}, t('رقم الجوال')), number, ok));
        ok.addEventListener('click', async () => {
            ok.disabled = true;
            try {
                await send({ type: 'phone', phone: number.value });
                store.set('fazaa:me', { ...store.get('fazaa:me', {}), phone: number.value.trim() });
                box.close();
            } catch (error) {
                toast(error.message);
                ok.disabled = false;
            }
        });
    });

    root.replaceChildren(head, status, messages, composer, extra);
    try {
        await load();
    } catch (error) {
        if (error.status === 404 && ask) myAsks.remove(id);
        return root.replaceChildren(note(error.message, home()));
    }
    poll(load, 4000);
}

function route() {
    clearTimeout(timer);
    generation += 1;
    const params = new URLSearchParams(location.hash.slice(1));
    const id = /^[0-9a-f-]{36}$/;
    if (id.test(params.get('r') || '')) threadView(params.get('r'), params.get('post'));
    else if (id.test(params.get('post') || '')) requestsView(params.get('post'));
    else root.replaceChildren(note('هذه المحادثة غير متاحة على هذا الجهاز.', home()));
}

window.addEventListener('hashchange', route);
refreshPush();
route();
