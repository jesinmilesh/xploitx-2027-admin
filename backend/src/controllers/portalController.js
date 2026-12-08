'use strict';

const crypto = require('crypto');
const { isEmailConfigured } = require('../config/env');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { COOKIE_NAMES, PAYMENT_STATUS, ROLES, TEAM_LIMITS } = require('../../../shared/constants');
const { encryptMessagePayload, decryptMessagePayload } = require('../security/crypto');
const { escapeRegex } = require('../security/sanitize');
const { getCookieOptions, revokeSessionToken, signSessionToken } = require('../security/secrets');
const { sendEmailOtpChallenge, verifyEmailOtp } = require('../services/otpService');
const { findTeamById, getTeamMembers, mapMongoDoc, models } = require('../services/dataAccess');
const { portalLoginSchema, changeRequestSchema, teamMessageSchema } = require('../validators/schemas');
const { logActivity, sendTeamNotification } = require('../utils/logger');
const { extractClientIp } = require('../middleware/rateLimiters');
const { isValidEmail, isValidPhone, normalizePhoneDigits, safeHumanName } = require('../../../shared/validators');

async function requestPortalOtp(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    if (!isEmailConfigured()) {
        return res.status(503).json({ error: 'Email OTP delivery is not configured on this server.' });
    }

    const teamId = String((req.body && (req.body.teamId || req.body.team_id)) || '').trim().toUpperCase();
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();

    if (!teamId || !isValidEmail(email)) {
        return res.status(400).json({ error: 'Valid Team ID and registered email address are required.' });
    }

    const genericSuccess = {
        success: true,
        message: 'If the Team ID and email match a registered squad, a 6-digit login code has been sent.'
    };

    const team = await findTeamById(teamId);
    if (!team) {
        await new Promise((r) => setTimeout(r, 120 + crypto.randomInt(0, 80)));
        return res.json(genericSuccess);
    }

    const members = await getTeamMembers(team);
    const matchedMember = members.find((m) => String(m.email || '').trim().toLowerCase() === email);
    const isLeaderEmail = String(team.email || '').trim().toLowerCase() === email;

    if (!matchedMember && !isLeaderEmail) {
        await new Promise((r) => setTimeout(r, 120 + crypto.randomInt(0, 80)));
        return res.json(genericSuccess);
    }

    const otpRes = await sendEmailOtpChallenge({
        email,
        purpose: 'portal_login',
        title: 'Team Portal Access'
    });

    if (!otpRes.success) {
        return res.status(otpRes.statusCode || 502).json({
            error: otpRes.error,
            cooldownRemaining: otpRes.cooldownRemaining || 0
        });
    }

    return res.json({
        ...genericSuccess,
        expiresInMinutes: otpRes.expiresInMinutes
    });
}

