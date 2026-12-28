// آيفون لا يصغّر الصفحة عند ظهور الكيبورد، فنجعل الشاشة بمقاس الجزء المرئي فعلاً.
/** يضبط node على المساحة المرئية. يعيد دالة لإيقاف المتابعة. */
export function fitToKeyboard(node, onChange) {
    const view = window.visualViewport;
    if (!view) return () => {};
    let full = view.height;
    const fit = () => {
        full = Math.max(full, view.height);
        node.style.height = `${view.height}px`;
        node.style.top = `${view.offsetTop}px`;
        node.classList.toggle('keyboard', full - view.height > 150);
        onChange?.();
    };
    view.addEventListener('resize', fit);
    view.addEventListener('scroll', fit);
    const turned = () => { full = 0; };
    window.addEventListener('orientationchange', turned);
    fit();
    return () => {
        view.removeEventListener('resize', fit);
        view.removeEventListener('scroll', fit);
        window.removeEventListener('orientationchange', turned);
    };
}
