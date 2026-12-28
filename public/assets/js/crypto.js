// تشفير المحادثة طرفاً لطرف: ECDH (P-256) ثم HKDF ثم AES-GCM. المفتاح الخاص لا يغادر الجهاز ولا يمكن تصديره.
const encoder = new TextEncoder();
// على دفعات: الصور أكبر من أن تُمرر كلها وسيطاتٍ لدالة واحدة
const binary = (data) => {
    let out = '';
    for (let i = 0; i < data.length; i += 8192) out += String.fromCharCode(...data.subarray(i, i + 8192));
    return out;
};
const b64 = (bytes) => btoa(binary(new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const bytes = (value) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

const memory = new Map(); // بديل إن منع المتصفح التخزين (التصفح الخاص): تبقى حتى إغلاق الصفحة
let database;

function open() {
    database ||= new Promise((resolve, reject) => {
        const request = indexedDB.open('fazaa', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('keys');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    return database;
}

function run(mode, action) {
    return open().then((db) => new Promise((resolve, reject) => {
        const request = action(db.transaction('keys', mode).objectStore('keys'));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    }));
}

export async function createKeys() {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    return { privateKey: pair.privateKey, publicKey: b64(await crypto.subtle.exportKey('raw', pair.publicKey)) };
}

export async function saveKeys(id, keys) {
    memory.set(id, keys);
    await run('readwrite', (store) => store.put(keys, id)).catch(() => {});
}

export async function loadKeys(id) {
    return memory.get(id) || (await run('readonly', (store) => store.get(id)).catch(() => undefined)) || null;
}

export async function sharedKey(privateKey, peerKey) {
    const peer = await crypto.subtle.importKey('raw', bytes(peerKey), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, privateKey, 256);
    const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: encoder.encode('fazaa-chat-v1') },
        material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// context = رقم المحادثة ودور المرسل، حتى لا يمكن نقل رسالة لمحادثة أخرى أو عكسها على مرسلها
export async function seal(key, message, context) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(context) }, key, encoder.encode(JSON.stringify(message))));
    const out = new Uint8Array(iv.length + cipher.length);
    out.set(iv);
    out.set(cipher, iv.length);
    return b64(out);
}

export async function unseal(key, sealed, context) {
    try {
        const data = bytes(sealed);
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12), additionalData: encoder.encode(context) }, key, data.slice(12));
        return JSON.parse(new TextDecoder().decode(plain));
    } catch {
        return null;
    }
}

/** رمز أمان يتطابق عند الطرفين إن لم يُبدَّل أي مفتاح */
export async function safetyCode(a, b) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode([a, b].sort().join('|'))));
    return Array.from({ length: 4 }, (_, i) => String(((digest[i * 2] << 8) | digest[i * 2 + 1]) % 10000).padStart(4, '0')).join(' ');
}
