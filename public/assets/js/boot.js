// يعمل قبل رسم الصفحة: يطبق المظهر واللغة المحفوظين حتى لا تومض الصفحة.
(function () {
    var root = document.documentElement;
    function get(key) {
        try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
    }
    var theme = get('fazaa:theme');
    if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme);
    var saved = get('fazaa:lang');
    // بلا اختيار محفوظ: العربية لمن لغة جهازه عربية، والإنجليزية لغيره
    if (saved === 'en' || (saved !== 'ar' && !/^ar\b/i.test(navigator.language || 'ar'))) {
        root.lang = 'en';
        root.dir = 'ltr';
        root.className += ' pending';
        // احتياط: لا نُبقي الصفحة مخفية إن تعطل تحميل الترجمة
        setTimeout(function () { root.classList.remove('pending'); }, 2500);
    }
})();
