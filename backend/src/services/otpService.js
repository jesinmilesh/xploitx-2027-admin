'use strict';

const { isDbMongo, getSqliteDb } = require('../config/database');
const { Otp, PhoneOtp } = require('../models/mongooseModels');
const { hashOtp, generateSecureOtp, timingSafeEqualHex } = require('../security/crypto');
const { signSessionToken, verifySessionToken } = require('../security/secrets');
const { getEmailHeaderHtml, getEmailFooterHtml, wrapEmailHtml, sendEmail } = require('./emailService');
const { sendSMS } = require('./smsService');

const OTP_DURATION_MINUTES = 10;
const RESEND_COOLDOWN_SECONDS = 30;
const MAX_OTP_ATTEMPTS = 5;

const fallbackEmailOtps = new Map();
const fallbackPhoneOtps = new Map();

function buildOtpKey(identifier, purpose) {
    return `${String(purpose || 'registration').toLowerCase()}:${String(identifier || '').trim().toLowerCase()}`;
}

async function checkEmailCooldown(email, purpose = 'registration') {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const now = Date.now();
    let record = null;

    if (isDbMongo()) {
        record = await Otp.findOne({ email: cleanEmail, purpose }).lean();
    } else {
        const db = getSqliteDb();
        if (db) {
            record = await db.get('SELECT * FROM otps WHERE email = ? AND purpose = ?', [cleanEmail, purpose]);
        } else if (fallbackEmailOtps.has(buildOtpKey(cleanEmail, purpose))) {
            record = fallbackEmailOtps.get(buildOtpKey(cleanEmail, purpose));
        }
    }

    if (record && (record.last_sent_at || record.created_at)) {
        const sentMs = new Date(record.last_sent_at || record.created_at).getTime();
        const elapsed = Math.floor((now - sentMs) / 1000);
        if (elapsed < RESEND_COOLDOWN_SECONDS) {
            return { allowed: false, cooldownRemaining: RESEND_COOLDOWN_SECONDS - elapsed };
        }
    }
    return { allowed: true, cooldownRemaining: 0 };
}

async function saveEmailOtp({ email, otp, purpose = 'registration', durationMinutes = OTP_DURATION_MINUTES }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const expiresAt = new Date(Date.now() + durationMinutes * 60 * 1000);
    const now = new Date();
    const otpHashed = hashOtp(cleanEmail, otp, purpose);

    if (isDbMongo()) {
        await Otp.deleteMany({ email: cleanEmail, purpose });
        await Otp.create({
            email: cleanEmail,
            purpose,
            otp: otpHashed,
            expires_at: expiresAt,
            attempts: 0,
            last_sent_at: now,
            created_at: now
        });
        return;
    }

    const db = getSqliteDb();
    if (db) {
        await db.run('DELETE FROM otps WHERE email = ? AND purpose = ?', [cleanEmail, purpose]);
        await db.run(
            `INSERT INTO otps (email, purpose, otp, expires_at, attempts, last_sent_at, created_at)
             VALUES (?, ?, ?, ?, 0, ?, ?)`,
            [cleanEmail, purpose, otpHashed, expiresAt.toISOString(), now.toISOString(), now.toISOString()]
        );
        return;
    }

    fallbackEmailOtps.set(buildOtpKey(cleanEmail, purpose), {
        email: cleanEmail,
        purpose,
        otp: otpHashed,
        expires_at: expiresAt,
        attempts: 0,
        last_sent_at: now,
        created_at: now
    });
}

async function deleteEmailOtp(email, purpose = 'registration') {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (isDbMongo()) {
        await Otp.deleteMany({ email: cleanEmail, purpose });
    }
    const db = getSqliteDb();
    if (db) {
        await db.run('DELETE FROM otps WHERE email = ? AND purpose = ?', [cleanEmail, purpose]);
    }
    fallbackEmailOtps.delete(buildOtpKey(cleanEmail, purpose));
}

async function incrementEmailAttempts(email, purpose, attempts) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (isDbMongo()) {
        await Otp.updateOne({ email: cleanEmail, purpose }, { $set: { attempts } });
    } else {
        const db = getSqliteDb();
        if (db) {
            await db.run('UPDATE otps SET attempts = ? WHERE email = ? AND purpose = ?', [attempts, cleanEmail, purpose]);
        } else {
            const key = buildOtpKey(cleanEmail, purpose);
            if (fallbackEmailOtps.has(key)) fallbackEmailOtps.get(key).attempts = attempts;
        }
    }
}

