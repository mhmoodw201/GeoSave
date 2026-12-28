// معالجة النصوص العربية والأرقام — مشتركة بين المتصفح والخادم.

/** يحول الأرقام العربية والفارسية إلى 0-9 */
export function latinDigits(value) {
    return String(value ?? '')
        .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

/** توحيد النص للبحث: حذف التشكيل وتوحيد الهمزات والتاء المربوطة والألف المقصورة */
export function searchable(value) {
    return latinDigits(value)
        .toLowerCase()
        .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/\s+/g, ' ')
        .trim();
}

/** رقم دولي بالأرقام فقط (بدون +) أو null إن كان غير صالح */
export function normalizePhone(value, dial) {
    let phone = latinDigits(value).replace(/[\s\-().]/g, '');
    if (phone.startsWith('+')) phone = phone.slice(1);
    else if (phone.startsWith('00')) phone = phone.slice(2);
    else {
        // رقم محلي قد يبدأ بأرقام المفتاح نفسه (91 في الهند، 7 في كازاخستان)، فنعتبره دولياً إذا طال بما يكفي
        const international = dial === '91' ? 12 : dial === '7' ? 11 : 10;
        if (!phone.startsWith(dial) || phone.length < international) phone = dial + phone.replace(/^0+/, '');
    }
    return /^[1-9]\d{7,14}$/.test(phone) ? phone : null;
}
