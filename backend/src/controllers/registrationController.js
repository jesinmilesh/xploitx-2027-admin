'use strict';

const crypto = require('crypto');
const QRCode = require('qrcode');
const { isEmailConfigured, isSmsConfigured } = require('../config/env');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { verifyCaptchaChallenge } = require('../security/captcha');
const { validateVerifiedPaymentProof, storeVerifiedPaymentProof } = require('../security/uploadSecurity');
const { escapeHtml } = require('../security/sanitize');
const { verifyEmailVerificationToken, verifyPhoneVerificationToken } = require('../services/otpService');
const { sendEmail, getEmailHeaderHtml, getEmailFooterHtml, wrapEmailHtml } = require('../services/emailService');
const {
    findTeamByName,
    findTeamByUTR,
    findRegistrationByEmail,
    findRegistrationByPhone,
    getDraft,
    saveDraft,
    deleteDraft,
    findTeamById,
    models
} = require('../services/dataAccess');
const { registrationPayloadSchema, internationalInterestSchema, validateUtrFormat } = require('../validators/schemas');
const { getNextTeamId } = require('../utils/idGenerator');
const { logActivity, sendTeamNotification } = require('../utils/logger');
const { extractClientIp } = require('../middleware/rateLimiters');
const { EVENT_INFO, NATIONAL_PACKAGE_PRICING, PAYMENT_STATUS, TEAM_LIMITS } = require('../../../shared/constants');
const { isValidPhone, normalizePhoneDigits, calculateExpectedFee } = require('../../../shared/validators');

if (!global.__xploitxRegIdempotency) {
    global.__xploitxRegIdempotency = new Map();
}

function getPricingConfig(req, res) {
    return res.json({
        success: true,
        currency: 'INR',
        perParticipantFee: 150,
        pricingTiers: NATIONAL_PACKAGE_PRICING,
        minTeamSize: TEAM_LIMITS.MIN_MEMBERS,
        maxTeamSize: TEAM_LIMITS.MAX_MEMBERS,
        termsVersion: EVENT_INFO.TERMS_VERSION,
        capabilities: {
            emailOtpEnabled: isEmailConfigured(),
            phoneOtpEnabled: isSmsConfigured(),
            captchaRequired: true
        }
    });
}

function getRegistrationTerms(req, res) {
    return res.json({
        success: true,
        termsVersion: EVENT_INFO.TERMS_VERSION,
        policyVersion: EVENT_INFO.TECH_POLICY_VERSION,
        eventName: EVENT_INFO.NAME,
        dates: EVENT_INFO.DATES_DISPLAY,
        venue: 'Prathyusha Engineering College, Tiruvallur',
        feePerParticipantInr: 150,
        requirements: [
            'Each participant must provide accurate institutional and contact details.',
            'Every National Offline participant must individually acknowledge bringing a personal laptop and arranged internet backup.',
            'Payments via UPI are manually verified by organizers; uploading a screenshot is a payment claim subject to admin approval.',
            'Squad sizes are limited to 1 to 4 members (1 Team Leader + up to 3 Members).'
        ]
    });
}

async function generateQrEndpoint(req, res) {
    const rawText = String((req.query && (req.query.data || req.query.text)) || 'XPLOITX 2027').trim();
    if (!rawText || rawText.length > 500) {
        return res.status(400).json({ error: 'QR payload must be between 1 and 500 characters.' });
    }
    try {
        const buf = await QRCode.toBuffer(rawText, {
            errorCorrectionLevel: 'M',
            type: 'png',
            margin: 2,
            width: 360
        });
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'private, max-age=1800');
        return res.send(buf);
    } catch {
        return res.status(500).json({ error: 'Failed to generate QR code.' });
    }
}

async function saveDraftHandler(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const body = req.body || {};
    const draftToken = (body.draftToken && String(body.draftToken).trim()) || crypto.randomUUID();
    const formData = body.formData && typeof body.formData === 'object' ? body.formData : body;

    const saved = await saveDraft({
        draftToken,
        track: body.track || body.participationType || 'offline',
        step: Number(body.step || 1),
        formData
    });
    return res.json({ success: true, ...saved });
}

async function getDraftHandler(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const draft = await getDraft(req.params.token);
    if (!draft) return res.status(404).json({ error: 'Registration draft not found.' });
    if (draft.expired) return res.status(410).json({ error: 'Registration draft expired.' });
    return res.json({ success: true, ...draft });
}

