export function kilometers(lat1, lng1, lat2, lng2) {
    const rad = Math.PI / 180;
    const h = Math.sin(((lat2 - lat1) * rad) / 2) ** 2
        + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
    return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}
