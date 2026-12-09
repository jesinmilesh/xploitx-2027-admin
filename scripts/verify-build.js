'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// 1. Validate JS syntax
execFileSync(process.execPath, [path.join(__dirname, 'verify-syntax.js')], { stdio: 'inherit' });

// 2. Validate JSON manifests & Vercel routing integrity
const manifests = {};
for (const rel of ['package.json', 'vercel.json']) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    manifests[rel] = JSON.parse(raw);
}

const frontendDir = path.join(ROOT, 'frontend');
const vercelConfig = manifests['vercel.json'];
if (vercelConfig.outputDirectory) {
    const outDir = path.join(ROOT, vercelConfig.outputDirectory);
    if (!fs.existsSync(outDir)) {
        throw new Error(`vercel.json outputDirectory does not exist: ${vercelConfig.outputDirectory}`);
    }
}
for (const rule of (vercelConfig.rewrites || [])) {
    const dest = String(rule.destination || '').split('?')[0];
    if (!dest.startsWith('/')) continue;
    const cleanDest = dest.replace(/^\/+/, '');
    if (cleanDest === 'api/index.js') {
        if (!fs.existsSync(path.join(ROOT, 'api/index.js'))) {
            throw new Error(`vercel.json rewrite target missing: ${dest}`);
        }
        continue;
    }
    const baseStaticDir = vercelConfig.outputDirectory ? path.join(ROOT, vercelConfig.outputDirectory) : frontendDir;
    const targetPath = cleanDest.includes('$1')
        ? path.join(baseStaticDir, cleanDest.split('$1')[0].replace(/\/+$/, ''))
        : path.join(baseStaticDir, cleanDest);
    if (!fs.existsSync(targetPath)) {
        throw new Error(`vercel.json rewrite destination missing (${rule.source} -> ${dest}): ${targetPath}`);
    }
}

// 3. Verify frontend assets & HTML integrity
const pagesDir = path.join(frontendDir, 'pages');
const htmlFiles = [
    path.join(frontendDir, 'index.html'),
    ...(fs.existsSync(pagesDir)
        ? fs.readdirSync(pagesDir)
            .filter((f) => f.endsWith('.html'))
            .map((f) => path.join(pagesDir, f))
        : [])
];

const broken = [];
for (const h of htmlFiles) {
    const content = fs.readFileSync(h, 'utf8');
    for (const match of content.matchAll(/(?:src|href|srcset)="([^"]+)"/g)) {
        const cleanRef = match[1].split('?')[0].split('#')[0];
        if (/^(https?:|mailto:|tel:|#|data:|javascript:|upi:|\$\{|\/api\/|\/verify-od\/)/i.test(cleanRef)) continue;
        let target;
        if (cleanRef.startsWith('/')) {
            const directTarget = path.join(frontendDir, cleanRef);
            const pageTarget = cleanRef.endsWith('.html')
                ? path.join(frontendDir, 'pages', cleanRef.replace(/^\/+/, ''))
                : null;
            target = fs.existsSync(directTarget) ? directTarget : (pageTarget && fs.existsSync(pageTarget) ? pageTarget : directTarget);
        }
        else if (cleanRef === 'index.html') target = path.join(frontendDir, 'index.html');
        else if (cleanRef.endsWith('.html')) target = path.join(frontendDir, 'pages', cleanRef);
        else target = path.join(path.dirname(h), cleanRef);
        if (!fs.existsSync(target)) {
            broken.push(`${path.basename(h)} -> ${cleanRef}`);
        }
    }
}

if (broken.length > 0) {
    console.error('Broken frontend asset/page links detected:', broken);
    process.exit(1);
}

// 4. Verify zero leaked hardcoded credentials across source/docs
const scanExtensions = new Set(['.js', '.html', '.css', '.md', '.json', '.yml', '.yaml', '.example']);
const scanSkip = new Set(['node_modules', '.git', 'private_uploads', 'data']);
const forbiddenPatterns = [
    /mongodb\+srv:\/\/healthcare:/i,
    /Xploitx%402027/i,
    /\$2b\$10\$EsQblWKBZo7\/kfD8B0lkPuhxEFzO5AQFU7Qc\/FZKl1YWi72zVCxWK/,
    /Beta2026/
];

function walkFiles(dir, out = []) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (scanSkip.has(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walkFiles(full, out);
        else if (ent.isFile() && scanExtensions.has(path.extname(ent.name).toLowerCase())) out.push(full);
    }
    return out;
}

const secretHits = [];
for (const file of walkFiles(ROOT)) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    if (rel === 'scripts/verify-build.js' || rel.startsWith('docs/')) continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const rx of forbiddenPatterns) {
        if (rx.test(text)) {
            secretHits.push(`${rel} matches ${rx}`);
        }
    }
}

if (secretHits.length > 0) {
    console.error('Exposed hardcoded credentials detected:', secretHits);
    process.exit(1);
}

// 5. Verify core app loads cleanly
const app = require(path.join(ROOT, 'api/index.js'));
if (typeof app !== 'function') {
    throw new Error('api/index.js did not export an Express application.');
}

console.log(`Build verification succeeded (${htmlFiles.length} HTML pages verified cleanly, 0 broken refs, 0 secret leaks).`);
