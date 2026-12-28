// اسم المدينة والدولة لأي موقع في العالم. يعمل على الخادم فقط.
import WORLD from './world-cities.js';
import { nearestCity } from '../public/assets/js/shared/data.js';

let cities; // تُفك عند أول طلب
const load = () => (cities ||= WORLD.trim().split('\n').map((line) => {
    const [country, city, lat, lng, people] = line.split('|');
    return { country, city, lat: Number(lat), lng: Number(lng), people: Number(people) };
}));

const METRO_KM = 20; // داخلها يظهر اسم المدينة الكبرى لا اسم الحي
const NAME_KM = 60;
const COUNTRY_KM = 300;

/** { country, city }؛ القيمة '' عند عدم التأكد */
export function nearestPlace({ lat, lng }) {
    const cos = Math.cos((lat * Math.PI) / 180);
    let near = null;
    let metro = null;
    for (const item of load()) {
        const dy = (item.lat - lat) * 111;
        if (dy > COUNTRY_KM || dy < -COUNTRY_KM) continue;
        const dx = ((((item.lng - lng) % 360) + 540) % 360 - 180) * cos * 111; // يعبر خط 180
        const km = Math.hypot(dx, dy);
        if (km > COUNTRY_KM) continue;
        if (!near || km < near.km) near = { ...item, km };
        if (km <= METRO_KM && (!metro || item.people > metro.people)) metro = item;
    }
    // المدن العربية المعروفة بأسمائها العربية لها الأولوية، ما لم تكن دولة أخرى أقرب بوضوح
    const arab = nearestCity({ lat, lng });
    if (arab && (arab.distance <= 10 || !near || near.country === arab.country || arab.distance <= near.km)) {
        return { country: arab.country, city: arab.city };
    }
    if (!near) return { country: '', city: '' };
    const named = metro && metro.country === near.country ? metro : near;
    return { country: near.country, city: near.km <= NAME_KM ? named.city : '' };
}