async function portalLogin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });

    const parsed = portalLoginSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }
    const { teamId, email, otp } = parsed.data;

    if (!otp || !/^\d{6}$/.test(otp)) {
        return res.status(401).json({
            otpRequired: true,
            error: 'A 6-digit OTP verification code sent to your email is required to sign in.'
        });
    }

    const otpCheck = await verifyEmailOtp({ email, inputOtp: otp, purpose: 'portal_login' });
    if (!otpCheck.success) {
        await logActivity('PORTAL LOGIN FAILED', `Invalid portal OTP for team ${teamId} / ${email}`, { ip: extractClientIp(req) });
        return res.status(401).json({ error: otpCheck.error });
    }

    const team = await findTeamById(teamId);
    if (!team) {
        return res.status(401).json({ error: 'Invalid Team ID or unregistered email address.' });
    }

    const members = await getTeamMembers(team);
    let member = members.find((m) => String(m.email || '').trim().toLowerCase() === email);
    if (!member && String(team.email || '').trim().toLowerCase() === email) {
        member = members.find((m) => m.role === 'LEADER') || {
            id: team.id,
            name: team.name,
            email: team.email,
            role: 'LEADER'
        };
    }

    if (!member) {
        return res.status(401).json({ error: 'Invalid Team ID or unregistered email address.' });
    }

    const memberRole = String(member.role || 'MEMBER').toUpperCase() === 'LEADER' ? 'LEADER' : 'MEMBER';
    const tokenPayload = {
        type: 'team_portal',
        role: ROLES.PARTICIPANT,
        team_id: team.team_id,
        team_db_id: String(team.id),
        member_id: String(member.id),
        email: member.email || email,
        name: member.name || team.name,
        member_role: memberRole
    };

    const token = signSessionToken(tokenPayload, process.env.PORTAL_SESSION_TTL || '24h');
    res.cookie(COOKIE_NAMES.PORTAL, token, getCookieOptions(24 * 60 * 60 * 1000));

    await logActivity('PORTAL LOGIN', `Team [${team.team_id}] member "${tokenPayload.name}" (${memberRole}) signed in`, {
        actor: tokenPayload.email,
        actorRole: ROLES.PARTICIPANT,
        ip: extractClientIp(req)
    });

    return res.json({
        success: true,
        token,
        currentMember: {
            id: tokenPayload.member_id,
            name: tokenPayload.name,
            email: tokenPayload.email,
            role: memberRole
        },
        team: {
            team_id: team.team_id,
            name: team.name,
            event: team.event,
            participation_type: team.participation_type,
            payment_verified: team.payment_verified
        }
    });
}

async function portalLogout(req, res) {
    if (req.authToken) {
        await revokeSessionToken(req.authToken);
    }
    res.clearCookie(COOKIE_NAMES.PORTAL, { path: '/' });
    await logActivity('PORTAL LOGOUT', `Team [${req.teamUser.team_id}] member "${req.teamUser.email}" logged out`, {
        actor: req.teamUser.email,
        actorRole: ROLES.PARTICIPANT,
        ip: extractClientIp(req)
    });
    return res.json({ success: true, message: 'Signed out cleanly.' });
}

async function getPortalTeamDashboard(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = req.teamUser.team_id;
    const team = await findTeamById(teamId);
    if (!team) return res.status(404).json({ error: 'Registered team record not found.' });

    const members = await getTeamMembers(team);
    let notifications = [];
    let changeRequests = [];

    if (isDbMongo()) {
        const [notifRows, crRows] = await Promise.all([
            models.TeamNotification.find({ team_id: team.team_id }).sort({ created_at: -1 }).limit(30).lean(),
            models.TeamChangeRequest.find({ team_id: team.team_id }).sort({ created_at: -1 }).limit(30).lean()
        ]);
        notifications = notifRows.map(mapMongoDoc);
        changeRequests = crRows.map(mapMongoDoc);
    } else {
        const db = getSqliteDb();
        notifications = await db.all(
            'SELECT * FROM team_notifications WHERE team_id = ? ORDER BY id DESC LIMIT 30',
            [team.team_id]
        );
        changeRequests = await db.all(
            'SELECT * FROM team_change_requests WHERE team_id = ? ORDER BY id DESC LIMIT 30',
            [team.team_id]
        );
    }

    const sanitizedTeam = {
        id: team.id,
        team_id: team.team_id,
        name: team.name,
        email: team.email,
        event: team.event,
        day: team.day,
        participation_type: team.participation_type,
        transaction_id: team.transaction_id,
        payment_proof: team.payment_proof,
        payment_verified: team.payment_verified,
        rejection_reason: team.rejection_reason || null,
        amount_inr: team.amount_inr,
        created_at: team.created_at
    };

    const currentMember = members.find((m) => String(m.id) === String(req.teamUser.member_id)) || {
        id: req.teamUser.member_id,
        name: req.teamUser.name,
        email: req.teamUser.email,
        role: req.teamUser.member_role || 'MEMBER'
    };

    const normalizedChangeRequests = changeRequests.map((r) => {
        let parsedReq = r.requested_data;
        if (typeof parsedReq === 'string') {
            try { parsedReq = JSON.parse(parsedReq); } catch { parsedReq = {}; }
        }
        return {
            ...r,
            requested_data: parsedReq || {},
            submitted_by_name: r.requester_name || r.submitted_by_name || 'Team Leader'
        };
    });

    return res.json({
        success: true,
        team: sanitizedTeam,
        members,
        notifications,
        changeRequests: normalizedChangeRequests,
        currentMember
    });
}

