'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Loads environment variables without overwriting already-set process environment values.
 */
function loadEnvFiles() {
    if (process.env.NODE_ENV === 'test' || process.env.XPLOITX_SKIP_DOTENV === 'true') {
        return;
    }
    let dotenv;
    try {
        dotenv = require('dotenv');
    } catch {
        return;
    }

    const candidates = [
        path.resolve(__dirname, '../backend/.env'),
        path.resolve(__dirname, '../.env'),
        path.resolve(__dirname, '.env')
    ];

    for (const filePath of candidates) {
        if (fs.existsSync(filePath)) {
            dotenv.config({ path: filePath, override: false });
        }
    }
}

module.exports = {
    loadEnvFiles
};