async function deleteDraftHandler(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    await deleteDraft(req.params.token);
    return res.json({ success: true, message: 'Draft cleared.' });
}

async function registerInternationalInterest(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });

    const parsed = internationalInterestSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }
    const { name, email, country, organization, roleType } = parsed.data;

    if (isDbMongo()) {
        const existing = await models.InternationalInterest.findOne({ email }).lean();
        if (existing) {
            return res.status(409).json({ error: 'This email is already registered on the International Interest waitlist.' });
        }
        await models.InternationalInterest.create({
            name,
            email,
            country,
            organization,
            role_type: roleType,
            created_at: new Date()
        });
    } else {
        const db = getSqliteDb();
        const existing = await db.get('SELECT id FROM international_interests WHERE LOWER(email) = LOWER(?)', [email]);
        if (existing) {
            return res.status(409).json({ error: 'This email is already registered on the International Interest waitlist.' });
        }
        await db.run(
            `INSERT INTO international_interests (name, email, country, organization, role_type)
             VALUES (?, ?, ?, ?, ?)`,
            [name, email, country, organization, roleType]
        );
    }

    await logActivity('INTERNATIONAL INTEREST', `Waitlist registration by "${name}" (${country})`, { ip: extractClientIp(req) });
    return res.status(201).json({
        success: true,
        message: 'Interest registered! We will notify you when International Online registration opens.'
    });
}

function decodeBase64ProofIfProvided(body) {
    const rawData = body.paymentProofData || body.payment_proof_data;
    if (!rawData || typeof rawData !== 'string') return null;

    const match = rawData.match(/^data:(image\/(?:png|jpeg|jpg|webp)|application\/pdf);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
        const err = new Error('Invalid base64 payment proof payload.');
        err.statusCode = 400;
        throw err;
    }
    const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
    const buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    return { buffer: buf, mimetype: mime };
}

function normalizeSquadMembersWithSameAsLeader(rawMembers, parsedMembers, isNationalOffline) {
    const leader = rawMembers[0];
    const defaultCountry = isNationalOffline ? 'India' : (leader.country || 'International');
    const normalized = [];

    for (let idx = 0; idx < rawMembers.length; idx++) {
        const m = rawMembers[idx];
        const rawOriginal = Array.isArray(parsedMembers) ? parsedMembers[idx] : {};

        if (rawOriginal && (
            rawOriginal.techAckTimestamp !== undefined ||
            rawOriginal.tech_ack_timestamp !== undefined ||
            rawOriginal.acceptedAt !== undefined ||
            rawOriginal.policyVersion !== undefined ||
            rawOriginal.techPolicyVersion !== undefined ||
            rawOriginal.laptop_ack !== undefined ||
            rawOriginal.internet_ack !== undefined
        )) {
            const err = new Error('Client-supplied technical acknowledgement metadata is prohibited; server timestamps apply.');
            err.statusCode = 400;
            throw err;
        }

        const useLeaderCollege = idx > 0 && Boolean(m.sameAsLeader);
        const college = useLeaderCollege ? leader.college : m.college;
        const district = useLeaderCollege ? leader.district : (m.district || leader.district || 'Chennai');
        const state = useLeaderCollege ? (leader.state || 'Tamil Nadu') : (m.state || leader.state || 'Tamil Nadu');
        const country = useLeaderCollege ? (leader.country || defaultCountry) : (m.country || defaultCountry);

        if (!college || college.trim().length < 2) {
            const label = idx === 0 ? 'Team Leader' : `Squad Member ${idx + 1}`;
            const err = new Error(`Institution / College name is required for ${label}.`);
            err.statusCode = 400;
            throw err;
        }
        if (!district || district.trim().length < 2) {
            const label = idx === 0 ? 'Team Leader' : `Squad Member ${idx + 1}`;
            const err = new Error(`District / City is required for ${label}.`);
            err.statusCode = 400;
            throw err;
        }
        if (!isValidPhone(m.phone, country)) {
            const label = idx === 0 ? 'Team Leader' : `Squad Member ${idx + 1}`;
            const err = new Error(`Valid mobile phone number is required for ${label}.`);
            err.statusCode = 400;
            throw err;
        }

        if (isNationalOffline) {
            if (m.laptopAck !== true || m.internetAck !== true) {
                const label = idx === 0 ? 'Team Leader' : `Squad Member ${idx + 1} (${m.name})`;
                const err = new Error(`Both Personal Laptop and Internet Connectivity declarations are mandatory for ${label}.`);
                err.statusCode = 400;
                throw err;
            }
        }

        const normalizedPhone = normalizePhoneDigits(m.phone, { stripCountryCode91: true });
        const normalizedWhatsapp = m.whatsapp
            ? normalizePhoneDigits(m.whatsapp, { stripCountryCode91: true })
            : normalizedPhone;

        normalized.push({
            name: m.name,
            age: m.age || 20,
            email: m.email.toLowerCase(),
            phone: normalizedPhone,
            whatsapp: normalizedWhatsapp,
            college,
            district,
            state,
            department: m.department || 'Cyber Security',
            year: m.year || '3rd Year',
            register_no: m.registerNo || m.register_no || '',
            country,
            role: idx === 0 ? 'LEADER' : 'MEMBER',
            laptop_ack: Boolean(m.laptopAck),
            internet_ack: Boolean(m.internetAck)
        });
    }

    return normalized;
}

