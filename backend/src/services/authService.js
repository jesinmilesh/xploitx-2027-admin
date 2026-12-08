'use strict';

const bcrypt = require('bcrypt');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { AdminUser } = require('../models/mongooseModels');
const { normalizeRole } = require('../security/rbac');
const { signSessionToken, verifySessionToken, revokeSessionToken } = require('../security/secrets');
const { verifyTotpToken } = require('../security/mfa');
const { sendEmailOtpChallenge, verifyEmailOtp } = require('./otpService');
const { logActivity } = require('../utils/logger');

const MAX_FAILED_LOGINS = 5;
const LOCK_DURATION_MS = 15 * 60 * 1000;
const DUMMY_BCRYPT_HASH = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

async function findAdminOperator(username) {
    const cleanLower = String(username || '').trim().toLowerCase();
    if (!cleanLower) return null;

    if (isDbMongo()) {
        const doc = await AdminUser.findOne({ username_lower: cleanLower }).lean();
        return doc ? { ...doc, id: String(doc._id) } : null;
    }

    const db = getSqliteDb();
    if (db) {
        const row = await db.get('SELECT * FROM admin_users WHERE username_lower = ?', [cleanLower]);
        return row ? { ...row, id: String(row.id), mfa_enabled: Boolean(row.mfa_enabled), is_active: Boolean(row.is_active) } : null;
    }
    return null;
}

async function recordFailedLoginAttempt(operator) {
    if (!operator) return;
    const nextFailed = (operator.failed_attempts || 0) + 1;
    const lockUntil = nextFailed >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCK_DURATION_MS) : null;

    if (isDbMongo()) {
        await AdminUser.updateOne(
            { _id: operator._id || operator.id },
            { $set: { failed_attempts: nextFailed, locked_until: lockUntil } }
        );
    }
    const db = getSqliteDb();
    if (db) {
        await db.run(
            'UPDATE admin_users SET failed_attempts = ?, locked_until = ? WHERE username_lower = ?',
            [nextFailed, lockUntil ? lockUntil.toISOString() : null, operator.username_lower]
        );
    }
}

async function resetLoginFailures(operator) {
    if (!operator) return;
    if (isDbMongo()) {
        await AdminUser.updateOne(
            { _id: operator._id || operator.id },
            { $set: { failed_attempts: 0, locked_until: null, last_login_at: new Date() } }
        );
    }
    const db = getSqliteDb();
    if (db) {
        await db.run(
            `UPDATE admin_users SET failed_attempts = 0, locked_until = NULL, last_login_at = datetime('now') WHERE username_lower = ?`,
            [operator.username_lower]
        );
    }
}

