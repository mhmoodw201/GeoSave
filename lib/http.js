// استجابات JSON موحدة وأخطاء برسائل آمنة للمستخدم.

export class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

export const SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

export function json(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
}

/** يقرأ جسم JSON مع حد أقصى للحجم الفعلي (لا يعتمد على ترويسة Content-Length) */
export async function readJson(request, maxBytes) {
    if (!(request.headers.get('content-type') || '').startsWith('application/json')) {
        throw new HttpError(415, 'نوع الطلب غير مدعوم.');
    }
    const reader = request.body?.getReader();
    const chunks = [];
    let size = 0;
    while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
            await reader.cancel();
            throw new HttpError(413, 'حجم الطلب كبير جداً.');
        }
        chunks.push(value);
    }
    let body;
    try {
        body = JSON.parse(await new Blob(chunks).text());
    } catch {
        throw new HttpError(400, 'صيغة البيانات غير صحيحة.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'صيغة البيانات غير صحيحة.');
    return body;
}