async function registerWithPayment(req, res) {
    if (!isDbMongo() && !getSqliteDb()) {
        return res.status(503).json({ error: 'Database service unavailable.' });
    }

    const body = req.body || {};
    let parsedMembers;
    try {
        parsedMembers = typeof body.members === 'string' ? JSON.parse(body.members) : body.members;
    } catch {
        return res.status(400).json({ error: 'Invalid members array payload.' });
    }

    const idempotencyKey = String(body.idempotencyKey || req.headers['x-idempotency-key'] || '').trim();
    if (idempotencyKey && global.__xploitxRegIdempotency.has(idempotencyKey)) {
        const cached = global.__xploitxRegIdempotency.get(idempotencyKey);
        return res.status(cached.statusCode).json(cached.body);
    }

    const validation = registrationPayloadSchema.safeParse({
        teamName: body.teamName,
        email: body.email,
        event: body.event,
        participationType: body.participationType,
        day: body.day,
        utrNumber: body.utrNumber || body.transactionId,
        captchaToken: body.captchaToken,
        captchaAnswer: body.captchaAnswer,
        emailVerificationToken: body.emailVerificationToken || req.headers['x-email-verification-token'],
        phoneVerificationToken: body.phoneVerificationToken || req.headers['x-phone-verification-token'],
        draftToken: body.draftToken,
        idempotencyKey,
        members: parsedMembers
    });

    if (!validation.success) {
        return res.status(400).json({ error: validation.error.issues[0].message });
    }

    const validData = validation.data;
    const isNationalOffline = validData.participationType !== 'online' &&
        !String(validData.event || '').toLowerCase().includes('international');

    // 1. Verify single-use CAPTCHA (mandatory)
    const captchaOk = await verifyCaptchaChallenge(validData.captchaToken, validData.captchaAnswer, { consume: true });
    if (!captchaOk) {
        return res.status(400).json({ error: 'Security verification (CAPTCHA) failed or already used. Please refresh and solve again.' });
    }

    // 2. Verify Leader Email OTP token
    const leaderEmail = (validData.email || validData.members[0].email).toLowerCase();
    if (!verifyEmailVerificationToken(validData.emailVerificationToken, leaderEmail)) {
        return res.status(403).json({ error: 'Email verification expired or missing. Please verify Leader email via OTP first.' });
    }

    // 3. Verify Phone OTP token when real SMS provider is active
    if (isSmsConfigured()) {
        const leaderPhone = validData.members[0].phone;
        if (!verifyPhoneVerificationToken(validData.phoneVerificationToken, leaderPhone)) {
            return res.status(403).json({ error: 'Mobile verification OTP expired or missing. Please verify Leader mobile number first.' });
        }
    }

    if (body.leaderAcceptedForAll !== undefined) {
        return res.status(400).json({ error: 'Team leader cannot sign technical declarations on behalf of other squad members.' });
    }

    // 4. Normalize Same-as-Leader and validate individual members
    let normalizedMembers;
    try {
        normalizedMembers = normalizeSquadMembersWithSameAsLeader(validData.members, parsedMembers, isNationalOffline);
    } catch (normErr) {
        return res.status(normErr.statusCode || 400).json({ error: normErr.message });
    }

    const leader = normalizedMembers[0];
    const expectedFee = calculateExpectedFee(normalizedMembers.length, isNationalOffline ? 'offline' : 'online');
    if (expectedFee === null) {
        return res.status(400).json({ error: 'Invalid squad size. Team must contain 1 to 4 members.' });
    }

    // 5. Squad internal & global duplicate checks
    const squadEmails = new Set();
    const squadPhones = new Set();
    for (const m of normalizedMembers) {
        if (squadEmails.has(m.email)) {
            return res.status(400).json({ error: `Duplicate email "${m.email}" detected within your squad.` });
        }
        squadEmails.add(m.email);

        if (squadPhones.has(m.phone)) {
            return res.status(400).json({ error: `Duplicate phone number detected within your squad.` });
        }
        squadPhones.add(m.phone);
    }

    if (await findTeamByName(validData.teamName)) {
        return res.status(409).json({ error: 'This Team Name is already registered.' });
    }

    for (const emailAddr of squadEmails) {
        if (await findRegistrationByEmail(emailAddr)) {
            return res.status(409).json({ error: `Email "${emailAddr}" is already registered with a team.` });
        }
    }

    for (const phoneNum of squadPhones) {
        if (await findRegistrationByPhone(phoneNum)) {
            return res.status(409).json({ error: `Phone number "${phoneNum}" is already associated with a registered squad.` });
        }
    }

    // 6. Payment & UTR validation
    const utr = validData.utrNumber;
    if (isNationalOffline) {
        if (!validateUtrFormat(utr, true)) {
            return res.status(400).json({ error: 'Valid UPI UTR / Transaction ID (minimum 6 alphanumeric characters) is required.' });
        }
        if (await findTeamByUTR(utr)) {
            return res.status(409).json({ error: 'This UTR / Transaction ID has already been submitted by another team.' });
        }
    }

    const proofSource = req.file
        ? { buffer: req.file.buffer, mimetype: req.file.mimetype }
        : decodeBase64ProofIfProvided(body);

    if (isNationalOffline && !proofSource) {
        return res.status(400).json({ error: 'Payment receipt screenshot (PNG/JPG/WebP/PDF) is mandatory for National Offline registration.' });
    }

    if (proofSource) {
        validateVerifiedPaymentProof({
            buffer: proofSource.buffer,
            declaredMime: proofSource.mimetype
        });
    }

    const teamId = await getNextTeamId();
    let storedProof = null;
    if (proofSource) {
        storedProof = await storeVerifiedPaymentProof({
            buffer: proofSource.buffer,
            teamId,
            declaredMime: proofSource.mimetype
        });
    }

    const serverNow = new Date();
    const ackIso = serverNow.toISOString();
    const termsVersion = EVENT_INFO.TERMS_VERSION;

    let createdTeamDbId = null;
    if (isDbMongo()) {
        try {
            const teamDoc = await models.Team.create({
                team_id: teamId,
                name: validData.teamName,
                name_lower: validData.teamName.toLowerCase(),
                email: leader.email,
                email_lower: leader.email,
                event: validData.event,
                participation_type: isNationalOffline ? 'offline' : 'online',
                day: validData.day,
                transaction_id: utr || '',
                payment_proof: storedProof ? storedProof.publicUrlPath : null,
                payment_proof_data: null,
                payment_verified: PAYMENT_STATUS.PENDING,
                amount_inr: expectedFee,
                terms_version: termsVersion,
                terms_accepted_at: serverNow,
                created_at: serverNow
            });
            createdTeamDbId = String(teamDoc._id);

            for (const m of normalizedMembers) {
                const memDoc = await models.Member.create({
                    team_id: teamId,
                    ...m,
                    tech_ack_timestamp: isNationalOffline ? serverNow : null,
                    tech_ack_policy_version: isNationalOffline ? EVENT_INFO.TECH_POLICY_VERSION : null
                });
                if (isNationalOffline) {
                    await models.TechnicalAcknowledgement.create({
                        participant_id: String(memDoc._id),
                        team_id: teamId,
                        member_email: m.email,
                        member_role: m.role,
                        laptop_acknowledged: true,
                        internet_acknowledged: true,
                        accepted_at: serverNow,
                        policy_version: EVENT_INFO.TECH_POLICY_VERSION
                    });
                }
            }

            await models.Attendance.create({
                team_id: teamId,
                team_name: validData.teamName,
                team_leader_name: leader.name,
                team_leader_phone: leader.phone,
                status: 'ABSENT'
            });
        } catch (mongoErr) {
            // Compensating rollback to ensure atomic team creation
            await models.Member.deleteMany({ team_id: teamId }).catch(() => {});
            await models.TechnicalAcknowledgement.deleteMany({ team_id: teamId }).catch(() => {});
            await models.Attendance.deleteOne({ team_id: teamId }).catch(() => {});
            await models.Team.deleteOne({ team_id: teamId }).catch(() => {});
            throw mongoErr;
        }
    } else {
        const db = getSqliteDb();
        await db.run('BEGIN IMMEDIATE TRANSACTION');
        try {
            const teamInsert = await db.run(
                `INSERT INTO teams (
                    team_id, name, email, event, transaction_id, payment_proof, payment_verified,
                    amount_inr, day, participation_type, terms_version, terms_accepted_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    teamId, validData.teamName, leader.email, validData.event, utr || '',
                    storedProof ? storedProof.publicUrlPath : null, PAYMENT_STATUS.PENDING,
                    expectedFee, validData.day, isNationalOffline ? 'offline' : 'online',
                    termsVersion, ackIso
                ]
            );
            createdTeamDbId = String(teamInsert.lastID);

            for (const m of normalizedMembers) {
                const memRes = await db.run(
                    `INSERT INTO members (
                        team_db_id, name, age, email, phone, whatsapp, college, district, state,
                        department, year, register_no, country, role, laptop_ack, internet_ack,
                        tech_ack_timestamp, tech_ack_policy_version
                     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        teamInsert.lastID, m.name, m.age, m.email, m.phone, m.whatsapp,
                        m.college, m.district, m.state, m.department, m.year, m.register_no,
                        m.country, m.role, m.laptop_ack ? 1 : 0, m.internet_ack ? 1 : 0,
                        isNationalOffline ? ackIso : null,
                        isNationalOffline ? EVENT_INFO.TECH_POLICY_VERSION : null
                    ]
                );
                if (isNationalOffline) {
                    await db.run(
                        `INSERT INTO technical_acknowledgements (
                            participant_id, team_id, member_email, member_role,
                            laptop_acknowledged, internet_acknowledged, accepted_at, policy_version
                         ) VALUES (?, ?, ?, ?, 1, 1, ?, ?)`,
                        [memRes.lastID, teamId, m.email, m.role, ackIso, EVENT_INFO.TECH_POLICY_VERSION]
                    );
                }
            }

            await db.run(
                `INSERT INTO attendance (team_id, team_name, team_leader_name, team_leader_phone, status)
                 VALUES (?, ?, ?, ?, 'ABSENT')`,
                [teamId, validData.teamName, leader.name, leader.phone]
            );
            await db.run('COMMIT');
        } catch (sqlErr) {
            await db.run('ROLLBACK').catch(() => {});
            throw sqlErr;
        }
    }

    if (validData.draftToken) {
        await deleteDraft(validData.draftToken).catch(() => {});
    }

    await sendTeamNotification(
        teamId,
        'Registration Received',
        `Squad "${validData.teamName}" (${teamId}) registration was received with UTR "${utr}". Your payment screenshot is queued for manual administrator verification.`,
        'INFO'
    );

    await logActivity(
        'TEAM REGISTERED',
        `Team [${teamId}] "${validData.teamName}" registered (${normalizedMembers.length} member(s), ₹${expectedFee}, pending payment verification)`,
        { actor: leader.email, actorRole: 'participant', ip: extractClientIp(req) }
    );

    // Best-effort confirmation email (do not fail database-backed registration if SMTP fails, report status honestly)
    let emailDelivered = false;
    if (isEmailConfigured()) {
        const safeTeam = escapeHtml(validData.teamName);
        const safeUtr = escapeHtml(utr || 'N/A');
        const mailHtml = wrapEmailHtml(`
            ${getEmailHeaderHtml('REGISTRATION SUBMITTED')}
            <div style="background:#0f172a; border:1px solid #1e293b; border-radius:10px; padding:24px; color:#e2e8f0;">
                <h2 style="color:#00ff66; margin-top:0;">Registration Received (Pending Payment Verification)</h2>
                <p>Dear <strong>${escapeHtml(leader.name)}</strong>,</p>
                <p>Your registration for <strong>XPLOITX 2027</strong> has been saved in our registry.</p>
                <div style="background:#020617; border:1px solid #334155; border-radius:8px; padding:16px; margin:16px 0;">
                    <p style="margin:4px 0;"><strong>Team ID:</strong> <span style="color:#00ff66; font-family:monospace;">${teamId}</span></p>
                    <p style="margin:4px 0;"><strong>Team Name:</strong> ${safeTeam}</p>
                    <p style="margin:4px 0;"><strong>Squad Size:</strong> ${normalizedMembers.length}</p>
                    <p style="margin:4px 0;"><strong>Fee Expected:</strong> INR ${expectedFee}</p>
                    <p style="margin:4px 0;"><strong>Submitted UTR:</strong> ${safeUtr}</p>
                    <p style="margin:4px 0;"><strong>Status:</strong> PENDING MANUAL PAYMENT VERIFICATION</p>
                </div>
                <p style="font-size:13px; color:#94a3b8;">Once an administrator verifies your payment proof, you will receive your final confirmation and can access Team Portal services using your Team ID and OTP.</p>
            </div>
            ${getEmailFooterHtml(true)}
        `, `XPLOITX 2027 - Registration Received (${teamId})`);

        const emailRes = await sendEmail({
            to: leader.email,
            subject: `XPLOITX 2027 - Registration Submitted [${teamId}]`,
            text: `Team ${validData.teamName} (${teamId}) registered cleanly. Fee: INR ${expectedFee}. Status: Pending administrator payment verification.`,
            html: mailHtml
        }).catch(() => ({ success: false }));
        emailDelivered = Boolean(emailRes && emailRes.success);
    }

    const responseBody = {
        success: true,
        teamId,
        teamDbId: createdTeamDbId,
        teamName: validData.teamName,
        memberCount: normalizedMembers.length,
        amountInr: expectedFee,
        status: 'PENDING_PAYMENT_VERIFICATION',
        paymentVerified: false,
        emailDelivered,
        message: 'Registration saved successfully! Your payment proof is now pending administrator verification.'
    };

    if (idempotencyKey) {
        global.__xploitxRegIdempotency.set(idempotencyKey, { statusCode: 201, body: responseBody });
    }

    return res.status(201).json(responseBody);
}

