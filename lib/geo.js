export function kilometers(lat1, lng1, lat2, lng2) {
    const rad = Math.PI / 180;
    const h = Math.sin(((lat2 - lat1) * rad) / 2) ** 2
        + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
    return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** موقع اتصال الزائر كما تقدره Cloudflare. GEO_TEST للاختبارات المحلية فقط */
export function connection(env, request) {
    if (env.GEO_TEST) {
        const [lat, lng, country] = (request.headers.get('X-Test-Geo') || '').split(',');
        return country ? { lat: Number(lat), lng: Number(lng), country } : null;
    }
    const host = new URL(request.url).hostname;
    if (host === 'localhost' || host === '127.0.0.1') return null;
    const cf = request.cf;
    return cf?.latitude && cf?.country ? { lat: Number(cf.latitude), lng: Number(cf.longitude), country: cf.country } : null;
}

/**
 * تناقض واضح بين الموقع المرسل وموقع الاتصال. known = دولة أقرب مدينة نعرفها لهذا الموقع، أو '' خارجها.
 * خارج المدن المعروفة لا نعرف الدولة، فلا نرفض إلا البعد الهائل (بعض الدول تمتد آلاف الكيلومترات).
 * لا يمنع التزييف كله.
 */
export function locationMismatch(env, request, lat, lng, known) {
    const ip = connection(env, request);
    if (!ip || (known && known === ip.country)) return false;
    return kilometers(lat, lng, ip.lat, ip.lng) > (known ? 800 : 5000);
}
