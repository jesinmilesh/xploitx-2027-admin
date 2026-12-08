'use strict';

const { isDbMongo, getSqliteDb } = require('../config/database');
const { COOKIE_NAMES, PAYMENT_STATUS, ROLES } = require('../../../shared/constants');
const { getCookieOptions, revokeSessionToken } = require('../security/secrets');
const { authenticateOperator } = require('../services/authService');
const { findTeamById, getTeamMembers, getAllTeamsData, getTeamDataWithMembers, models } = require('../services/dataAccess');
const { loginSchema } = require('../validators/schemas');
const { logActivity } = require('../utils/logger');
const { extractClientIp } = require('../middleware/rateLimiters');
const { resolveAttendanceSession } = require('../middleware/authMiddleware');

async function attendanceLogin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const parsed = loginSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    const result = await authenticateOperator({
        username: parsed.data.username,
        password: parsed.data.password,
        ip: extractClientIp(req),
        requiredScope: 'attendance'
    });

    if (!result.success) {
        return res.status(result.statusCode || 401).json({ error: result.error });
    }

    res.cookie(COOKIE_NAMES.ATTENDANCE, result.token, getCookieOptions(2 * 60 * 60 * 1000));
    res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate, max-age=0');

    return res.json({
        success: true,
        user: result.user,
        role: result.role,
        token: result.token,
        message: 'Attendance terminal access granted.'
    });
}

async function verifyAttendanceSession(req, res) {
    const resolved = await resolveAttendanceSession(req);
    if (!resolved.session) {
        return res.status(401).json({ authenticated: false, error: resolved.error });
    }
    return res.json({
        authenticated: true,
        user: resolved.session.username,
        role: resolved.session.role
    });
}

async function attendanceLogout(req, res) {
    const resolved = await resolveAttendanceSession(req);
    if (resolved.token) {
        await revokeSessionToken(resolved.token);
    }
    const actor = (resolved.session && resolved.session.username) || 'Operative';
    res.clearCookie(COOKIE_NAMES.ATTENDANCE, { path: '/' });
    await logActivity('ATTENDANCE LOGOUT', `Operative "${actor}" logged out`, {
        actor,
        ip: extractClientIp(req)
    });
    return res.json({ success: true, message: 'Session terminated.' });
}

async function scanInfo(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const data = await getTeamDataWithMembers(req.params.teamId);
    if (!data) return res.status(404).json({ error: 'Team not found.' });

    const leader = data.members.find((m) => String(m.role || '').toUpperCase() === 'LEADER') || data.members[0];
    const formattedMembers = data.members.map((m) => ({
        ...m,
        status: m.attendance_status || 'ABSENT'
    }));

    return res.json({
        success: true,
        team: {
            ...data.team,
            id: data.team.team_id,
            db_id: data.team.id,
            leaderName: leader ? leader.name : data.team.name
        },
        members: formattedMembers,
        attendance: data.attendance
    });
}

async function recomputeTeamAttendance(team) {
    const members = await getTeamMembers(team);
    const presentCount = members.filter((m) => String(m.attendance_status || '').toUpperCase() === 'PRESENT').length;
    const status = presentCount === 0 ? 'ABSENT' : (presentCount === members.length ? 'PRESENT' : 'PARTIAL');

    if (isDbMongo()) {
        await models.Attendance.updateOne(
            { team_id: team.team_id },
            { $set: { status, entry_time: new Date() } },
            { upsert: true }
        );
    } else {
        await getSqliteDb().run(
            `UPDATE attendance SET status = ?, entry_time = datetime('now') WHERE team_id = ?`,
            [status, team.team_id]
        );
    }
    return status;
}