async function uploadTeamPaymentProof(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = req.teamUser.team_id;
    const team = await findTeamById(teamId);
    if (!team) return res.status(404).json({ error: 'Team not found.' });

    if (team.payment_verified === PAYMENT_STATUS.VERIFIED) {
        return res.status(400).json({ error: 'Payment is already verified; new proof upload is locked.' });
    }

    const proofSource = req.file
        ? { buffer: req.file.buffer, mimetype: req.file.mimetype }
        : decodeBase64ProofIfProvided(req.body || {});
    if (!proofSource) {
        return res.status(400).json({ error: 'Payment proof file is required.' });
    }

    const utr = req.body && (req.body.utrNumber || req.body.transactionId)
        ? String(req.body.utrNumber || req.body.transactionId).trim()
        : team.transaction_id;

    if (!validateUtrFormat(utr, true)) {
        return res.status(400).json({ error: 'Valid UTR / Transaction ID is required.' });
    }

    const existingUtr = await findTeamByUTR(utr);
    if (existingUtr && existingUtr.team_id !== teamId) {
        return res.status(409).json({ error: 'This UTR / Transaction ID is already used by another team.' });
    }

    const stored = await storeVerifiedPaymentProof({
        buffer: proofSource.buffer,
        teamId,
        declaredMime: proofSource.mimetype
    });

    if (isDbMongo()) {
        await models.Team.updateOne(
            { team_id: teamId },
            { $set: { payment_proof: stored.publicUrlPath, transaction_id: utr, payment_verified: PAYMENT_STATUS.PENDING, rejection_reason: null } }
        );
    } else {
        const db = getSqliteDb();
        await db.run(
            `UPDATE teams SET payment_proof = ?, transaction_id = ?, payment_verified = ?, rejection_reason = NULL WHERE team_id = ?`,
            [stored.publicUrlPath, utr, PAYMENT_STATUS.PENDING, teamId]
        );
    }

    await logActivity('PAYMENT PROOF REUPLOADED', `Team [${teamId}] uploaded updated payment proof ${stored.filename}`, {
        actor: req.teamUser.email,
        actorRole: 'participant',
        ip: extractClientIp(req)
    });

    return res.json({
        success: true,
        paymentProof: stored.publicUrlPath,
        status: 'PENDING_PAYMENT_VERIFICATION',
        message: 'Updated payment proof uploaded for verification.'
    });
}

module.exports = {
    getPricingConfig,
    getRegistrationTerms,
    generateQrEndpoint,
    saveDraftHandler,
    getDraftHandler,
    deleteDraftHandler,
    registerInternationalInterest,
    registerWithPayment,
    uploadTeamPaymentProof
};
