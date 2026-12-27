// scripts/build-demo.js
// يبني نسخة تجريبية من فزعة في ملف HTML واحد (بدون خادم) — للتصفح والعرض فقط.
// التشغيل:  npm run build:demo   → dist/fazaa-demo.html

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..', '..');
const frontend = path.join(root, 'frontend');
const outFile = path.join(root, 'dist', 'fazaa-demo.html');

const read = (file) => fs.readFileSync(path.join(frontend, file), 'utf8');
const pick = (html, regex) => {
    const match = html.match(regex);
    if (!match) throw new Error(`Pattern not found: ${regex}`);
    return match;
};
// مراجع الأيقونات تصبح داخلية في الملف الواحد
const inlineIcons = (html) => html.replace(/\/assets\/icons\.svg#([\w-]+)/g, '#i-$1');

async function main() {
    const pages = ['index.html', 'login.html', 'register.html', 'add-product.html', 'account.html', 'services.html', 'terms.html', 'privacy.html', 'payment-return.html'];
    const templates = {};
    for (const page of pages) {
        const html = read(page);
        templates[`/${page}`] = {
            title: pick(html, /<title>([^<]*)<\/title>/)[1],
            bodyClass: pick(html, /<body class="([^"]*)">/)[1],
            main: inlineIcons(pick(html, /<main[\s\S]*?<\/main>/)[0]),
        };
    }
    const index = read('index.html');
    const header = inlineIcons(pick(index, /<a class="skip-link"[\s\S]*?<\/header>/)[0]);
    const footer = inlineIcons(pick(index, /<footer[\s\S]*?<\/footer>/)[0]);

    const sprite = read('assets/icons.svg')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/id="([\w-]+)"/g, 'id="i-$1"')
        .replace('<svg xmlns="http://www.w3.org/2000/svg">', '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true">');

    // الخط من Google Fonts (المسموح في النسخة المستضافة) بدل الملفات المحلية
    const css = read('assets/css/styles.css').replace(/\/\* =+\s*\n\s*الخط:[\s\S]*?(?=\/\* =+\s*\n\s*فزعة)/, '');

    const bundle = await esbuild.build({
        entryPoints: [path.join(frontend, 'demo', 'demo-app.js')],
        bundle: true,
        format: 'iife',
        target: ['es2020'],
        minify: true,
        write: false,
        banner: { js: 'window.__FAZAA_SPA__={};' },
        legalComments: 'none',
    });
    const js = bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

    const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>فزعة</title>
<meta name="claude:search" content="نسخة تجريبية تفاعلية من منصة فزعة لإعارة الأغراض وتأجيرها بين الجيران. يتصفح الزائر أغراضاً قريبة على شكل بطاقات، ويحجزها لفترة محددة، ويقيّم الطرف الآخر، ويجرب الخدمات المدفوعة بدفع تجريبي. واجهة عربية من اليمين لليسار بألوان خضراء مزرقة، وتعمل البيانات داخل المتصفح فقط. Fazaa lending marketplace demo.">
<meta name="description" content="فزعة — استعِر ما تحتاجه من جيرانك (نسخة تجريبية)">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap">
<style>${css}
</style>
</head>
<body class="page-home">
${sprite}
${header}
<main id="main"></main>
${footer}
<script>window.__FAZAA_TEMPLATES__=${JSON.stringify(templates).replace(/</g, '\\u003c')};</script>
<script>${js}</script>
</body>
</html>
`;
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, html);
    console.log(`Demo written to ${path.relative(root, outFile)} (${(html.length / 1024).toFixed(0)} KB)`);
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