async function verifyEmailOtp({ email, inputOtp, purpose = 'registration' }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanInput = String(inputOtp || '').trim();
    let record = null;

    if (isDbMongo()) {
        record = await Otp.findOne({ email: cleanEmail, purpose }).lean();
    } else {
        const db = getSqliteDb();
        if (db) {
            record = await db.get('SELECT * FROM otps WHERE email = ? AND purpose = ?', [cleanEmail, purpose]);
        } else if (fallbackEmailOtps.has(buildOtpKey(cleanEmail, purpose))) {
            record = fallbackEmailOtps.get(buildOtpKey(cleanEmail, purpose));
        }
    }

    if (!record) {
        return { success: false, error: 'Verification code invalid or expired. Please request a new OTP.' };
    }

    if (new Date() > new Date(record.expires_at)) {
        await deleteEmailOtp(cleanEmail, purpose);
        return { success: false, error: 'OTP has expired. Please request a new verification code.' };
    }

    const currentAttempts = record.attempts || 0;
    if (currentAttempts >= MAX_OTP_ATTEMPTS) {
        await deleteEmailOtp(cleanEmail, purpose);
        return { success: false, error: 'Too many failed verification attempts. Please request a new OTP.' };
    }

    const expectedHash = String(record.otp || '').trim();
    const candidateHash = hashOtp(cleanEmail, cleanInput, purpose);
    const isMatch = timingSafeEqualHex(candidateHash, expectedHash);

    if (isMatch) {
        await deleteEmailOtp(cleanEmail, purpose);
        return { success: true };
    }

    const nextAttempts = currentAttempts + 1;
    if (nextAttempts >= MAX_OTP_ATTEMPTS) {
        await deleteEmailOtp(cleanEmail, purpose);
        return { success: false, error: 'Too many failed verification attempts. Verification code invalidated.' };
    }
    await incrementEmailAttempts(cleanEmail, purpose, nextAttempts);
    return { success: false, error: `Invalid OTP code. ${MAX_OTP_ATTEMPTS - nextAttempts} attempt(s) remaining.` };
}

async function sendEmailOtpChallenge({ email, purpose = 'registration', title = 'Identity Verification' }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cooldown = await checkEmailCooldown(cleanEmail, purpose);
    if (!cooldown.allowed) {
        return {
            success: false,
            statusCode: 429,
            error: `Please wait ${cooldown.cooldownRemaining}s before requesting another verification code.`,
            cooldownRemaining: cooldown.cooldownRemaining
        };
    }

    const otp = generateSecureOtp();
    await saveEmailOtp({ email: cleanEmail, otp, purpose });

    const htmlBody = wrapEmailHtml(`
        ${getEmailHeaderHtml('IDENTITY VERIFICATION')}
        <div style="background:#0f172a; border:1px solid #1e293b; border-radius:10px; padding:24px; color:#e2e8f0;">
            <h2 style="margin:0 0 12px 0; color:#00ff66; font-size:20px;">${title}</h2>
            <p style="margin:0 0 16px 0; line-height:1.6;">Use the following single-use verification code to verify your email address for XPLOITX 2027. This code expires in ${OTP_DURATION_MINUTES} minutes.</p>
            <div style="background:#020617; border:1px solid #00ff66; border-radius:8px; padding:16px; text-align:center; font-size:30px; font-weight:800; letter-spacing:8px; color:#00ff66; font-family:monospace;">
                ${otp}
            </div>
            <p style="margin:16px 0 0 0; font-size:12px; color:#94a3b8;">If you did not initiate this request, you may safely ignore this email.</p>
        </div>
        ${getEmailFooterHtml(false)}
    `, `XPLOITX 2027 - ${title}`);

    const result = await sendEmail({
        to: cleanEmail,
        subject: `XPLOITX 2027 - ${title} Code`,
        text: `Your XPLOITX 2027 ${title} OTP is ${otp}. Valid for ${OTP_DURATION_MINUTES} minutes.`,
        html: htmlBody
    });

    if (!result.success) {
        await deleteEmailOtp(cleanEmail, purpose);
        return {
            success: false,
            statusCode: result.configured === false ? 503 : 502,
            configured: result.configured,
            error: result.error || 'Failed to dispatch verification email.'
        };
    }

    return {
        success: true,
        provider: result.provider,
        expiresInMinutes: OTP_DURATION_MINUTES
    };
}

