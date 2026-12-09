'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadEnvFiles } = require('../../../config/runtime');
const { EVENT_INFO, ROLES } = require('../../../shared/constants');

loadEnvFiles();

if (!global.__xploitxRuntimeSecrets) {
    global.__xploitxRuntimeSecrets = {
        jwt: crypto.randomBytes(32).toString('hex'),
        otp: crypto.randomBytes(32).toString('hex'),
        captcha: crypto.randomBytes(32).toString('hex'),
        messageKey: crypto.randomBytes(32).toString('hex')
    };
}

function isProduction() {
    return process.env.NODE_ENV === 'production' || process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);
}

function isServerless() {
    return process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV) || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
}

function getAppUrl(req = null) {
    const configured = (process.env.APP_URL || process.env.FRONTEND_URL || '').trim();
    if (configured) {
        return configured.replace(/\/+$/, '');
    }
    if (req && req.headers && req.headers.host) {
        const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
        return `${proto}://${req.headers.host}`.replace(/\/+$/, '');
    }
    return EVENT_INFO.DEFAULT_APP_URL;
}

function getMongoUri() {
    return (process.env.MONGODB_URI || '').trim();
}

function getSqlitePath() {
    const explicit = (process.env.SQLITE_DB_PATH || '').trim();
    if (explicit) return path.resolve(explicit);
    const dataPath = path.resolve(__dirname, '../../data/hackathon.db');
    const legacyPath = path.resolve(__dirname, '../../hackathon.db');
    if (fs.existsSync(dataPath)) return dataPath;
    if (fs.existsSync(legacyPath)) return legacyPath;
    return dataPath;
}

function getJwtSecret() {
    const val = (process.env.JWT_SECRET || '').trim();
    if (val) return val;
    if (isProduction()) {
        console.error('[SECURITY CONFIG] JWT_SECRET is missing in production; using ephemeral per-instance key (sessions will not persist across instances).');
    }
    return global.__xploitxRuntimeSecrets.jwt;
}

function getOtpSalt() {
    const val = (process.env.OTP_SALT || '').trim();
    if (val) return val;
    return process.env.JWT_SECRET ? `${process.env.JWT_SECRET.trim()}:otp` : global.__xploitxRuntimeSecrets.otp;
}

function getCaptchaSecret() {
    const val = (process.env.CAPTCHA_SECRET || '').trim();
    if (val) return val;
    return process.env.JWT_SECRET ? `${process.env.JWT_SECRET.trim()}:captcha` : global.__xploitxRuntimeSecrets.captcha;
}

function getMessageEncryptionKey() {
    const val = (process.env.MESSAGE_ENCRYPTION_KEY || '').trim();
    if (val) return val;
    return process.env.JWT_SECRET ? `${process.env.JWT_SECRET.trim()}:msg` : global.__xploitxRuntimeSecrets.messageKey;
}

function getApiKey() {
    return (process.env.API_KEY || process.env.XPLOITX_API_KEY || '').trim();
}

function normalizeOriginValue(raw) {
    const val = String(raw || '').trim();
    if (!val) return '';
    const candidate = /^https?:\/\//i.test(val) ? val : `https://${val}`;
    try {
        return new URL(candidate).origin.toLowerCase();
    } catch {
        return val.replace(/\/+$/, '').toLowerCase();
    }
}

