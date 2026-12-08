'use strict';

const crypto = require('crypto');
const { getCaptchaSecret } = require('../config/env');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { UsedCaptcha } = require('../models/mongooseModels');
const { timingSafeEqualHex } = require('./crypto');

const CAPTCHA_TTL_MS = 10 * 60 * 1000;
const inMemoryUsedNonces = new Map();

function generateCaptchaChallenge() {
    const num1 = crypto.randomInt(5, 30);
    const num2 = crypto.randomInt(2, 20);
    const solution = String(num1 + num2);
    const timestamp = Date.now();
    const nonce = crypto.randomBytes(12).toString('hex');
    const payload = `${timestamp}:${nonce}:${solution}`;
    const signature = crypto.createHmac('sha256', getCaptchaSecret()).update(payload).digest('hex');
    const token = Buffer.from(`${timestamp}:${nonce}:${signature}`, 'utf8').toString('base64');

    return {
        question: `Security verification: What is ${num1} + ${num2}?`,
        token,
        expiresInSeconds: CAPTCHA_TTL_MS / 1000
    };
}

async function consumeNonceIfUnused(nonce, expiresAt) {
    if (isDbMongo()) {
        try {
            await UsedCaptcha.create({ nonce, expires_at: expiresAt });
            return true;
        } catch (err) {
            if (err && err.code === 11000) return false;
        }
    }

    const db = getSqliteDb();
    if (db) {
        try {
            await db.run('DELETE FROM used_captchas WHERE expires_at < ?', [new Date().toISOString()]);
            const existing = await db.get('SELECT nonce FROM used_captchas WHERE nonce = ?', [nonce]);
            if (existing) return false;
            await db.run(
                'INSERT INTO used_captchas (nonce, expires_at) VALUES (?, ?)',
                [nonce, expiresAt.toISOString()]
            );
            return true;
        } catch (err) {
            if (String(err.message).includes('UNIQUE')) return false;
        }
    }

    const now = Date.now();
    for (const [k, exp] of inMemoryUsedNonces.entries()) {
        if (exp < now) inMemoryUsedNonces.delete(k);
    }
    if (inMemoryUsedNonces.has(nonce)) return false;
    inMemoryUsedNonces.set(nonce, expiresAt.getTime());
    return true;
}

/**
 * Verifies a signed math CAPTCHA challenge and atomically consumes its single-use nonce.
 * Pass { consume: false } only when checking pure cryptographic validity in stateless unit tests.
 */
async function verifyCaptchaChallenge(token, answer, { consume = true } = {}) {
    if (!token || answer === undefined || answer === null || String(answer).trim() === '') {
        return false;
    }

    try {
        const decoded = Buffer.from(String(token), 'base64').toString('utf8');
        const parts = decoded.split(':');
        if (parts.length !== 3) return false;

        const [timestampStr, nonce, signature] = parts;
        const timestamp = parseInt(timestampStr, 10);
        if (!Number.isFinite(timestamp) || !nonce || !signature) return false;

        const ageMs = Date.now() - timestamp;
        if (ageMs < 0 || ageMs > CAPTCHA_TTL_MS) return false;

        const cleanAns = String(answer).trim();
        const payload = `${timestamp}:${nonce}:${cleanAns}`;
        const expectedSig = crypto.createHmac('sha256', getCaptchaSecret()).update(payload).digest('hex');

        if (!timingSafeEqualHex(signature, expectedSig)) {
            return false;
        }

        if (consume) {
            const expiresAt = new Date(timestamp + CAPTCHA_TTL_MS);
            return await consumeNonceIfUnused(nonce, expiresAt);
        }
        return true;
    } catch {
        return false;
    }
}

module.exports = {
    CAPTCHA_TTL_MS,
    generateCaptchaChallenge,
    verifyCaptchaChallenge
};