async function checkPhoneCooldown(phone, purpose = 'registration') {
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    const now = Date.now();
    let record = null;

    if (isDbMongo()) {
        record = await PhoneOtp.findOne({ phone: cleanPhone, purpose }).lean();
    } else {
        const db = getSqliteDb();
        if (db) {
            record = await db.get('SELECT * FROM phone_otps WHERE phone = ? AND purpose = ?', [cleanPhone, purpose]);
        } else if (fallbackPhoneOtps.has(buildOtpKey(cleanPhone, purpose))) {
            record = fallbackPhoneOtps.get(buildOtpKey(cleanPhone, purpose));
        }
    }

    if (record && (record.last_sent_at || record.created_at)) {
        const sentMs = new Date(record.last_sent_at || record.created_at).getTime();
        const elapsed = Math.floor((now - sentMs) / 1000);
        if (elapsed < RESEND_COOLDOWN_SECONDS) {
            return { allowed: false, cooldownRemaining: RESEND_COOLDOWN_SECONDS - elapsed };
        }
    }
    return { allowed: true, cooldownRemaining: 0 };
}

async function savePhoneOtp({ phone, otp, purpose = 'registration', durationMinutes = OTP_DURATION_MINUTES }) {
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    const expiresAt = new Date(Date.now() + durationMinutes * 60 * 1000);
    const now = new Date();
    const otpHashed = hashOtp(cleanPhone, otp, purpose);

    if (isDbMongo()) {
        await PhoneOtp.deleteMany({ phone: cleanPhone, purpose });
        await PhoneOtp.create({
            phone: cleanPhone,
            purpose,
            otp: otpHashed,
            expires_at: expiresAt,
            attempts: 0,
            last_sent_at: now,
            created_at: now
        });
        return;
    }

    const db = getSqliteDb();
    if (db) {
        await db.run('DELETE FROM phone_otps WHERE phone = ? AND purpose = ?', [cleanPhone, purpose]);
        await db.run(
            `INSERT INTO phone_otps (phone, purpose, otp, expires_at, attempts, last_sent_at, created_at)
             VALUES (?, ?, ?, ?, 0, ?, ?)`,
            [cleanPhone, purpose, otpHashed, expiresAt.toISOString(), now.toISOString(), now.toISOString()]
        );
        return;
    }

    fallbackPhoneOtps.set(buildOtpKey(cleanPhone, purpose), {
        phone: cleanPhone,
        purpose,
        otp: otpHashed,
        expires_at: expiresAt,
        attempts: 0,
        last_sent_at: now,
        created_at: now
    });
}

async function deletePhoneOtp(phone, purpose = 'registration') {
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    if (isDbMongo()) {
        await PhoneOtp.deleteMany({ phone: cleanPhone, purpose });
    }
    const db = getSqliteDb();
    if (db) {
        await db.run('DELETE FROM phone_otps WHERE phone = ? AND purpose = ?', [cleanPhone, purpose]);
    }
    fallbackPhoneOtps.delete(buildOtpKey(cleanPhone, purpose));
}

async function incrementPhoneAttempts(phone, purpose, attempts) {
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    if (isDbMongo()) {
        await PhoneOtp.updateOne({ phone: cleanPhone, purpose }, { $set: { attempts } });
    } else {
        const db = getSqliteDb();
        if (db) {
            await db.run('UPDATE phone_otps SET attempts = ? WHERE phone = ? AND purpose = ?', [attempts, cleanPhone, purpose]);
        } else {
            const key = buildOtpKey(cleanPhone, purpose);
            if (fallbackPhoneOtps.has(key)) fallbackPhoneOtps.get(key).attempts = attempts;
        }
    }
}

