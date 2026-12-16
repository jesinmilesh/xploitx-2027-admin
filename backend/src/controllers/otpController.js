'use strict';

const crypto = require('crypto');
const { isEmailConfigured, isSmsConfigured } = require('../config/env');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { isValidEmail, isValidPhone, normalizePhoneDigits } = require('../../../shared/validators');
const { generateCaptchaChallenge } = require('../security/captcha');
const {
    sendEmailOtpChallenge,
    verifyEmailOtp,
    sendPhoneOtpChallenge,
    verifyPhoneOtp,
    createEmailVerificationToken,
    createPhoneVerificationToken
} = require('../services/otpService');
const {
    otpEmailSchema,
    verifyEmailOtpSchema,
    otpPhoneSchema,
    verifyPhoneOtpSchema
} = require('../validators/schemas');
const { findRegistrationByEmail, findRegistrationByPhone } = require('../services/dataAccess');
const { logActivity } = require('../utils/logger');

async function checkEmailAvailability(req, res) {
    if (!isDbMongo() && !getSqliteDb()) {
        return res.status(503).json({ error: 'Database service unavailable.' });
    }
    const rawEmail = String((req.query && req.query.email) || '').trim().toLowerCase();
    if (!isValidEmail(rawEmail)) {
        return res.status(400).json({ error: 'Please provide a valid email address.' });
    }
    const existing = await findRegistrationByEmail(rawEmail);
    return res.json({
        registered: Boolean(existing),
        exists: Boolean(existing),
        available: !existing
    });
}

async function checkPhoneAvailability(req, res) {
    if (!isDbMongo() && !getSqliteDb()) {
        return res.status(503).json({ error: 'Database service unavailable.' });
    }
    const rawPhone = String((req.query && req.query.phone) || '').trim();
    if (!isValidPhone(rawPhone, 'India')) {
        return res.status(400).json({ error: 'Please provide a valid 10-digit mobile number.' });
    }
    const existing = await findRegistrationByPhone(rawPhone);
    return res.json({
        registered: Boolean(existing),
        exists: Boolean(existing),
        available: !existing
    });
}

async function sendVerificationOtp(req, res) {
    if (!isDbMongo() && !getSqliteDb()) {
        return res.status(503).json({ error: 'Database service unavailable.' });
    }
    if (!isEmailConfigured()) {
        return res.status(503).json({
            error: 'Email delivery service is not configured on the server. Unable to dispatch OTP.'
        });
    }

    const parsed = otpEmailSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    const { email, purpose } = parsed.data;

    if (purpose === 'registration') {
        const existing = await findRegistrationByEmail(email);
        if (existing) {
            // Anti-enumeration uniform timing & generic response without leaking existing team membership
            await new Promise((r) => setTimeout(r, 120 + crypto.randomInt(0, 80)));
            return res.json({
                success: true,
                message: 'If this email is eligible for a new registration, a verification code has been dispatched.'
            });
        }
    }

    const dispatchRes = await sendEmailOtpChallenge({
        email,
        purpose,
        title: purpose === 'portal_login' ? 'Team Portal Sign-In' : 'Email Verification'
    });

    if (!dispatchRes.success) {
        await logActivity('OTP DISPATCH FAILED', `Failed to dispatch ${purpose} OTP to "${email}": ${dispatchRes.error}`, {
            actor: email,
            actorRole: 'system',
            ip: req.ip
        });
        return res.status(dispatchRes.statusCode || 502).json({
            error: dispatchRes.error,
            cooldownRemaining: dispatchRes.cooldownRemaining || 0
        });
    }

    await logActivity('OTP SENT', `Verification OTP (${purpose}) dispatched to "${email}"`, {
        actor: email,
        actorRole: 'system',
        ip: req.ip
    });

    return res.json({
        success: true,
        message: 'Verification OTP dispatched to your email address.',
        expiresInMinutes: dispatchRes.expiresInMinutes
    });
}

