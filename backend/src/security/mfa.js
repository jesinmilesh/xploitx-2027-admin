'use strict';

const crypto = require('crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function generateBase32Secret(byteLength = 20) {
    const bytes = crypto.randomBytes(byteLength);
    let output = '';
    let bits = 0;
    let value = 0;

    for (const byte of bytes) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) {
        output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
    }
    return output;
}

function decodeBase32(base32Str) {
    const clean = String(base32Str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
    let bits = 0;
    let value = 0;
    const output = [];

    for (const ch of clean) {
        const idx = BASE32_ALPHABET.indexOf(ch);
        if (idx === -1) continue;
        value = (value << 5) | idx;
        bits += 5;
        if (bits >= 8) {
            output.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    return Buffer.from(output);
}

function generateTotpCode(secretBase32, timeStep = Math.floor(Date.now() / 1000 / 30)) {
    const key = decodeBase32(secretBase32);
    if (!key.length) return null;

    const counterBuf = Buffer.alloc(8);
    counterBuf.writeUInt32BE(Math.floor(timeStep / 0x100000000), 0);
    counterBuf.writeUInt32BE(timeStep >>> 0, 4);

    const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const binary =
        ((hmac[offset] & 0x7f) << 24) |
        ((hmac[offset + 1] & 0xff) << 16) |
        ((hmac[offset + 2] & 0xff) << 8) |
        (hmac[offset + 3] & 0xff);

    return String(binary % 1000000).padStart(6, '0');
}

function verifyTotpToken(secretBase32, candidateCode, windowSteps = 1, nowMs = Date.now()) {
    const cleanCode = String(candidateCode || '').trim();
    if (!/^\d{6}$/.test(cleanCode)) return false;

    const currentStep = Math.floor(nowMs / 1000 / 30);
    const candidateBuf = Buffer.from(cleanCode, 'utf8');

    for (let offset = -windowSteps; offset <= windowSteps; offset++) {
        const expected = generateTotpCode(secretBase32, currentStep + offset);
        if (!expected) return false;
        const expectedBuf = Buffer.from(expected, 'utf8');
        if (expectedBuf.length === candidateBuf.length && crypto.timingSafeEqual(candidateBuf, expectedBuf)) {
            return true;
        }
    }
    return false;
}

function buildOtpAuthUri({ accountName, secret, issuer = 'XPLOITX-2027' }) {
    const encodedIssuer = encodeURIComponent(issuer);
    const encodedAccount = encodeURIComponent(accountName);
    return `otpauth://totp/${encodedIssuer}:${encodedAccount}?secret=${encodeURIComponent(secret)}&issuer=${encodedIssuer}&algorithm=SHA1&digits=6&period=30`;
}

module.exports = {
    generateBase32Secret,
    generateTotpCode,
    verifyTotpToken,
    buildOtpAuthUri
};
