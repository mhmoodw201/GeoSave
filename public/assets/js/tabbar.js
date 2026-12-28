// على الجوال تنتقل الأزرار المهمة من الرأس إلى شريط سفلي، كالتطبيقات المعروفة.
// ننقل العناصر نفسها (لا ننسخها) فتبقى أحداثها وعدّاد الإشعارات.
import { el, t } from './ui.js';

const nav = document.querySelector('header nav');
const mine = nav?.querySelector('a[href="/my"]');
const add = nav?.querySelector('a[href="/add"]');
const inbox = nav?.querySelector('#inbox');

if (mine && add && inbox) {
    const bar = el('nav', { class: 'tabbar', 'aria-label': t('التنقل السريع') });
    const phone = window.matchMedia('(max-width: 640px)');
    for (const link of [mine, add]) {
        if (link.getAttribute('href') === location.pathname) link.setAttribute('aria-current', 'page');
    }
    const arrange = () => {
        document.body.classList.toggle('has-tabbar', phone.matches);
        if (phone.matches) {
            // الإضافة في الوسط
            bar.append(mine, add, inbox);
            document.body.append(bar);
        } else {
            nav.prepend(inbox);
            nav.append(mine, add);
            bar.remove();
        }
    };
    phone.addEventListener('change', arrange);
    arrange();
}