async function verifyEmailOtpHandler(req, res) {
    if (!isDbMongo() && !getSqliteDb()) {
        return res.status(503).json({ error: 'Database service unavailable.' });
    }

    const parsed = verifyEmailOtpSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    const { email, otp, purpose } = parsed.data;
    const result = await verifyEmailOtp({ email, inputOtp: otp, purpose });
    if (!result.success) {
        await logActivity('OTP FAILED', `Failed ${purpose} OTP verification for "${email}": ${result.error}`, {
            actor: email,
            actorRole: 'system',
            ip: req.ip
        });
        return res.status(400).json({ error: result.error });
    }

    await logActivity('OTP VERIFIED', `Email "${email}" verified via ${purpose} OTP`, {
        actor: email,
        actorRole: 'system',
        ip: req.ip
    });

    const emailVerificationToken = createEmailVerificationToken(email);
    return res.json({
        success: true,
        verified: true,
        email,
        emailVerificationToken,
        message: 'Email address verified successfully.'
    });
}

async function sendPhoneOtpHandler(req, res) {
    if (!isDbMongo() && !getSqliteDb()) {
        return res.status(503).json({ error: 'Database service unavailable.' });
    }
    if (!isSmsConfigured()) {
        return res.status(503).json({
            phoneOtpEnabled: false,
            error: 'SMS gateway is not configured on this server. Phone OTP cannot be dispatched.'
        });
    }

    const parsed = otpPhoneSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    const cleanPhone = normalizePhoneDigits(parsed.data.phone);
    const existing = await findRegistrationByPhone(cleanPhone);
    if (existing) {
        await new Promise((r) => setTimeout(r, 120 + crypto.randomInt(0, 80)));
        return res.json({
            success: true,
            message: 'If this mobile number is eligible, a verification OTP has been dispatched.'
        });
    }

    const dispatchRes = await sendPhoneOtpChallenge({ phone: cleanPhone, purpose: parsed.data.purpose });
    if (!dispatchRes.success) {
        await logActivity('OTP DISPATCH FAILED', `Failed to dispatch ${purpose} OTP to "${email}": ${dispatchRes.error}`, {
            actor: email,
            actorRole: 'system',
            ip: req.ip
        });
        return res.status(dispatchRes.statusCode || 502).json({
            error: dispatchRes.error,
            cooldownRemaining: dispatchRes.cooldownRemaining || 0
        });
    }

    await logActivity('OTP SENT', `Verification OTP (${purpose}) dispatched to "${email}"`, {
        actor: email,
        actorRole: 'system',
        ip: req.ip
    });

    return res.json({
        success: true,
        message: 'Verification OTP sent via SMS.',
        expiresInMinutes: dispatchRes.expiresInMinutes
    });
}

async function verifyPhoneOtpHandler(req, res) {
    if (!isDbMongo() && !getSqliteDb()) {
        return res.status(503).json({ error: 'Database service unavailable.' });
    }
    if (!isSmsConfigured()) {
        return res.status(503).json({
            phoneOtpEnabled: false,
            error: 'SMS gateway is not configured on this server.'
        });
    }

    const parsed = verifyPhoneOtpSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    const cleanPhone = normalizePhoneDigits(parsed.data.phone);
    const result = await verifyPhoneOtp({ phone: cleanPhone, inputOtp: parsed.data.otp, purpose: 'registration' });
    if (!result.success) {
        return res.status(400).json({ error: result.error });
    }

    const phoneVerificationToken = createPhoneVerificationToken(cleanPhone);
    return res.json({
        success: true,
        verified: true,
        phone: cleanPhone,
        phoneVerificationToken,
        message: 'Mobile number verified successfully.'
    });
}

function getCaptchaChallenge(req, res) {
    const challenge = generateCaptchaChallenge();
    return res.json(challenge);
}

module.exports = {
    checkEmailAvailability,
    checkPhoneAvailability,
    sendVerificationOtp,
    verifyEmailOtpHandler,
    sendPhoneOtpHandler,
    verifyPhoneOtpHandler,
    getCaptchaChallenge
};