async function verifyPhoneOtp({ phone, inputOtp, purpose = 'registration' }) {
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    const cleanInput = String(inputOtp || '').trim();
    let record = null;

    if (isDbMongo()) {
        record = await PhoneOtp.findOne({ phone: cleanPhone, purpose }).lean();
    } else {
        const db = getSqliteDb();
        if (db) {
            record = await db.get('SELECT * FROM phone_otps WHERE phone = ? AND purpose = ?', [cleanPhone, purpose]);
        } else if (fallbackPhoneOtps.has(buildOtpKey(cleanPhone, purpose))) {
            record = fallbackPhoneOtps.get(buildOtpKey(cleanPhone, purpose));
        }
    }

    if (!record) {
        return { success: false, error: 'Phone verification code invalid or expired. Please request a new OTP.' };
    }

    if (new Date() > new Date(record.expires_at)) {
        await deletePhoneOtp(cleanPhone, purpose);
        return { success: false, error: 'Phone OTP has expired. Please request a new verification code.' };
    }

    const currentAttempts = record.attempts || 0;
    if (currentAttempts >= MAX_OTP_ATTEMPTS) {
        await deletePhoneOtp(cleanPhone, purpose);
        return { success: false, error: 'Too many failed verification attempts. Please request a new phone OTP.' };
    }

    const expectedHash = String(record.otp || '').trim();
    const candidateHash = hashOtp(cleanPhone, cleanInput, purpose);
    if (timingSafeEqualHex(candidateHash, expectedHash)) {
        await deletePhoneOtp(cleanPhone, purpose);
        return { success: true };
    }

    const nextAttempts = currentAttempts + 1;
    if (nextAttempts >= MAX_OTP_ATTEMPTS) {
        await deletePhoneOtp(cleanPhone, purpose);
        return { success: false, error: 'Too many failed attempts. Phone OTP invalidated.' };
    }
    await incrementPhoneAttempts(cleanPhone, purpose, nextAttempts);
    return { success: false, error: `Invalid phone OTP code. ${MAX_OTP_ATTEMPTS - nextAttempts} attempt(s) remaining.` };
}

async function sendPhoneOtpChallenge({ phone, purpose = 'registration' }) {
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    const cooldown = await checkPhoneCooldown(cleanPhone, purpose);
    if (!cooldown.allowed) {
        return {
            success: false,
            statusCode: 429,
            error: `Please wait ${cooldown.cooldownRemaining}s before requesting another SMS OTP.`,
            cooldownRemaining: cooldown.cooldownRemaining
        };
    }

    const otp = generateSecureOtp();
    await savePhoneOtp({ phone: cleanPhone, otp, purpose });
    const smsRes = await sendSMS({ to: cleanPhone, otp });

    if (!smsRes.success) {
        await deletePhoneOtp(cleanPhone, purpose);
        return {
            success: false,
            statusCode: smsRes.configured === false ? 503 : 502,
            configured: smsRes.configured,
            error: smsRes.error || 'SMS delivery failed.'
        };
    }

    return {
        success: true,
        provider: smsRes.provider,
        expiresInMinutes: OTP_DURATION_MINUTES
    };
}

function createEmailVerificationToken(email) {
    return signSessionToken(
        { email: String(email || '').trim().toLowerCase(), purpose: 'registration_email_verified' },
        '2h'
    );
}

function verifyEmailVerificationToken(token, expectedEmail) {
    if (!token || !expectedEmail) return false;
    try {
        const decoded = verifySessionToken(token);
        return Boolean(
            decoded &&
            decoded.purpose === 'registration_email_verified' &&
            decoded.email === String(expectedEmail).trim().toLowerCase()
        );
    } catch {
        return false;
    }
}

function createPhoneVerificationToken(phone) {
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(-10);
    return signSessionToken(
        { phone: cleanPhone, purpose: 'registration_phone_verified' },
        '2h'
    );
}

function verifyPhoneVerificationToken(token, expectedPhone) {
    if (!token || !expectedPhone) return false;
    try {
        const cleanPhone = String(expectedPhone).replace(/\D/g, '').slice(-10);
        const decoded = verifySessionToken(token);
        return Boolean(
            decoded &&
            decoded.purpose === 'registration_phone_verified' &&
            decoded.phone === cleanPhone
        );
    } catch {
        return false;
    }
}

module.exports = {
    OTP_DURATION_MINUTES,
    RESEND_COOLDOWN_SECONDS,
    MAX_OTP_ATTEMPTS,
    checkEmailCooldown,
    saveEmailOtp,
    verifyEmailOtp,
    deleteEmailOtp,
    sendEmailOtpChallenge,
    checkPhoneCooldown,
    savePhoneOtp,
    verifyPhoneOtp,
    deletePhoneOtp,
    sendPhoneOtpChallenge,
    createEmailVerificationToken,
    verifyEmailVerificationToken,
    createPhoneVerificationToken,
    verifyPhoneVerificationToken
};