async function authenticateOperator({ username, password, totpCode = '', ip = '', requiredScope = 'admin' }) {
    const op = await findAdminOperator(username);
    if (!op || !op.is_active) {
        await bcrypt.compare(password, DUMMY_BCRYPT_HASH);
        await logActivity('OPERATOR LOGIN FAILED', `Unknown or inactive username "${username}"`, { actor: username, ip });
        return { success: false, statusCode: 401, error: 'Invalid credentials.' };
    }

    if (op.locked_until && new Date(op.locked_until) > new Date()) {
        return {
            success: false,
            statusCode: 429,
            error: 'Account temporarily locked due to repeated failed login attempts. Try again in 15 minutes.'
        };
    }

    const passwordMatch = await bcrypt.compare(password, op.password_hash);
    if (!passwordMatch) {
        await recordFailedLoginAttempt(op);
        await logActivity('OPERATOR LOGIN FAILED', `Invalid password for "${op.username}"`, { actor: op.username, ip });
        return { success: false, statusCode: 401, error: 'Invalid credentials.' };
    }

    const normalizedRole = normalizeRole(op.role);
    if (requiredScope === 'admin' && normalizedRole === 'attendance_manager') {
        return {
            success: false,
            statusCode: 403,
            error: 'Forbidden: Attendance accounts cannot access the Administrative Overwatch Console.'
        };
    }

    const requireMfa = Boolean(op.mfa_enabled) || (requiredScope === 'admin' && process.env.ADMIN_MFA_REQUIRED === 'true');
    if (requireMfa && requiredScope === 'admin') {
        // Check inline TOTP code if provided cleanly
        if (totpCode && op.mfa_secret && verifyTotpToken(op.mfa_secret, totpCode)) {
            await resetLoginFailures(op);
            const token = signSessionToken({
                username: op.username,
                role: normalizedRole,
                scope: 'admin',
                mfaVerified: true
            }, process.env.ADMIN_SESSION_TTL || '2h');
            await logActivity('ADMIN LOGIN', `Operative "${op.username}" (${normalizedRole}) authenticated with MFA`, { actor: op.username, actorRole: normalizedRole, ip });
            return { success: true, token, user: op.username, role: normalizedRole };
        }

        // Issue short-lived MFA challenge token
        let mfaMethod = 'totp';
        if (!op.mfa_secret && op.email) {
            const emailRes = await sendEmailOtpChallenge({
                email: op.email,
                purpose: 'admin_mfa',
                title: 'Administrator MFA Verification'
            });
            if (!emailRes.success) {
                return {
                    success: false,
                    statusCode: 503,
                    error: 'MFA required, but neither TOTP secret nor email transport is configured for this account.'
                };
            }
            mfaMethod = 'email_otp';
        } else if (!op.mfa_secret && !op.email) {
            return {
                success: false,
                statusCode: 503,
                error: 'MFA required, but administrator account has no TOTP secret or verified email configured.'
            };
        }

        const challengeToken = signSessionToken({
            type: 'admin_mfa_challenge',
            username: op.username,
            role: normalizedRole,
            mfaMethod
        }, '10m');

        return {
            success: false,
            mfaRequired: true,
            statusCode: 202,
            mfaMethod,
            challengeToken,
            message: mfaMethod === 'totp'
                ? 'Enter the 6-digit authenticator code to complete sign-in.'
                : 'A 6-digit verification code has been emailed to your registered operator address.'
        };
    }

    await resetLoginFailures(op);
    const scope = normalizedRole === 'attendance_manager' || requiredScope === 'attendance' ? 'attendance' : 'admin';
    const ttl = scope === 'attendance'
        ? (process.env.ATTENDANCE_SESSION_TTL || '2h')
        : (process.env.ADMIN_SESSION_TTL || '2h');

    const token = signSessionToken({
        username: op.username,
        role: normalizedRole,
        scope,
        mfaVerified: false
    }, ttl);

    await logActivity(`${scope.toUpperCase()} LOGIN`, `Operative "${op.username}" (${normalizedRole}) authenticated`, {
        actor: op.username,
        actorRole: normalizedRole,
        ip
    });

    return {
        success: true,
        token,
        user: op.username,
        role: normalizedRole,
        scope
    };
}

async function verifyAdminMfaChallenge({ challengeToken, code, ip = '' }) {
    let decoded;
    try {
        decoded = verifySessionToken(challengeToken);
    } catch {
        return { success: false, statusCode: 401, error: 'MFA challenge expired or invalid. Please sign in again.' };
    }

    if (!decoded || decoded.type !== 'admin_mfa_challenge' || !decoded.username) {
        return { success: false, statusCode: 401, error: 'Invalid MFA challenge payload.' };
    }

    const op = await findAdminOperator(decoded.username);
    if (!op || !op.is_active) {
        return { success: false, statusCode: 401, error: 'Operator account unavailable.' };
    }

    let valid = false;
    if (decoded.mfaMethod === 'totp' && op.mfa_secret) {
        valid = verifyTotpToken(op.mfa_secret, code);
    } else if (decoded.mfaMethod === 'email_otp' && op.email) {
        const res = await verifyEmailOtp({ email: op.email, inputOtp: code, purpose: 'admin_mfa' });
        valid = res.success;
    }

    if (!valid) {
        await logActivity('ADMIN MFA FAILED', `Invalid MFA code for "${op.username}"`, { actor: op.username, ip });
        return { success: false, statusCode: 401, error: 'Invalid 6-digit MFA code.' };
    }

    await revokeSessionToken(challengeToken);
    await resetLoginFailures(op);

    const normalizedRole = normalizeRole(op.role);
    const token = signSessionToken({
        username: op.username,
        role: normalizedRole,
        scope: 'admin',
        mfaVerified: true
    }, process.env.ADMIN_SESSION_TTL || '2h');

    await logActivity('ADMIN LOGIN', `Operative "${op.username}" completed MFA verification`, {
        actor: op.username,
        actorRole: normalizedRole,
        ip
    });

    return { success: true, token, user: op.username, role: normalizedRole };
}

module.exports = {
    findAdminOperator,
    authenticateOperator,
    verifyAdminMfaChallenge
};
