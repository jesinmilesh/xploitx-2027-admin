'use strict';

const rateLimit = require('express-rate-limit');
const { isProduction } = require('../config/env');
const { logActivity } = require('../utils/logger');

function extractClientIp(req) {
    const fwd = req.headers && req.headers['x-forwarded-for'];
    const raw = fwd ? String(fwd).split(',')[0].trim() : (req.ip || (req.socket && req.socket.remoteAddress) || '127.0.0.1');
    return raw.replace(/^::ffff:/, '');
}

function makeLimiter({ windowMs, maxProd, maxDev, message, onLimit }) {
    const prod = isProduction();
    const skipTests = process.env.DISABLE_RATE_LIMITS_FOR_TEST === 'true';
    return rateLimit({
        windowMs,
        max: prod ? maxProd : maxDev,
        skip: () => skipTests,
        standardHeaders: true,
        legacyHeaders: false,
        handler: async (req, res) => {
            if (onLimit) await onLimit(req);
            return res.status(429).json(typeof message === 'string' ? { error: message } : message);
        }
    });
}

const adminLoginLimiter = makeLimiter({
    windowMs: 15 * 60 * 1000,
    maxProd: 5,
    maxDev: 100,
    message: 'Too many failed admin login attempts. Terminal locked for 15 minutes.',
    onLimit: async (req) => {
        await logActivity('SECURITY ALERT', `Brute-force lockout on admin login`, { ip: extractClientIp(req) });
    }
});

const attendanceLoginLimiter = makeLimiter({
    windowMs: 15 * 60 * 1000,
    maxProd: 10,
    maxDev: 100,
    message: 'Too many attendance login attempts. Please wait 15 minutes.'
});

const otpRequestLimiter = makeLimiter({
    windowMs: 10 * 60 * 1000,
    maxProd: 6,
    maxDev: 80,
    message: 'Too many OTP requests. Please wait 10 minutes.'
});

const otpVerifyLimiter = makeLimiter({
    windowMs: 10 * 60 * 1000,
    maxProd: 12,
    maxDev: 80,
    message: 'Too many OTP verification attempts. Please wait 10 minutes.'
});

const registrationLimiter = makeLimiter({
    windowMs: 15 * 60 * 1000,
    maxProd: 10,
    maxDev: 100,
    message: 'Registration rate limit reached. Please try again later.'
});

const portalLoginLimiter = makeLimiter({
    windowMs: 15 * 60 * 1000,
    maxProd: 15,
    maxDev: 100,
    message: 'Too many portal sign-in attempts. Please wait 15 minutes.'
});

const portalRequestLimiter = makeLimiter({
    windowMs: 15 * 60 * 1000,
    maxProd: 25,
    maxDev: 120,
    message: 'Too many requests. Please wait before submitting again.'
});

const qrRateLimiter = makeLimiter({
    windowMs: 15 * 60 * 1000,
    maxProd: 80,
    maxDev: 300,
    message: 'Too many QR generation requests.'
});

const apiGeneralLimiter = makeLimiter({
    windowMs: 15 * 60 * 1000,
    maxProd: 600,
    maxDev: 5000,
    message: 'Too many API requests from this IP. Please try again later.'
});

const HONEYPOT_PATHS = [
    '/wp-admin', '/wp-login', '/phpmyadmin', '/pma', '/admin.php',
    '/.env', '/.git', '/.aws', '/config.json', '/id_rsa', '/web.config',
    '/eval-stdin.php', '/solr', '/actuator'
];

function honeypotAndSystemFileGuard(req, res, next) {
    const reqPath = String(req.path || '').toLowerCase();
    const ip = extractClientIp(req);

    if (HONEYPOT_PATHS.some((trap) => reqPath.includes(trap))) {
        logActivity('HONEYPOT INTERCEPT', `Blocked probe "${req.path}"`, { ip });
        return res.status(403).json({ error: '403 Forbidden: Unauthorized probe blocked.' });
    }

    if (
        reqPath.includes('.env') ||
        reqPath.includes('.git') ||
        reqPath.endsWith('.db') ||
        reqPath.endsWith('.sqlite') ||
        reqPath.endsWith('.log') ||
        reqPath.endsWith('.key') ||
        reqPath.endsWith('.pem') ||
        reqPath.includes('node_modules') ||
        reqPath.includes('package.json') ||
        reqPath.includes('package-lock.json') ||
        reqPath.startsWith('/backend')
    ) {
        return res.status(403).json({ error: '403 Forbidden: Access to restricted system files is prohibited.' });
    }

    if (reqPath === '/uploads' || reqPath === '/uploads/') {
        return res.status(403).json({ error: '403 Forbidden: Directory listing disabled.' });
    }

    return next();
}

module.exports = {
    extractClientIp,
    adminLoginLimiter,
    attendanceLoginLimiter,
    otpRequestLimiter,
    otpVerifyLimiter,
    registrationLimiter,
    portalLoginLimiter,
    portalRequestLimiter,
    qrRateLimiter,
    apiGeneralLimiter,
    honeypotAndSystemFileGuard
};
