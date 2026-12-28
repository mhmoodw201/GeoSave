// حذف البيانات الوصفية (ومنها موقع التصوير) من الصور في الخادم، حتى لمن يرسل الطلب دون المتصفح.
const tag = (bytes, from) => String.fromCharCode(...bytes.subarray(from, from + 4));

function join(parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}

/** يعيد الصورة دون مقاطع APP1..APP15 والتعليقات، أو null إن كانت البنية غير سليمة */
export function cleanJpeg(bytes) {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    const parts = [bytes.subarray(0, 2)];
    let i = 2;
    while (i + 1 < bytes.length) {
        if (bytes[i] !== 0xff) return null;
        const marker = bytes[i + 1];
        if (marker === 0xda || marker === 0xd9) {
            // بيانات الصورة: ننقلها حتى علامة النهاية ونحذف أي شيء ملحق بعدها
            let end = bytes.length;
            for (let j = bytes.length - 2; j >= i; j--) {
                if (bytes[j] === 0xff && bytes[j + 1] === 0xd9) {
                    end = j + 2;
                    break;
                }
            }
            parts.push(bytes.subarray(i, end));
            return join(parts);
        }
        const length = (bytes[i + 2] << 8) | bytes[i + 3];
        if (length < 2 || i + 2 + length > bytes.length) return null;
        const metadata = (marker >= 0xe1 && marker <= 0xef && marker !== 0xe2 && marker !== 0xee) || marker === 0xfe;
        if (!metadata) parts.push(bytes.subarray(i, i + 2 + length));
        i += 2 + length;
    }
    return null;
}

export function cleanWebp(bytes) {
    if (tag(bytes, 0) !== 'RIFF' || tag(bytes, 8) !== 'WEBP') return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const parts = [];
    let i = 12;
    while (i + 8 <= bytes.length) {
        const name = tag(bytes, i);
        const size = view.getUint32(i + 4, true);
        const end = i + 8 + size + (size % 2);
        if (i + 8 + size > bytes.length) return null;
        if (name !== 'EXIF' && name !== 'XMP ') {
            const chunk = bytes.slice(i, Math.min(end, bytes.length));
            if (name === 'VP8X') chunk[8] &= ~0x0c; // إلغاء إشارتي EXIF وXMP
            parts.push(chunk);
        }
        i = end;
    }
    if (!parts.length) return null;
    const body = join(parts);
    const out = join([bytes.slice(0, 12), body]);
    new DataView(out.buffer).setUint32(4, body.length + 4, true);
    return out;
}