async function markMembers(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = String((req.body && (req.body.teamId || req.body.team_id)) || '').trim();
    const rawIds = req.body && (req.body.presentMemberIds || req.body.memberIds);
    const memberStatuses = Array.isArray(req.body && req.body.memberStatuses) ? req.body.memberStatuses : null;

    let presentSet;
    if (Array.isArray(rawIds)) {
        presentSet = new Set(rawIds.map(String));
    } else if (memberStatuses) {
        presentSet = new Set(
            memberStatuses
                .filter((ms) => ms && String(ms.status || '').toUpperCase() === 'PRESENT' && ms.id !== undefined)
                .map((ms) => String(ms.id))
        );
    } else {
        presentSet = new Set();
    }

    if (!teamId) return res.status(400).json({ error: 'Team ID is required.' });
    const team = await findTeamById(teamId);
    if (!team) return res.status(404).json({ error: 'Team not found.' });
    if (team.payment_verified !== PAYMENT_STATUS.VERIFIED) {
        return res.status(403).json({ error: 'Attendance check-in denied: team payment is not verified.' });
    }

    const members = await getTeamMembers(team);

    for (const m of members) {
        const nextStatus = presentSet.has(String(m.id)) ? 'PRESENT' : 'ABSENT';
        if (isDbMongo()) {
            await models.Member.updateOne(
                { _id: m.id, team_id: team.team_id },
                { $set: { attendance_status: nextStatus, entry_time: nextStatus === 'PRESENT' ? new Date() : null } }
            );
        } else {
            await getSqliteDb().run(
                `UPDATE members SET attendance_status = ?, entry_time = ? WHERE id = ? AND team_db_id = ?`,
                [nextStatus, nextStatus === 'PRESENT' ? new Date().toISOString() : null, m.id, team.id]
            );
        }
    }

    const teamStatus = await recomputeTeamAttendance(team);
    await logActivity('ATTENDANCE MARKED', `Team [${team.team_id}] attendance set to ${teamStatus} by ${req.user.username}`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });

    const updatedMembers = await getTeamMembers(team);
    return res.json({ success: true, teamStatus, members: updatedMembers });
}

async function toggleMember(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = String((req.body && (req.body.teamId || req.body.team_id)) || '').trim();
    const memberId = String((req.body && (req.body.memberId || req.body.member_id)) || '').trim();
    const requestedStatus = String((req.body && req.body.status) || '').toUpperCase();

    if (!teamId || !memberId) {
        return res.status(400).json({ error: 'Both Team ID and Member ID are required (strict ownership scoping).' });
    }

    const team = await findTeamById(teamId);
    if (!team) return res.status(404).json({ error: 'Team not found.' });
    if (team.payment_verified !== PAYMENT_STATUS.VERIFIED) {
        return res.status(403).json({ error: 'Attendance check-in denied: team payment is not verified.' });
    }

    let member = null;
    if (isDbMongo()) {
        member = await models.Member.findOne({ _id: memberId, team_id: team.team_id }).lean().catch(() => null);
    } else {
        member = await getSqliteDb().get('SELECT * FROM members WHERE id = ? AND team_db_id = ?', [memberId, team.id]);
    }
    if (!member) {
        return res.status(404).json({ error: 'Member does not belong to the specified team.' });
    }

    const nextStatus = ['PRESENT', 'ABSENT'].includes(requestedStatus)
        ? requestedStatus
        : (String(member.attendance_status || '').toUpperCase() === 'PRESENT' ? 'ABSENT' : 'PRESENT');

    if (isDbMongo()) {
        await models.Member.updateOne(
            { _id: memberId, team_id: team.team_id },
            { $set: { attendance_status: nextStatus, entry_time: nextStatus === 'PRESENT' ? new Date() : null } }
        );
    } else {
        await getSqliteDb().run(
            `UPDATE members SET attendance_status = ?, entry_time = ? WHERE id = ? AND team_db_id = ?`,
            [nextStatus, nextStatus === 'PRESENT' ? new Date().toISOString() : null, memberId, team.id]
        );
    }

    const teamStatus = await recomputeTeamAttendance(team);
    await logActivity('ATTENDANCE TOGGLED', `Member "${member.name}" of [${team.team_id}] marked ${nextStatus}`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });

    return res.json({ success: true, memberStatus: nextStatus, teamStatus });
}

async function listAllAttendance(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teams = await getAllTeamsData();
    const records = [];
    for (const t of teams) {
        if (t.payment_verified !== PAYMENT_STATUS.VERIFIED) continue;
        for (const m of (t.members || [])) {
            records.push({
                id: m.id,
                team_id: t.team_id,
                team_name: t.name,
                member_name: m.name,
                name: m.name,
                role: m.role || 'MEMBER',
                college: m.college || '',
                status: m.attendance_status || 'ABSENT',
                entry_time: m.entry_time || null
            });
        }
    }
    return res.json(records);
}

module.exports = {
    attendanceLogin,
    verifyAttendanceSession,
    attendanceLogout,
    scanInfo,
    markMembers,
    toggleMember,
    listAllAttendance
};