async function markPortalNotificationsRead(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = req.teamUser.team_id;

    if (isDbMongo()) {
        await models.TeamNotification.updateMany({ team_id: teamId, is_read: 0 }, { $set: { is_read: 1 } });
    } else {
        const db = getSqliteDb();
        await db.run('UPDATE team_notifications SET is_read = 1 WHERE team_id = ?', [teamId]);
    }
    return res.json({ success: true });
}

async function submitChangeRequest(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });

    if (String(req.teamUser.member_role || '').toUpperCase() !== 'LEADER') {
        return res.status(403).json({ error: 'Only the Team Leader may submit roster change requests.' });
    }

    const parsed = changeRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    const rawReqData = parsed.data.requestedData || parsed.data.requested_data || {};
    const requestType = parsed.data.requestType;
    const targetMemberId = parsed.data.targetMemberId || parsed.data.target_member_id || null;
    const reason = parsed.data.reason || rawReqData.reason || '';

    const team = await findTeamById(req.teamUser.team_id);
    if (!team) return res.status(404).json({ error: 'Team not found.' });

    const members = await getTeamMembers(team);
    let targetMember = null;
    if (targetMemberId) {
        targetMember = members.find((m) => String(m.id) === String(targetMemberId));
        if (!targetMember) {
            return res.status(404).json({ error: 'Selected squad member does not belong to your team.' });
        }
    }

    if (requestType === 'ADD_MEMBER') {
        if (members.length >= TEAM_LIMITS.MAX_MEMBERS) {
            return res.status(400).json({ error: `Team already has the maximum ${TEAM_LIMITS.MAX_MEMBERS} members.` });
        }
        const checkName = safeHumanName('Member name').safeParse(rawReqData.name || '');
        if (!checkName.success) return res.status(400).json({ error: checkName.error.issues[0].message });
        if (!isValidEmail(rawReqData.email || '')) return res.status(400).json({ error: 'Valid new member email is required.' });
        if (!isValidPhone(rawReqData.phone || '', 'India')) return res.status(400).json({ error: 'Valid 10-digit mobile number is required.' });
    } else if (requestType === 'REMOVE_MEMBER') {
        if (!targetMember) return res.status(400).json({ error: 'Target member is required for removal.' });
        if (String(targetMember.role).toUpperCase() === 'LEADER') {
            return res.status(400).json({ error: 'Team Leader cannot be removed from the squad.' });
        }
        if (members.length <= TEAM_LIMITS.MIN_MEMBERS) {
            return res.status(400).json({ error: 'Team must retain at least 1 member.' });
        }
    } else if (requestType === 'UPDATE_TEAM_NAME' || requestType === 'TEAM_NAME') {
        if (!rawReqData.teamName || String(rawReqData.teamName).trim().length < 2) {
            return res.status(400).json({ error: 'New Team Name must be at least 2 characters.' });
        }
    }

    const enrichedPayload = { ...rawReqData, ...(reason ? { reason } : {}) };
    const requestedDataJson = JSON.stringify(enrichedPayload);
    const currentDataJson = JSON.stringify(targetMember || { name: team.name });
    let requestId = null;

    if (isDbMongo()) {
        const doc = await models.TeamChangeRequest.create({
            team_id: team.team_id,
            team_db_id: String(team.id),
            requester_member_id: String(req.teamUser.member_id),
            requester_name: req.teamUser.name,
            requester_email: req.teamUser.email,
            requester_role: 'LEADER',
            request_type: requestType,
            target_member_id: targetMember ? String(targetMember.id) : null,
            target_member_name: targetMember ? targetMember.name : null,
            requested_data: requestedDataJson,
            current_data: currentDataJson,
            status: 'PENDING',
            created_at: new Date()
        });
        requestId = String(doc._id);
    } else {
        const db = getSqliteDb();
        const ins = await db.run(
            `INSERT INTO team_change_requests (
                team_id, team_db_id, requester_member_id, requester_name, requester_email, requester_role,
                request_type, target_member_id, target_member_name, requested_data, current_data, status
             ) VALUES (?, ?, ?, ?, ?, 'LEADER', ?, ?, ?, ?, ?, 'PENDING')`,
            [
                team.team_id, team.id, req.teamUser.member_id, req.teamUser.name, req.teamUser.email,
                requestType, targetMember ? targetMember.id : null, targetMember ? targetMember.name : null,
                requestedDataJson, currentDataJson
            ]
        );
        requestId = String(ins.lastID);
    }

    await logActivity('CHANGE REQUEST SUBMITTED', `Team [${team.team_id}] submitted ${requestType} request #${requestId}`, {
        actor: req.teamUser.email,
        actorRole: ROLES.PARTICIPANT,
        ip: extractClientIp(req)
    });

    return res.status(201).json({
        success: true,
        requestId,
        status: 'PENDING',
        message: 'Change request submitted successfully and awaiting administrator review.'
    });
}

