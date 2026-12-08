'use strict';

const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { getJwtSecret, isProduction } = require('../config/env');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { RevokedToken } = require('../models/mongooseModels');
const { sha256Hex } = require('./crypto');

function parseCookies(req) {
    const list = {};
    const header = req && req.headers && req.headers.cookie;
    if (!header) return list;
    for (const pair of header.split(';')) {
        const idx = pair.indexOf('=');
        if (idx === -1) continue;
        const name = pair.slice(0, idx).trim();
        const val = pair.slice(idx + 1).trim();
        try {
            list[name] = decodeURIComponent(val);
        } catch {
            list[name] = val;
        }
    }
    return list;
}

function getCookieOptions(maxAgeMs) {
    const prod = isProduction();
    const sameSiteRaw = String(process.env.COOKIE_SAME_SITE || 'lax').toLowerCase();
    const sameSite = ['strict', 'lax', 'none'].includes(sameSiteRaw) ? sameSiteRaw : 'lax';
    return {
        httpOnly: true,
        secure: prod || sameSite === 'none',
        sameSite,
        path: '/',
        maxAge: maxAgeMs
    };
}

function signSessionToken(payload, expiresIn = '2h') {
    const jti = crypto.randomUUID();
    return jwt.sign({ ...payload, jti }, getJwtSecret(), {
        algorithm: 'HS256',
        expiresIn
    });
}

function verifySessionToken(token) {
    return jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] });
}

async function isTokenRevoked(token) {
    if (!token) return false;
    const tokenHash = sha256Hex(token);

    if (isDbMongo()) {
        try {
            const found = await RevokedToken.findOne({ token_hash: tokenHash }).lean();
            if (found) return true;
        } catch (err) {
            console.error('[Token Revocation Mongo Error]:', err.message);
        }
    }

    const db = getSqliteDb();
    if (db) {
        try {
            const found = await db.get('SELECT 1 FROM revoked_tokens WHERE token_hash = ?', [tokenHash]);
            if (found) return true;
        } catch (err) {
            console.error('[Token Revocation SQLite Error]:', err.message);
        }
    }
    return false;
}

async function revokeSessionToken(token) {
    if (!token) return;
    const tokenHash = sha256Hex(token);
    let expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    try {
        const decoded = jwt.decode(token);
        if (decoded && decoded.exp) {
            expiresAt = new Date(decoded.exp * 1000);
        }
    } catch {
        // Use fallback 24h TTL
    }

    if (isDbMongo()) {
        try {
            await RevokedToken.updateOne(
                { token_hash: tokenHash },
                { $setOnInsert: { token_hash: tokenHash, expires_at: expiresAt, created_at: new Date() } },
                { upsert: true }
            );
        } catch (err) {
            console.error('[Revoke Mongo Error]:', err.message);
        }
    }

    const db = getSqliteDb();
    if (db) {
        try {
            await db.run(
                `INSERT OR IGNORE INTO revoked_tokens (token_hash, expires_at) VALUES (?, ?)`,
                [tokenHash, expiresAt.toISOString()]
            );
        } catch (err) {
            console.error('[Revoke SQLite Error]:', err.message);
        }
    }
}

module.exports = {
    parseCookies,
    getCookieOptions,
    signSessionToken,
    verifySessionToken,
    isTokenRevoked,
    revokeSessionToken
};
