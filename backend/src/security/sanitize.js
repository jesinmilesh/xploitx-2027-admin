'use strict';

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function escapeRegex(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeCleanText(str, maxLength = 200) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
        .replace(/<[^>]*>/g, '')
        .replace(/[\\$;`|]/g, '')
        .trim()
        .substring(0, maxLength);
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Mutates an object/array in place to neutralize MongoDB operator ($...) and dot-notation keys.
 * Safe for Express 5 where req.query is exposed via an IncomingMessage getter.
 */
function sanitizeNoSqlInPlace(target, depth = 0) {
    if (!target || typeof target !== 'object' || depth > 12) return target;

    if (Array.isArray(target)) {
        for (let i = 0; i < target.length; i++) {
            sanitizeNoSqlInPlace(target[i], depth + 1);
        }
        return target;
    }

    for (const key of Object.keys(target)) {
        if (FORBIDDEN_KEYS.has(key) || key.startsWith('$') || key.includes('.')) {
            delete target[key];
            continue;
        }
        const val = target[key];
        if (val && typeof val === 'object') {
            sanitizeNoSqlInPlace(val, depth + 1);
        }
    }
    return target;
}

function requestSanitizerMiddleware(req, res, next) {
    try {
        if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
            sanitizeNoSqlInPlace(req.body);
        }
        if (req.params && typeof req.params === 'object') {
            sanitizeNoSqlInPlace(req.params);
        }
        const q = req.query;
        if (q && typeof q === 'object') {
            sanitizeNoSqlInPlace(q);
            req.sanitizedQuery = { ...q };
        }
    } catch {
        // Proceed with validated schema guards if query getter is immutable
    }
    next();
}

module.exports = {
    escapeHtml,
    escapeRegex,
    sanitizeCleanText,
    sanitizeNoSqlInPlace,
    requestSanitizerMiddleware
};