async function getPortalMessages(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = req.teamUser.team_id;
    let rows = [];

    if (isDbMongo()) {
        rows = await models.TeamMessage.find({ team_id: teamId }).sort({ created_at: 1 }).lean();
        rows = rows.map(mapMongoDoc);
    } else {
        const db = getSqliteDb();
        rows = await db.all('SELECT * FROM team_messages WHERE team_id = ? ORDER BY id ASC', [teamId]);
    }

    const messages = rows.map((m) => ({
        ...m,
        message_text: decryptMessagePayload(m.message_text)
    }));

    return res.json({ success: true, messages });
}

async function postPortalMessage(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const parsed = teamMessageSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    const teamId = req.teamUser.team_id;
    const idempotencyKey = parsed.data.idempotencyKey || String(req.headers['x-idempotency-key'] || '').trim() || null;
    const encryptedText = encryptMessagePayload(parsed.data.messageText);

    if (isDbMongo()) {
        if (idempotencyKey) {
            const dup = await models.TeamMessage.findOne({ idempotency_key: idempotencyKey }).lean();
            if (dup) {
                return res.json({ success: true, duplicate: true, message: { ...mapMongoDoc(dup), message_text: decryptMessagePayload(dup.message_text) } });
            }
        }
        const doc = await models.TeamMessage.create({
            team_id: teamId,
            sender_type: 'TEAM',
            sender_name: req.teamUser.name,
            sender_email: req.teamUser.email,
            sender_role: req.teamUser.member_role || 'MEMBER',
            message_text: encryptedText,
            category: parsed.data.category,
            is_read: 0,
            ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
            created_at: new Date()
        });
        await logActivity('PORTAL MESSAGE', `Team [${teamId}] sent support message`, { actor: req.teamUser.email, ip: extractClientIp(req) });
        return res.status(201).json({
            success: true,
            message: { ...mapMongoDoc(doc.toObject()), message_text: parsed.data.messageText }
        });
    }

    const db = getSqliteDb();
    if (idempotencyKey) {
        const dup = await db.get('SELECT * FROM team_messages WHERE idempotency_key = ?', [idempotencyKey]);
        if (dup) {
            return res.json({ success: true, duplicate: true, message: { ...dup, message_text: decryptMessagePayload(dup.message_text) } });
        }
    }
    const ins = await db.run(
        `INSERT INTO team_messages (team_id, sender_type, sender_name, sender_email, sender_role, message_text, category, is_read, idempotency_key)
         VALUES (?, 'TEAM', ?, ?, ?, ?, ?, 0, ?)`,
        [teamId, req.teamUser.name, req.teamUser.email, req.teamUser.member_role || 'MEMBER', encryptedText, parsed.data.category, idempotencyKey]
    );
    const created = await db.get('SELECT * FROM team_messages WHERE id = ?', [ins.lastID]);
    await logActivity('PORTAL MESSAGE', `Team [${teamId}] sent support message`, { actor: req.teamUser.email, ip: extractClientIp(req) });
    return res.status(201).json({
        success: true,
        message: { ...created, message_text: parsed.data.messageText }
    });
}