function getAllowedOrigins() {
    const defaults = [
        'https://xploitx-2027-sepia.vercel.app',
        'https://xploitxctf.me',
        'https://www.xploitxctf.me',
        process.env.FRONTEND_URL,
        process.env.APP_URL,
        process.env.VERCEL_URL,
        process.env.VERCEL_BRANCH_URL,
        process.env.VERCEL_PROJECT_PRODUCTION_URL
    ].filter(Boolean);

    const extra = (process.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

    return Array.from(new Set([...defaults, ...extra].map(normalizeOriginValue).filter(Boolean)));
}

function getPrivateUploadDir() {
    const configured = (process.env.PRIVATE_UPLOAD_DIR || '').trim();
    if (configured) return path.resolve(configured);
    if (isServerless()) {
        return path.join(os.tmpdir(), 'xploitx_private_uploads');
    }
    return path.resolve(__dirname, '../../private_uploads');
}

function getMaxProofBytes() {
    const parsed = parseInt(process.env.MAX_PROOF_UPLOAD_BYTES || '', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 5 * 1024 * 1024;
}

function isEmailConfigured() {
    return Boolean(
        (process.env.BREVO_API_KEY || '').trim() ||
        (process.env.RESEND_API_KEY || '').trim() ||
        (process.env.SENDGRID_API_KEY || '').trim() ||
        (process.env.SMTP_HOST || '').trim() ||
        ((process.env.EMAIL_USER || '').trim() && (process.env.EMAIL_PASS || '').trim())
    );
}

function isSmsConfigured() {
    return Boolean(
        (process.env.MSG91_AUTH_KEY || '').trim() ||
        (process.env.FAST2SMS_API_KEY || '').trim() ||
        ((process.env.TWILIO_ACCOUNT_SID || '').trim() && (process.env.TWILIO_AUTH_TOKEN || '').trim() && (process.env.TWILIO_FROM_NUMBER || process.env.TWILIO_PHONE_NUMBER || process.env.TWILIO_FROM || '').trim())
    );
}

function isDestructiveAllowed() {
    return process.env.ALLOW_DESTRUCTIVE_PRODUCTION_OPERATIONS === 'CONFIRMED_AND_APPROVED';
}

function checkProductionSafety(operationName, isDestructive = false) {
    if (isProduction() && isDestructive && !isDestructiveAllowed()) {
        const msg = `[SECURITY GUARD] Destructive operation "${operationName}" blocked in production without ALLOW_DESTRUCTIVE_PRODUCTION_OPERATIONS="CONFIRMED_AND_APPROVED".`;
        console.error(msg);
        throw new Error(msg);
    }
}

function parseBootstrapCredential(rawValue) {
    const val = String(rawValue || '').trim();
    if (!val) return { passwordHash: null, password: null };
    if (/^\$2[aby]\$\d{2}\$/.test(val)) {
        return { passwordHash: val, password: null };
    }
    return { passwordHash: null, password: val };
}

function getBootstrapOperators() {
    const operators = [];
    const seenUsernames = new Set();

    function pushOperator(entry) {
        if (!entry || !entry.username) return;
        const key = String(entry.username).trim().toLowerCase();
        if (!key || seenUsernames.has(key)) return;
        if (!entry.passwordHash && !entry.password) return;
        seenUsernames.add(key);
        operators.push({
            ...entry,
            username: String(entry.username).trim()
        });
    }

    const rawJson = (process.env.ADMIN_BOOTSTRAP_USERS_JSON || '').trim();
    if (rawJson) {
        try {
            const parsed = JSON.parse(rawJson);
            if (Array.isArray(parsed)) {
                for (const item of parsed) {
                    if (!item || !item.username) continue;
                    pushOperator({
                        username: String(item.username).trim(),
                        role: item.role || ROLES.ADMIN,
                        passwordHash: item.passwordHash ? String(item.passwordHash).trim() : null,
                        password: item.password ? String(item.password) : null,
                        email: item.email ? String(item.email).trim().toLowerCase() : null,
                        mfaEnabled: Boolean(item.mfaEnabled),
                        mfaSecret: item.mfaSecret ? String(item.mfaSecret).trim() : null
                    });
                }
            }
        } catch (err) {
            console.error('[CONFIG ERROR] Invalid ADMIN_BOOTSTRAP_USERS_JSON:', err.message);
        }
    }

    const adminUser = (process.env.ADMIN_USERNAME || '').trim();
    const adminHash = (process.env.ADMIN_PASSWORD_HASH || '').trim();
    const adminPass = (process.env.ADMIN_PASSWORD || '').trim();
    if (adminUser && (adminHash || adminPass)) {
        pushOperator({
            username: adminUser,
            role: ROLES.SUPER_ADMIN,
            passwordHash: adminHash || null,
            password: adminPass || null,
            email: (process.env.ADMIN_EMAIL || '').trim().toLowerCase() || null,
            mfaEnabled: process.env.ADMIN_MFA_REQUIRED === 'true' || Boolean((process.env.ADMIN_MFA_TOTP_SECRET || '').trim()),
            mfaSecret: (process.env.ADMIN_MFA_TOTP_SECRET || '').trim() || null
        });
    }

    // Legacy / owner-supplied per-operator credentials (bcrypt hashes or passwords hashed at startup)
    const namedAdminMappings = [
        { envKey: 'ADMIN_PASS_ADMINISTRATOR', username: 'Administrator', role: ROLES.SUPER_ADMIN },
        { envKey: 'ADMIN_PASS_JESIN', username: 'Jesin Milesh', role: ROLES.ADMIN },
        { envKey: 'ADMIN_PASS_ASHISH', username: 'Ashish', role: ROLES.ADMIN },
        { envKey: 'ADMIN_PASS_DIRECTOR', username: 'Director', role: ROLES.ADMIN },
        { envKey: 'ADMIN_PASS_HODCYBERSEC', username: 'HODCyberSec', role: ROLES.ADMIN },
        { envKey: 'ADMIN_PASS_MADHU', username: 'Madhu', role: ROLES.ADMIN },
        { envKey: 'ADMIN_PASS_JESHWANTH', username: 'Jeshwanth', role: ROLES.ADMIN }
    ];
    for (const mapping of namedAdminMappings) {
        const creds = parseBootstrapCredential(process.env[mapping.envKey]);
        if (creds.passwordHash || creds.password) {
            pushOperator({
                username: mapping.username,
                role: mapping.role,
                passwordHash: creds.passwordHash,
                password: creds.password,
                email: null,
                mfaEnabled: process.env.ADMIN_MFA_REQUIRED === 'true' || Boolean((process.env.ADMIN_MFA_TOTP_SECRET || '').trim()),
                mfaSecret: (process.env.ADMIN_MFA_TOTP_SECRET || '').trim() || null
            });
        }
    }

    const attHash = (process.env.ATTENDANCE_PASSWORD_HASH || '').trim();
    const attPassRaw = (process.env.ATTENDANCE_SECURITY_KEY || process.env.ATTENDANCE_KEY || '').trim();
    const attUser = (process.env.ATTENDANCE_USERNAME || (attHash || attPassRaw ? 'attendance' : '')).trim();
    const attParsed = attHash ? { passwordHash: attHash, password: null } : parseBootstrapCredential(attPassRaw);
    if (attUser && (attParsed.passwordHash || attParsed.password)) {
        pushOperator({
            username: attUser,
            role: ROLES.ATTENDANCE_MANAGER,
            passwordHash: attParsed.passwordHash,
            password: attParsed.password,
            email: null,
            mfaEnabled: false,
            mfaSecret: null
        });
    }

    return operators;
}

module.exports = {
    isProduction,
    isServerless,
    getAppUrl,
    getMongoUri,
    getSqlitePath,
    getJwtSecret,
    getOtpSalt,
    getCaptchaSecret,
    getMessageEncryptionKey,
    getApiKey,
    normalizeOriginValue,
    getAllowedOrigins,
    getPrivateUploadDir,
    getMaxProofBytes,
    isEmailConfigured,
    isSmsConfigured,
    isDestructiveAllowed,
    checkProductionSafety,
    getBootstrapOperators
};
