'use strict';

const crypto = require('crypto');
const { getMessageEncryptionKey, getOtpSalt } = require('../config/env');

const MESSAGE_ENCRYPTION_PREFIX = 'v1:';

function getMessageCryptoKeyBuffer() {
    const rawKey = getMessageEncryptionKey();
    return crypto.createHash('sha256').update(String(rawKey).trim()).digest();
}

function encryptMessagePayload(plainText) {
    if (plainText === null || plainText === undefined) return '';
    const textStr = String(plainText);
    const key = getMessageCryptoKeyBuffer();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    let encrypted = cipher.update(textStr, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const tag = cipher.getAuthTag().toString('hex');
    return `${MESSAGE_ENCRYPTION_PREFIX}${iv.toString('hex')}:${tag}:${encrypted}`;
}

function decryptMessagePayload(storedText) {
    if (!storedText || typeof storedText !== 'string') return '';
    if (!storedText.startsWith(MESSAGE_ENCRYPTION_PREFIX)) {
        return storedText;
    }
    try {
        const parts = storedText.substring(MESSAGE_ENCRYPTION_PREFIX.length).split(':');
        if (parts.length !== 3) return '[Encrypted message unavailable]';
        const [ivHex, tagHex, cipherHex] = parts;
        const key = getMessageCryptoKeyBuffer();
        const iv = Buffer.from(ivHex, 'hex');
        const tag = Buffer.from(tagHex, 'hex');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        let decrypted = decipher.update(cipherHex, 'hex', 'utf8');
        decrypted += decipher.final('utf8');
        return decrypted;
    } catch {
        return '[Encrypted message - Decryption unavailable]';
    }
}

function hashOtp(identifier, rawOtp, purpose = 'default') {
    const salt = getOtpSalt();
    const cleanId = String(identifier || '').trim().toLowerCase();
    const cleanPurpose = String(purpose || 'default').trim().toLowerCase();
    return crypto
        .createHmac('sha256', salt)
        .update(`${cleanPurpose}:${cleanId}:${String(rawOtp || '').trim()}`)
        .digest('hex');
}

function generateSecureOtp() {
    return crypto.randomInt(100000, 1000000).toString();
}

function sha256Hex(value) {
    return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function timingSafeEqualHex(aHex, bHex) {
    if (typeof aHex !== 'string' || typeof bHex !== 'string' || aHex.length === 0 || aHex.length !== bHex.length) {
        return false;
    }
    try {
        const aBuf = Buffer.from(aHex, 'hex');
        const bBuf = Buffer.from(bHex, 'hex');
        return aBuf.length > 0 && aBuf.length === bBuf.length && crypto.timingSafeEqual(aBuf, bBuf);
    } catch {
        return false;
    }
}

function timingSafeEqualStr(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const aBuf = Buffer.from(a, 'utf8');
    const bBuf = Buffer.from(b, 'utf8');
    return aBuf.length === bBuf.length && crypto.timingSafeEqual(aBuf, bBuf);
}

function buildOdVerificationHash({ referenceId, teamId, rosterSnapshot }) {
    const normalizedRoster = typeof rosterSnapshot === 'string'
        ? rosterSnapshot
        : JSON.stringify(rosterSnapshot || []);
    return crypto
        .createHmac('sha256', getOtpSalt())
        .update(`${referenceId}|${teamId}|${normalizedRoster}`)
        .digest('hex');
}

module.exports = {
    MESSAGE_ENCRYPTION_PREFIX,
    encryptMessagePayload,
    decryptMessagePayload,
    hashOtp,
    generateSecureOtp,
    sha256Hex,
    timingSafeEqualHex,
    timingSafeEqualStr,
    buildOdVerificationHash
};
