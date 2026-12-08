'use strict';

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TARGET_DIRS = ['api', 'backend', 'config', 'frontend/js', 'scripts', 'shared', 'tests'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'private_uploads']);

function collectJsFiles(dir, out = []) {
    if (!fs.existsSync(dir)) return out;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SKIP_DIRS.has(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) collectJsFiles(full, out);
        else if (ent.isFile() && ent.name.endsWith('.js') && !ent.name.endsWith('.min.js')) out.push(full);
    }
    return out;
}

const files = TARGET_DIRS.flatMap((d) => collectJsFiles(path.join(ROOT, d)));
let checked = 0;

for (const file of files) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
    checked++;
}

console.log(`Syntax check passed across ${checked} JavaScript files.`);
