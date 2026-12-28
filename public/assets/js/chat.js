// طلبات التواصل (لصاحب الإعلان) والمحادثة المشفرة (للطرفين). الرقم والموقع لا يظهران إلا بزر المشاركة.
import { $, api, el, icon, toast, dialog, copy, store, position, mapsLink, confirmAction, myPosts, myAsks, titleText, since, t, isEnglish } from './ui.js';
import './tips.js';
import { fitToKeyboard } from './viewport.js';
import { compressImage } from './compress.js';
import { alertButtons, pushHeader, refreshPush } from './push.js';
import { createKeys, saveKeys, loadKeys, sharedKey, seal, unseal, safetyCode } from './crypto.js';

const root = $('chat');
let timer;
let release = () => {}; // يوقف متابعة الكيبورد عند مغادرة المحادثة
let generation = 0;

const clock = new Intl.DateTimeFormat(isEnglish ? 'en' : 'ar-u-nu-latn', { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat(isEnglish ? 'en-GB' : 'ar-u-nu-latn-ca-gregory', { day: 'numeric', month: 'long' });
const dayLabel = (time) => (new Date(time).toDateString() === new Date().toDateString() ? t('اليوم') : day.format(time));
const hasLink = (text) => /(https?:\/\/|www\.|\b(t|wa)\.me\b|\b[a-z0-9-]{2,}\.(com|net|org|info|io|me|co|xyz|link|shop|site|online|top|ly|app)\b)/i.test(text);

function note(text, action) {
    return el('div', { class: 'empty' }, el('p', {}, t(text)), action);
}

const home = () => el('a', { class: 'btn primary', href: '/' }, t('العودة للرئيسية'));
const avatar = (name) => el('span', { class: 'avatar', 'aria-hidden': 'true' }, [...(name || '?').trim()][0] || '?');

const about = (peer) => [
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
        const busy = data.items.some((i) => i.status === 'accepted');
        list.replaceChildren(...(data.items.length ? data.items.map((item) => row(item, busy)) : [note('لم يصلك طلب بعد. ستظهر الطلبات هنا.')]));
    }

    function row(item, busy) {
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
            ? [el('a', { class: 'btn primary small', href: `#r=${item.id}&post=${postId}` }, icon('chat'), t('فتح المحادثة')), act('declined', 'إلغاء القبول', '', 'إلغاء قبول هذا الشخص؟ تتوقف المحادثة معه.')]
            : [act('accepted', busy ? 'استبدال به' : 'قبول', 'primary', busy ? 'سيُلغى قبول الشخص الحالي ويحل هذا مكانه.' : ''), item.status === 'pending' ? act('declined', 'رفض', '') : null];
        return el('article', { class: `panel request ${item.status}` },
            el('div', { class: 'who' }, avatar(item.name), el('div', {},
                el('strong', { dir: 'auto' }, item.name),
                el('span', { class: 'muted small' }, [about(item), since(item.createdAt)].filter(Boolean).join(' · ')))),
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
const PHOTO = /^data:image\/(webp|jpeg);base64,[A-Za-z0-9+/]+=*$/;
const PHOTO_BYTES = 90 * 1024;

/** صورة مستلمة: مموهة حتى يختار المستلم عرضها */
function photo(source, mine) {
    const image = el('img', { src: source, alt: t('صورة') });
    const button = el('button', { type: 'button', class: mine ? 'photo' : 'photo hidden-photo' }, image,
        mine ? null : el('span', { class: 'photo-cover' }, t('اضغط لعرض الصورة')));
    button.addEventListener('click', () => {
        if (button.classList.contains('hidden-photo')) {
            button.classList.remove('hidden-photo');
            button.querySelector('.photo-cover').remove();
            return;
        }
        const close = el('button', { type: 'button', class: 'btn block' }, t('إغلاق'));
        const box = dialog(t('صورة'), el('div', { class: 'body photo-view' }, el('img', { src: source, alt: t('صورة') }), close));
        close.addEventListener('click', () => box.close());
    });
    return button;
}

/** محتوى الرسالة بعد فك التشفير. نتحقق منه هنا لأن الخادم لا يراه */
function content(message, mine) {
    if (message?.type === 'image' && typeof message.value === 'string' && message.value.length <= 140000 && PHOTO.test(message.value)) {
        return [photo(message.value, mine)];
    }
    if (message?.type === 'location') {
        const [lat, lng] = String(message.value).split(',').map(Number);
        if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
            return [el('a', { class: 'place-card', href: mapsLink({ lat, lng }), target: '_blank', rel: 'noopener noreferrer' }, icon('pin'), el('span', {}, t('الموقع على الخريطة')))];
        }
    } else if (message?.type === 'phone' && /^\d{8,15}$/.test(String(message.value))) {
        const number = String(message.value);
        return [
            el('strong', { class: 'phone-number', dir: 'ltr' }, `+${number}`),
            el('div', { class: 'phone-actions' },
                el('a', { href: `https://wa.me/${number}`, target: '_blank', rel: 'noopener noreferrer' }, icon('chat'), t('واتساب')),
                el('a', { href: `tel:+${number}` }, icon('phone'), t('اتصال')),
                el('button', { type: 'button', onclick: () => copy(`+${number}`) }, icon('copy'), t('نسخ'))),
        ];
    } else if (message?.type === 'text' && typeof message.value === 'string') {
        // نص فقط: لا روابط قابلة للضغط
        return [el('p', { dir: 'auto' }, message.value.slice(0, 500))];
    }
    return [el('p', { class: 'muted' }, t('رسالة لا يمكن فتحها على هذا الجهاز.'))];
}

async function threadView(id, postId) {
    const ask = myAsks.all().find((a) => a.id === id);
    const post = postId && myPosts.all().find((p) => p.id === postId);
    if (!ask && !post) return root.replaceChildren(note('هذه المحادثة غير متاحة على هذا الجهاز.', home()));
    const headers = post ? { 'X-Manage-Token': post.token } : { 'X-Chat-Token': ask.token };
    if (!window.crypto?.subtle) return root.replaceChildren(note('متصفحك لا يدعم التشفير. حدّث المتصفح.', home()));

    let keys = await loadKeys(id);
    if (!keys) {
        keys = await createKeys();
        await saveKeys(id, keys);
    }
    let peerKey = '';
    let cipher = null;
    let data = null;
    let last = 0;
    let shownState = '';
    let lastDay = '';

    const who = el('div', { class: 'wa-who' });
    const back = el('a', { class: 'wa-icon back', href: post ? `#post=${postId}` : '/', 'aria-label': t('رجوع') }, icon('back'));
    const menuButton = el('button', { type: 'button', class: 'wa-icon', id: 'chat-menu', 'aria-label': t('خيارات المحادثة') }, icon('dots'));
    const messages = el('div', { class: 'wa-messages', 'aria-live': 'polite' },
        el('p', { class: 'wa-note' }, icon('lock'), t('الرسائل مشفرة طرفاً لطرف. لا يستطيع أحد غيركما قراءتها.')));
    const status = el('p', { class: 'wa-note status', hidden: true });
    const input = el('textarea', { name: 'text', rows: 1, maxlength: 500, placeholder: t('اكتب رسالة…'), 'aria-label': t('اكتب رسالة…'), dir: 'auto' });
    const sendButton = el('button', { type: 'submit', class: 'wa-send', 'aria-label': t('إرسال') }, icon('send'));
    const attach = el('button', { type: 'button', class: 'wa-icon', id: 'attach', 'aria-label': t('مشاركة'), 'aria-expanded': 'false' }, icon('plus'));
    const shareLocation = el('button', { type: 'button', id: 'share-my-location' }, el('span', { class: 'bg-location' }, icon('pin')), t('مشاركة موقعي'));
    const sharePhone = el('button', { type: 'button', id: 'share-my-phone' }, el('span', { class: 'bg-phone' }, icon('phone')), t('مشاركة رقمي'));
    const picker = el('input', { type: 'file', accept: 'image/*', id: 'photo-input', hidden: true });
    const sharePhoto = el('button', { type: 'button', id: 'share-photo' }, el('span', { class: 'bg-photo' }, icon('camera')), t('إرسال صورة'));
    const tray = el('div', { class: 'wa-tray', hidden: true }, sharePhoto, shareLocation, sharePhone, picker);
    const form = el('form', { class: 'wa-composer', hidden: true }, attach, input, sendButton);
    const jump = el('button', { type: 'button', class: 'wa-jump', hidden: true, 'aria-label': t('آخر الرسائل') }, icon('down'));
    const scroller = el('div', { class: 'wa-body' }, messages, jump);

    // هل المستخدم عند آخر الرسائل؟ عندها نبقيه هناك حتى لو تغير ارتفاع الشاشة
    let pinned = true;
    const toBottom = () => {
        messages.scrollTop = messages.scrollHeight;
        pinned = true;
        jump.hidden = true;
        jump.classList.remove('new');
    };
    messages.addEventListener('scroll', () => {
        pinned = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80;
        jump.hidden = pinned;
        if (pinned) jump.classList.remove('new');
    }, { passive: true });
    jump.addEventListener('click', toBottom);

    const showTray = (show) => {
        tray.hidden = !show;
        attach.setAttribute('aria-expanded', String(show));
        if (show) input.blur(); // يخفي الكيبورد ليظهر الشريط كاملاً
        if (pinned) toBottom();
    };

    let loading = Promise.resolve();
    // طلب واحد في المرة حتى لا تتكرر الرسائل
    const load = () => (loading = loading.catch(() => {}).then(fetchThread));

    async function send(message) {
        if (!cipher) throw new Error(t('لم يفتح الطرف الآخر المحادثة بعد. انتظر قليلاً.'));
        const sealed = await seal(cipher, message, `${id}|${data.role}`);
        await api(`/requests/${id}/messages`, { method: 'POST', body: { sealed }, headers });
        // وصلت الرسالة للخادم؛ تعثر التحديث بعدها لا يعني فشل الإرسال، والاستطلاع يعيده
        await load().catch(() => {});
    }

    async function fetchThread() {
        data = await api(`/requests/${id}?after=${last}`, { headers: { ...headers, ...(await pushHeader()) } });
        if (data.myKey !== keys.publicKey) await api(`/requests/${id}/key`, { method: 'POST', body: { key: keys.publicKey }, headers });
        if (data.peerKey && data.peerKey !== peerKey) {
            if (peerKey) messages.append(el('p', { class: 'wa-note' }, t('تغيّر مفتاح الطرف الآخر. قارنا رمز الأمان قبل مشاركة أي شيء.')));
            peerKey = data.peerKey;
            cipher = await sharedKey(keys.privateKey, peerKey);
        }
        const follow = pinned;
        let added = false;
        const place = (node) => messages.insertBefore(node, messages.querySelector('.bubble.sending'));
        for (const message of data.messages) {
            if (message.id <= last) continue;
            // رسائل وصلت قبل مفتاح الطرف الآخر تُعاد لاحقاً
            if (!cipher) break;
            const sender = message.mine ? data.role : data.role === 'owner' ? 'helper' : 'owner';
            const plain = await unseal(cipher, message.body, `${id}|${sender}`);
            const label = dayLabel(message.createdAt);
            if (label !== lastDay) {
                lastDay = label;
                place(el('p', { class: 'wa-day' }, label));
            }
            const waiting = messages.querySelector('.bubble.sending');
            const before = waiting ? waiting.previousElementSibling : messages.lastElementChild;
            const tail = before?.classList.contains(message.mine ? 'mine' : 'theirs') ? '' : ' tail';
            // وصلت رسالتي من الخادم: تحل محل النسخة المؤقتة
            if (message.mine) [...messages.querySelectorAll('.bubble.sending')].find((b) => b.payload === plain?.value)?.remove();
            place(el('div', { class: `bubble ${message.mine ? 'mine' : 'theirs'}${tail}`, 'data-id': message.id },
                ...content(plain, message.mine),
                el('span', { class: 'meta' }, clock.format(message.createdAt), message.mine ? el('span', { class: 'tick' }, icon('check')) : null)));
            last = message.id;
            added = true;
        }
        // علامتان عندما تصل الرسالة للطرف الآخر
        for (const bubble of messages.querySelectorAll('.bubble.mine[data-id]:not(.read)')) {
            if (Number(bubble.dataset.id) > data.peerRead) continue;
            bubble.classList.add('read');
            bubble.querySelector('.tick').replaceChildren(icon('checks'));
        }
        render();
        if (!added) return;
        if (follow || data.messages.at(-1).mine) toBottom();
        else jump.classList.add('new');
    }

    function render() {
        const state = `${data.role}|${data.status}|${data.peer.name}`;
        if (state === shownState) return;
        shownState = state;
        who.replaceChildren(avatar(data.peer.name), el('div', {},
            el('h1', { dir: 'auto' }, data.peer.name),
            el('p', { dir: 'auto' }, [about(data.peer), titleText(data.post)].filter(Boolean).join(' · '))));
        const accepted = data.status === 'accepted';
        form.hidden = !accepted;
        if (!accepted) showTray(false);
        status.hidden = accepted;
        status.textContent = data.status === 'pending'
            ? t(data.role === 'helper' ? 'أرسلنا طلبك. تبدأ المحادثة بعد قبوله.' : 'لم تقبل هذا الطلب بعد.')
            : t(data.role === 'helper' ? 'لم يُقبل طلبك.' : 'ألغيت قبول هذا الشخص.');
    }

    async function setStatus(value, question, label) {
        if (question && !(await confirmAction(t(question), t(label)))) return;
        try {
            await api(`/requests/${id}/status`, { method: 'POST', body: { status: value }, headers });
            await load();
        } catch (error) {
            toast(error.message);
        }
    }

    menuButton.addEventListener('click', async () => {
        if (!data) return;
        let box;
        const item = (name, label, action) => el('button', { type: 'button', class: 'menu-item', onclick: () => { box.close(); action(); } }, icon(name), t(label));
        const owner = data.role === 'owner';
        const items = [
            owner && item('user', 'اختيار شخص آخر', () => { location.hash = `post=${postId}`; }),
            owner && data.status === 'accepted' && item('x', 'إلغاء القبول', () => setStatus('declined', 'إلغاء قبول هذا الشخص؟ تتوقف المحادثة معه.', 'إلغاء القبول')),
            owner && data.status !== 'accepted' && item('check', 'قبول', () => setStatus('accepted')),
            !owner && item('x', 'سحب طلبي', async () => {
                if (!(await confirmAction(t('تسحب طلبك وتُحذف المحادثة؟'), t('سحب طلبي')))) return;
                try {
                    await api(`/requests/${id}`, { method: 'DELETE', headers });
                    myAsks.remove(id);
                    location.assign('/');
                } catch (error) {
                    toast(error.message);
                }
            }),
            peerKey && item('lock', 'رمز الأمان', async () => {
                const code = await safetyCode(keys.publicKey, peerKey);
                dialog(t('رمز الأمان'), el('div', { class: 'body' }, el('h2', {}, t('رمز الأمان')), el('p', { class: 'code', dir: 'ltr' }, code), el('p', { class: 'muted small' }, t('إن تطابق الرمز عند الطرفين فالمحادثة لم يتدخل فيها أحد. قارناه باتصال أو وجهاً لوجه.'))));
            }),
        ].filter(Boolean);
        box = dialog(t('خيارات المحادثة'), el('div', { class: 'body menu' }, el('h2', {}, data.peer.name), ...items,
            alertButtons({ telegram: owner ? `/posts/${postId}/telegram` : `/requests/${id}/telegram`, headers })));
    });

    const grow = () => {
        input.style.height = 'auto';
        input.style.height = `${Math.min(input.scrollHeight + 2, 128)}px`;
        form.classList.toggle('blank', !input.value.trim());
        if (pinned) toBottom();
    };
    const touch = window.matchMedia('(pointer: coarse)').matches;
    let outbox = Promise.resolve(); // الرسائل تُرسل بالترتيب دون انتظار المستخدم

    input.addEventListener('input', grow);
    input.addEventListener('focus', () => showTray(false));
    // على الجوال زر الإدخال سطر جديد (كالتطبيقات المعروفة)، وعلى الحاسوب إرسال
    input.addEventListener('keydown', (event) => {
        if (!touch && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            form.requestSubmit();
        }
    });
    // لمس زر الإرسال لا يغلق الكيبورد
    sendButton.addEventListener('pointerdown', (event) => event.preventDefault());
    messages.addEventListener('click', () => { if (!tray.hidden) showTray(false); });
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        if (hasLink(text)) return toast(t('لا يُسمح بالروابط داخل المحادثة.'));
        input.value = '';
        grow();
        queue({ type: 'text', value: text }, el('p', { dir: 'auto' }, text), () => {
            input.value = input.value ? `${text}\n${input.value}` : text;
            grow();
        });
    });
    // تظهر الرسالة فوراً بعلامة «قيد الإرسال»، وتُرسل بالترتيب
    function queue(message, preview, undo) {
        const draft = el('div', { class: 'bubble mine sending' }, preview, el('span', { class: 'meta' }, clock.format(Date.now()), icon('clock')));
        draft.payload = message.value;
        messages.append(draft);
        toBottom();
        outbox = outbox.then(async () => {
            try {
                await send(message);
                draft.remove();
            } catch (error) {
                draft.remove();
                undo?.();
                toast(error.message);
            }
        });
    }
    sharePhoto.addEventListener('click', () => picker.click());
    picker.addEventListener('change', async () => {
        const file = picker.files[0];
        picker.value = '';
        if (!file) return;
        showTray(false);
        let value;
        try {
            // إعادة الترميز تحذف بيانات الموقع والجهاز المخزنة داخل الصورة
            value = await compressImage(file, PHOTO_BYTES);
        } catch {
            return toast(t('تعذرت قراءة الصورة. جرّب صورة أخرى بصيغة JPG أو PNG.'));
        }
        if (!cipher) return toast(t('لم يفتح الطرف الآخر المحادثة بعد. انتظر قليلاً.'));
        queue({ type: 'image', value }, photo(value, true));
    });
    attach.addEventListener('click', () => showTray(tray.hidden));
    shareLocation.addEventListener('click', async () => {
        showTray(false);
        try {
            const point = await position();
            await send({ type: 'location', value: `${point.lat.toFixed(5)},${point.lng.toFixed(5)}` });
        } catch (error) {
            toast(error.message);
        }
    });
    sharePhone.addEventListener('click', async () => {
        showTray(false);
        if (post) {
            if (!(await confirmAction(t('سيرى الطرف الآخر رقم جوالك. تشاركه؟'), t('مشاركة رقمي')))) return;
            try {
                const { item } = await api(`/posts/${postId}`, { headers });
                await send({ type: 'phone', value: item.phone });
            } catch (error) {
                toast(error.message);
            }
            return;
        }
        const number = el('input', { type: 'tel', dir: 'ltr', inputmode: 'tel', autocomplete: 'tel', maxlength: 20, value: store.get('fazaa:me', {}).phone || '', 'aria-label': t('رقم الجوال') });
        const ok = el('button', { type: 'button', class: 'btn primary block' }, t('مشاركة رقمي'));
        const box = dialog(t('مشاركة رقمي'), el('div', { class: 'body' }, el('h2', {}, t('رقم الجوال')), el('p', { class: 'muted small' }, t('اكتبه كاملاً مع مفتاح دولتك، مثل +61…')), number, ok));
        ok.addEventListener('click', async () => {
            const digits = number.value.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[^\d+]/g, '').replace(/^(\+|00)/, '');
            if (!/^[1-9]\d{7,14}$/.test(digits)) return toast(t('اكتبه كاملاً مع مفتاح دولتك، مثل +61…'));
            ok.disabled = true;
            try {
                await send({ type: 'phone', value: digits });
                store.set('fazaa:me', { ...store.get('fazaa:me', {}), phone: number.value.trim() });
                box.close();
            } catch (error) {
                toast(error.message);
                ok.disabled = false;
            }
        });
    });

    document.body.classList.add('in-chat');
    const screen = el('div', { class: 'wa' },
        el('header', { class: 'wa-head' }, back, who, menuButton),
        scroller, status, tray, form);
    root.replaceChildren(screen);
    form.classList.add('blank');
    release = fitToKeyboard(screen, () => { if (pinned) toBottom(); });
    try {
        await load();
    } catch (error) {
        document.body.classList.remove('in-chat');
        if (error.status === 404 && ask) myAsks.remove(id);
        return root.replaceChildren(note(error.message, home()));
    }
    poll(load, 3000);
}

function route() {
    clearTimeout(timer);
    generation += 1;
    release();
    release = () => {};
    document.body.classList.remove('in-chat');
    const params = new URLSearchParams(location.hash.slice(1));
    const id = /^[0-9a-f-]{36}$/;
    if (id.test(params.get('r') || '')) threadView(params.get('r'), params.get('post'));
    else if (id.test(params.get('post') || '')) requestsView(params.get('post'));
    else root.replaceChildren(note('هذه المحادثة غير متاحة على هذا الجهاز.', home()));
}

window.addEventListener('hashchange', route);
refreshPush();
route();
