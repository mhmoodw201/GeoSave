import { t } from './ui.js';

/** يصغر الصورة ويعيد ترميزها (فتُحذف بيانات الموقع المخزنة داخلها) حتى تناسب الحد */
export async function compressImage(file, maxBytes) {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    for (const [size, quality] of [[960, 0.8], [800, 0.7], [640, 0.65], [480, 0.55], [360, 0.5]]) {
        const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        let url = canvas.toDataURL('image/webp', quality);
        if (!url.startsWith('data:image/webp')) url = canvas.toDataURL('image/jpeg', quality);
        if ((url.length - url.indexOf(',')) * 0.75 <= maxBytes) return url;
    }
    throw new Error(t('الصورة كبيرة جداً'));
}