async function markPortalMessagesRead(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = req.teamUser.team_id;
    if (isDbMongo()) {
        await models.TeamMessage.updateMany({ team_id: teamId, sender_type: 'ADMIN', is_read: 0 }, { $set: { is_read: 1 } });
    } else {
        const db = getSqliteDb();
        await db.run(`UPDATE team_messages SET is_read = 1 WHERE team_id = ? AND sender_type = 'ADMIN'`, [teamId]);
    }
    return res.json({ success: true });
}

async function getPortalAnnouncements(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const team = await findTeamById(req.teamUser.team_id);
    if (!team) return res.status(404).json({ error: 'Team not found.' });

    const isOffline = String(team.participation_type || '').toLowerCase() !== 'online';
    const isVerified = team.payment_verified === PAYMENT_STATUS.VERIFIED;

    const matchAudience = (aud) => {
        const a = String(aud || 'ALL').toUpperCase();
        if (a === 'ALL') return true;
        if (a === 'OFFLINE') return isOffline;
        if (a === 'ONLINE') return !isOffline;
        if (a === 'VERIFIED') return isVerified;
        if (a === 'PENDING') return !isVerified;
        return true;
    };

    if (isDbMongo()) {
        const [allAnns, reads] = await Promise.all([
            models.Announcement.find().sort({ is_urgent: -1, created_at: -1 }).lean(),
            models.AnnouncementRead.find({ team_id: team.team_id }).lean()
        ]);
        const readSet = new Set(reads.map((r) => String(r.announcement_id)));
        const announcements = allAnns
            .filter((a) => matchAudience(a.target_audience))
            .map((a) => ({
                ...mapMongoDoc(a),
                is_read: readSet.has(String(a._id)) ? 1 : 0
            }));
        return res.json({ success: true, announcements });
    }

    const db = getSqliteDb();
    const allAnns = await db.all('SELECT * FROM announcements ORDER BY is_urgent DESC, id DESC');
    const reads = await db.all('SELECT announcement_id FROM announcement_reads WHERE team_id = ?', [team.team_id]);
    const readSet = new Set(reads.map((r) => String(r.announcement_id)));
    const announcements = allAnns
        .filter((a) => matchAudience(a.target_audience))
        .map((a) => ({
            ...a,
            id: String(a.id),
            is_read: readSet.has(String(a.id)) ? 1 : 0
        }));

    return res.json({ success: true, announcements });
}

async function markPortalAnnouncementRead(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const annId = String(req.params.id || '').trim();
    const teamId = req.teamUser.team_id;
    if (!annId) return res.status(400).json({ error: 'Announcement ID required.' });

    if (isDbMongo()) {
        await models.AnnouncementRead.updateOne(
            { announcement_id: annId, team_id: teamId },
            { $setOnInsert: { announcement_id: annId, team_id: teamId, read_at: new Date() } },
            { upsert: true }
        );
    } else {
        const db = getSqliteDb();
        await db.run(
            `INSERT OR IGNORE INTO announcement_reads (announcement_id, team_id) VALUES (?, ?)`,
            [annId, teamId]
        );
    }
    return res.json({ success: true });
}

module.exports = {
    requestPortalOtp,
    portalLogin,
    portalLogout,
    getPortalTeamDashboard,
    markPortalNotificationsRead,
    submitChangeRequest,
    getPortalMessages,
    postPortalMessage,
    markPortalMessagesRead,
    getPortalAnnouncements,
    markPortalAnnouncementRead
};
