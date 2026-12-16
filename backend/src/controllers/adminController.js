'use strict';

const bcrypt = require('bcrypt');
const mongoose = require('mongoose');
const { getAppUrl, isEmailConfigured, checkProductionSafety } = require('../config/env');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { COOKIE_NAMES, OD_STATUS, PAYMENT_STATUS, ROLES, TEAM_LIMITS } = require('../../../shared/constants');
const { buildOdVerificationHash, encryptMessagePayload, decryptMessagePayload } = require('../security/crypto');
const { escapeHtml } = require('../security/sanitize');
const { getPermissionsForRole } = require('../security/rbac');
const { generateBase32Secret, buildOtpAuthUri, verifyTotpToken } = require('../security/mfa');
const { getCookieOptions, revokeSessionToken } = require('../security/secrets');
const { authenticateOperator, verifyAdminMfaChallenge } = require('../services/authService');
const {
    findTeamById,
    findTeamByName,
    getTeamMembers,
    getAllTeamsData,
    getTeamCount,
    mapMongoDoc,
    models
} = require('../services/dataAccess');
const { AdminUser, ActivityLog } = require('../models/mongooseModels');
const {
    generateQrWithLogo,
    generateODPdfInternal,
    generateRulesPdfInternal,
    revokeApprovedOdLetters,
    buildSnapshotFromMembers
} = require('../services/odService');
const { sendEmail, getEmailHeaderHtml, getEmailFooterHtml, wrapEmailHtml } = require('../services/emailService');
const { generateUniqueOdReferenceId } = require('../utils/idGenerator');
const { logActivity, sendTeamNotification } = require('../utils/logger');
const { extractClientIp } = require('../middleware/rateLimiters');
const {
    loginSchema,
    mfaVerifySchema,
    teamMessageSchema,
    announcementSchema,
    createOperatorSchema
} = require('../validators/schemas');

async function adminLogin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });

    const parsed = loginSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    const result = await authenticateOperator({
        username: parsed.data.username,
        password: parsed.data.password,
        totpCode: parsed.data.totpCode,
        ip: extractClientIp(req),
        requiredScope: 'admin'
    });

    if (result.mfaRequired) {
        return res.status(202).json({
            mfaRequired: true,
            mfaMethod: result.mfaMethod,
            challengeToken: result.challengeToken,
            message: result.message
        });
    }

    if (!result.success) {
        return res.status(result.statusCode || 401).json({ error: result.error });
    }

    res.cookie(COOKIE_NAMES.ADMIN, result.token, getCookieOptions(2 * 60 * 60 * 1000));
    res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate, max-age=0');

    return res.json({
        success: true,
        token: result.token,
        user: result.user,
        role: result.role,
        permissions: getPermissionsForRole(result.role)
    });
}

async function adminVerifyMfa(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const parsed = mfaVerifySchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }

    const result = await verifyAdminMfaChallenge({
        challengeToken: parsed.data.challengeToken,
        code: parsed.data.code,
        ip: extractClientIp(req)
    });

    if (!result.success) {
        return res.status(result.statusCode || 401).json({ error: result.error });
    }

    res.cookie(COOKIE_NAMES.ADMIN, result.token, getCookieOptions(2 * 60 * 60 * 1000));
    res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate, max-age=0');

    return res.json({
        success: true,
        token: result.token,
        user: result.user,
        role: result.role,
        permissions: getPermissionsForRole(result.role)
    });
}

async function setupAdminMfa(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const username = req.user && req.user.username;
    if (!username || username === 'API_KEY_SERVICE') {
        return res.status(400).json({ error: 'Interactive operator account required to configure TOTP MFA.' });
    }

    const action = (req.body && req.body.totpCode) ? 'confirm' : 'init';
    if (action === 'init') {
        const secret = generateBase32Secret(20);
        const otpauthUri = buildOtpAuthUri({ accountName: username, secret });
        if (isDbMongo()) {
            await AdminUser.updateOne({ username_lower: username.toLowerCase() }, { $set: { mfa_secret: secret } });
        } else {
            const db = getSqliteDb();
            await db.run('UPDATE admin_users SET mfa_secret = ? WHERE username_lower = ?', [secret, username.toLowerCase()]);
        }
        return res.json({ success: true, secret, otpauthUri, message: 'Scan QR or enter secret in authenticator, then confirm with a 6-digit code.' });
    }

    let op = null;
    if (isDbMongo()) {
        op = await AdminUser.findOne({ username_lower: username.toLowerCase() }).lean();
    } else {
        op = await getSqliteDb().get('SELECT * FROM admin_users WHERE username_lower = ?', [username.toLowerCase()]);
    }
    if (!op || !op.mfa_secret) {
        return res.status(400).json({ error: 'MFA setup has not been initiated.' });
    }
    if (!verifyTotpToken(op.mfa_secret, req.body.totpCode)) {
        return res.status(400).json({ error: 'Invalid authenticator code.' });
    }

    if (isDbMongo()) {
        await AdminUser.updateOne({ username_lower: username.toLowerCase() }, { $set: { mfa_enabled: true } });
    } else {
        await getSqliteDb().run('UPDATE admin_users SET mfa_enabled = 1 WHERE username_lower = ?', [username.toLowerCase()]);
    }

    await logActivity('ADMIN MFA ENABLED', `Operative "${username}" enabled TOTP MFA`, { actor: username, actorRole: req.user.role });
    return res.json({ success: true, mfaEnabled: true, message: 'TOTP MFA enabled for your administrator account.' });
}

async function adminLogout(req, res) {
    if (req.authToken) {
        await revokeSessionToken(req.authToken);
    }
    res.clearCookie(COOKIE_NAMES.ADMIN, { path: '/' });
    await logActivity('ADMIN LOGOUT', `Operative "${(req.user && req.user.username) || 'Admin'}" signed out`, {
        actor: (req.user && req.user.username) || 'Admin',
        ip: extractClientIp(req)
    });
    return res.json({ success: true, message: 'Logged out successfully.' });
}

async function verifyAdminSession(req, res) {
    return res.json({
        authenticated: true,
        user: req.user.username,
        role: req.user.role,
        permissions: getPermissionsForRole(req.user.role)
    });
}

async function listOperators(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    let rows = [];
    if (isDbMongo()) {
        rows = await AdminUser.find({}, { password_hash: 0, mfa_secret: 0 }).sort({ created_at: -1 }).lean();
        rows = rows.map(mapMongoDoc);
    } else {
        rows = await getSqliteDb().all(
            `SELECT id, username, email, role, mfa_enabled, is_active, last_login_at, created_at FROM admin_users ORDER BY id DESC`
        );
    }
    return res.json({ success: true, operators: rows });
}

async function createOperator(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const parsed = createOperatorSchema.safeParse(req.body || {});
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error.issues[0].message });
    }
    const { username, email, role, password } = parsed.data;
    const usernameLower = username.toLowerCase();
    const passwordHash = await bcrypt.hash(password, 12);

    if (isDbMongo()) {
        if (await AdminUser.exists({ username_lower: usernameLower })) {
            return res.status(409).json({ error: 'Operator username already exists.' });
        }
        await AdminUser.create({
            username,
            username_lower: usernameLower,
            email: email || null,
            role,
            password_hash: passwordHash,
            mfa_enabled: false,
            is_active: true
        });
    } else {
        const db = getSqliteDb();
        if (await db.get('SELECT id FROM admin_users WHERE username_lower = ?', [usernameLower])) {
            return res.status(409).json({ error: 'Operator username already exists.' });
        }
        await db.run(
            `INSERT INTO admin_users (username, username_lower, email, role, password_hash, is_active) VALUES (?, ?, ?, ?, ?, 1)`,
            [username, usernameLower, email || null, role, passwordHash]
        );
    }

    await logActivity('OPERATOR CREATED', `Created operator "${username}" with role "${role}"`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });
    return res.status(201).json({ success: true, username, role });
}

async function getAdminDashboardData(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teams = await getAllTeamsData();
    const verifiedCount = teams.filter((t) => t.payment_verified === PAYMENT_STATUS.VERIFIED).length;
    const pendingCount = teams.filter((t) => t.payment_verified === PAYMENT_STATUS.PENDING).length;
    const rejectedCount = teams.filter((t) => t.payment_verified === PAYMENT_STATUS.REJECTED).length;
    const participantCount = teams.reduce((sum, t) => sum + ((t.members && t.members.length) || 0), 0);

    return res.json({
        success: true,
        teams,
        stats: {
            totalTeams: teams.length,
            verifiedTeams: verifiedCount,
            pendingTeams: pendingCount,
            rejectedTeams: rejectedCount,
            totalParticipants: participantCount
        }
    });
}

async function getTeamByIdAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const team = await findTeamById(req.params.id);
    if (!team) return res.status(404).json({ error: 'Team not found.' });
    const members = await getTeamMembers(team);
    return res.json({ success: true, team, members });
}

async function listSponsorsAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    let items = [];

    if (isDbMongo()) {
        const db = mongoose.connection.db;
        const [inquiries, sponsors] = await Promise.all([
            db.collection('sponsorinquiries').find({}).sort({ created_at: -1, createdAt: -1, _id: -1 }).toArray().catch(() => []),
            db.collection('sponsors').find({}).sort({ created_at: -1, createdAt: -1, _id: -1 }).toArray().catch(() => [])
        ]);

        const normalize = (doc, source) => ({
            ...doc,
            id: String(doc._id || doc.id || ''),
            source,
            company: doc.company || doc.organization || doc.company_name || doc.org || '',
            contact_name: doc.name || doc.contact_name || doc.full_name || doc.contactPerson || '',
            email: doc.email || doc.contact_email || '',
            phone: doc.phone || doc.mobile || doc.contact_phone || '',
            tier: doc.tier || doc.sponsorship_tier || doc.package || doc.category || '',
            amount: doc.amount || doc.contribution || doc.budget || '',
            message: doc.message || doc.notes || doc.details || doc.description || '',
            status: doc.status || (source === 'SPONSOR' ? 'CONFIRMED' : 'SUBMITTED'),
            submitted_at: doc.created_at || doc.createdAt || doc.submitted_at || null
        });

        items = [
            ...inquiries.map((d) => normalize(d, 'INQUIRY')),
            ...sponsors.map((d) => normalize(d, 'SPONSOR'))
        ].sort((a, b) => new Date(b.submitted_at || 0) - new Date(a.submitted_at || 0));
    } else {
        const rows = await getSqliteDb().all('SELECT * FROM sponsor_inquiries ORDER BY id DESC');
        items = rows.map((r) => ({
            ...r,
            id: String(r.id),
            source: 'INQUIRY',
            company: r.company || r.organization || '',
            contact_name: r.name || '',
            submitted_at: r.created_at || null
        }));
    }

    return res.json({ success: true, sponsors: items });
}

async function getRegistrationCountAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const count = await getTeamCount();
    return res.json({ success: true, count });
}

async function updateTeamCore(teamId, body, actor, ip) {
    const team = await findTeamById(teamId);
    if (!team) return { statusCode: 404, error: 'Team not found.' };

    const newTeamName = body.name !== undefined && String(body.name).trim()
        ? String(body.name).trim()
        : team.name;
    const newEvent = body.event !== undefined && String(body.event).trim()
        ? String(body.event).trim()
        : team.event;
    const newDay = body.day !== undefined && String(body.day).trim()
        ? String(body.day).trim()
        : team.day;
    const membersPayload = Array.isArray(body.members) ? body.members : null;

    if (membersPayload !== null) {
        if (membersPayload.length < TEAM_LIMITS.MIN_MEMBERS || membersPayload.length > TEAM_LIMITS.MAX_MEMBERS) {
            return { statusCode: 400, error: `Squad must have between ${TEAM_LIMITS.MIN_MEMBERS} and ${TEAM_LIMITS.MAX_MEMBERS} members.` };
        }
        for (let idx = 0; idx < membersPayload.length; idx++) {
            const m = membersPayload[idx];
            if (!m || !String(m.name || '').trim()) {
                return { statusCode: 400, error: `Member #${idx + 1} name is required.` };
            }
        }
    }

    if (newTeamName.toLowerCase() !== String(team.name).toLowerCase()) {
        const collision = await findTeamByName(newTeamName);
        if (collision && collision.team_id !== team.team_id) {
            return { statusCode: 409, error: 'Another team already uses that team name.' };
        }
    }

    let derivedLeader = null;
    if (membersPayload && membersPayload.length > 0) {
        derivedLeader = membersPayload.find((m) => String(m.role || '').toUpperCase() === 'LEADER') || membersPayload[0];
    }
    const newTeamEmail = body.email && String(body.email).trim()
        ? String(body.email).trim().toLowerCase()
        : (derivedLeader && derivedLeader.email ? String(derivedLeader.email).trim().toLowerCase() : team.email);

    if (isDbMongo()) {
        await models.Team.updateOne(
            { team_id: team.team_id },
            {
                $set: {
                    name: newTeamName,
                    name_lower: newTeamName.toLowerCase(),
                    email: newTeamEmail,
                    email_lower: newTeamEmail,
                    event: newEvent,
                    day: newDay
                }
            }
        );

        if (membersPayload) {
            const existingMembers = await models.Member.find({ team_id: team.team_id }).lean();
            const existingIds = new Set(existingMembers.map((em) => String(em._id)));
            const keptIds = new Set();

            for (const m of membersPayload) {
                const rawId = m._id || m.id;
                const cleanId = rawId ? String(rawId).trim() : '';
                const cleanName = String(m.name).trim();
                const cleanEmail = m.email !== undefined && String(m.email).trim()
                    ? String(m.email).trim().toLowerCase()
                    : undefined;
                const cleanPhone = m.phone !== undefined ? String(m.phone).trim() : undefined;
                const cleanCollege = m.college !== undefined ? String(m.college).trim() : undefined;
                const cleanRole = String(m.role || '').toUpperCase() === 'LEADER' ? 'LEADER' : 'MEMBER';

                if (cleanId && existingIds.has(cleanId)) {
                    keptIds.add(cleanId);
                    const patch = {
                        name: cleanName,
                        role: cleanRole
                    };
                    if (cleanEmail !== undefined) {
                        patch.email = cleanEmail;
                        patch.email_lower = cleanEmail;
                    }
                    if (cleanPhone !== undefined) {
                        patch.phone = cleanPhone;
                        patch.whatsapp = cleanPhone;
                    }
                    if (cleanCollege !== undefined) patch.college = cleanCollege;
                    if (m.department !== undefined && String(m.department).trim()) patch.department = String(m.department).trim();
                    if (m.year !== undefined && String(m.year).trim()) patch.year = String(m.year).trim();
                    if (m.register_no !== undefined) patch.register_no = String(m.register_no).trim();

                    await models.Member.updateOne({ _id: cleanId, team_id: team.team_id }, { $set: patch });
                } else {
                    const created = await models.Member.create({
                        team_id: team.team_id,
                        name: cleanName,
                        email: cleanEmail || '',
                        email_lower: cleanEmail || '',
                        phone: cleanPhone || '',
                        whatsapp: cleanPhone || '',
                        college: cleanCollege || '',
                        department: m.department ? String(m.department).trim() : 'Cyber Security',
                        year: m.year ? String(m.year).trim() : '3rd Year',
                        register_no: m.register_no ? String(m.register_no).trim() : '',
                        role: cleanRole
                    });
                    keptIds.add(String(created._id));
                }
            }

            const removedIds = existingMembers
                .map((em) => String(em._id))
                .filter((id) => !keptIds.has(id));
            if (removedIds.length > 0) {
                await models.Member.deleteMany({ _id: { $in: removedIds }, team_id: team.team_id });
            }
        }

        const currentMembers = await models.Member.find({ team_id: team.team_id }).lean();
        const currentLeader = currentMembers.find((m) => m.role === 'LEADER') || currentMembers[0];
        await models.Attendance.updateOne(
            { team_id: team.team_id },
            {
                $set: {
                    team_name: newTeamName,
                    ...(currentLeader ? { team_leader_name: currentLeader.name, team_leader_phone: currentLeader.phone } : {})
                }
            }
        );
    } else {
        const db = getSqliteDb();
        await db.run(
            'UPDATE teams SET name = ?, email = ?, event = ?, day = ? WHERE team_id = ?',
            [newTeamName, newTeamEmail, newEvent, newDay, team.team_id]
        );

        if (membersPayload) {
            const existingMembers = await db.all('SELECT * FROM members WHERE team_db_id = ?', [team.id]);
            const existingById = new Map(existingMembers.map((em) => [String(em.id), em]));
            const keptIds = new Set();

            for (const m of membersPayload) {
                const rawId = m.id || m._id;
                const cleanId = rawId ? String(rawId).trim() : '';
                const existing = cleanId ? existingById.get(cleanId) : null;
                const cleanName = String(m.name).trim();
                const cleanEmail = m.email !== undefined && String(m.email).trim()
                    ? String(m.email).trim().toLowerCase()
                    : (existing ? existing.email : '');
                const cleanPhone = m.phone !== undefined ? String(m.phone).trim() : (existing ? existing.phone : '');
                const cleanCollege = m.college !== undefined ? String(m.college).trim() : (existing ? existing.college : '');
                const cleanRole = m.role
                    ? (String(m.role).toUpperCase() === 'LEADER' ? 'LEADER' : 'MEMBER')
                    : (existing ? existing.role : 'MEMBER');

                if (existing) {
                    keptIds.add(String(existing.id));
                    await db.run(
                        `UPDATE members SET name = ?, email = ?, phone = ?, whatsapp = ?, college = ?, department = ?, year = ?, register_no = ?, role = ?
                         WHERE id = ? AND team_db_id = ?`,
                        [
                            cleanName,
                            cleanEmail,
                            cleanPhone,
                            cleanPhone,
                            cleanCollege,
                            m.department ? String(m.department).trim() : existing.department,
                            m.year ? String(m.year).trim() : existing.year,
                            m.register_no !== undefined ? String(m.register_no).trim() : existing.register_no,
                            cleanRole,
                            existing.id,
                            team.id
                        ]
                    );
                } else {
                    const ins = await db.run(
                        `INSERT INTO members (team_db_id, name, email, phone, whatsapp, college, department, year, register_no, role)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [
                            team.id,
                            cleanName,
                            cleanEmail,
                            cleanPhone,
                            cleanPhone,
                            cleanCollege,
                            m.department ? String(m.department).trim() : 'Cyber Security',
                            m.year ? String(m.year).trim() : '3rd Year',
                            m.register_no ? String(m.register_no).trim() : '',
                            cleanRole
                        ]
                    );
                    keptIds.add(String(ins.lastID));
                }
            }

            for (const em of existingMembers) {
                if (!keptIds.has(String(em.id))) {
                    await db.run('DELETE FROM members WHERE id = ? AND team_db_id = ?', [em.id, team.id]);
                }
            }
        }

        const currentMembers = await db.all('SELECT * FROM members WHERE team_db_id = ? ORDER BY id ASC', [team.id]);
        const currentLeader = currentMembers.find((m) => m.role === 'LEADER') || currentMembers[0];
        await db.run(
            `UPDATE attendance SET team_name = ?, team_leader_name = COALESCE(?, team_leader_name), team_leader_phone = COALESCE(?, team_leader_phone) WHERE team_id = ?`,
            [
                newTeamName,
                currentLeader ? currentLeader.name : null,
                currentLeader ? currentLeader.phone : null,
                team.team_id
            ]
        );
    }

    // Enforce document integrity: invalidate any approved OD letter whenever team/roster details are modified
    const revoked = await revokeApprovedOdLetters(team.team_id, 'Team or squad roster edited by administrator.', actor);
    await logActivity('TEAM UPDATED', `Updated details for [${team.team_id}]${revoked ? ' (approved OD auto-revoked)' : ''}`, { actor, ip });

    return { statusCode: 200, success: true, odRevokedCount: revoked, message: 'Team record updated cleanly.' };
}

async function updateTeamPostHandler(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = req.params.id || (req.body && (req.body.teamId || req.body.team_id));
    if (!teamId) return res.status(400).json({ error: 'Team ID is required.' });
    const result = await updateTeamCore(teamId, req.body || {}, req.user.username, extractClientIp(req));
    return res.status(result.statusCode).json(result.error ? { error: result.error } : result);
}

async function ensureApprovedOdRecordForTeam(team, members, actor = 'Administrator') {
    let existing = null;
    if (isDbMongo()) {
        existing = await models.OdLetter.findOne({ team_id: team.team_id, status: OD_STATUS.APPROVED }).sort({ created_at: -1 }).lean();
        if (existing) return mapMongoDoc(existing);
    } else {
        const db = getSqliteDb();
        if (db) {
            existing = await db.get(`SELECT * FROM od_letters WHERE team_id = ? AND status = 'APPROVED' ORDER BY id DESC LIMIT 1`, [team.team_id]);
            if (existing) return { ...existing, id: String(existing.id) };
        }
    }

    const snapshot = buildSnapshotFromMembers(members);
    let pending = null;
    if (isDbMongo()) {
        pending = await models.OdLetter.findOne({ team_id: team.team_id, status: OD_STATUS.PENDING }).sort({ created_at: -1 }).lean();
    } else if (getSqliteDb()) {
        pending = await getSqliteDb().get(`SELECT * FROM od_letters WHERE team_id = ? AND status = 'PENDING' ORDER BY id DESC LIMIT 1`, [team.team_id]);
    }

    const referenceId = (pending && pending.reference_id)
        ? pending.reference_id
        : await generateUniqueOdReferenceId(team.team_id);
    const verificationHash = buildOdVerificationHash({
        referenceId,
        teamId: team.team_id,
        rosterSnapshot: snapshot
    });
    const now = new Date();

    if (isDbMongo()) {
        if (pending) {
            await models.OdLetter.updateOne(
                { _id: pending._id },
                {
                    $set: {
                        status: OD_STATUS.APPROVED,
                        reviewed_by: actor,
                        reviewed_at: now,
                        roster_snapshot: snapshot,
                        verification_hash: verificationHash
                    }
                }
            );
            return mapMongoDoc(await models.OdLetter.findById(pending._id).lean());
        }
        const leader = (members || []).find((m) => String(m.role || '').toUpperCase() === 'LEADER') || (members && members[0]) || {};
        const created = await models.OdLetter.create({
            team_id: team.team_id,
            team_db_id: String(team.id || team._id || ''),
            reference_id: referenceId,
            status: OD_STATUS.APPROVED,
            requested_by_member_id: String(leader.id || leader._id || ''),
            requested_by_name: leader.name || team.name,
            requested_by_email: leader.email || team.email,
            reviewed_by: actor,
            reviewed_at: now,
            roster_snapshot: snapshot,
            verification_hash: verificationHash,
            requested_at: now,
            created_at: now
        });
        return mapMongoDoc(created.toObject());
    }

    const db = getSqliteDb();
    if (db) {
        if (pending) {
            await db.run(
                `UPDATE od_letters
                 SET status = 'APPROVED', reviewed_by = ?, reviewed_at = datetime('now'),
                     roster_snapshot = ?, verification_hash = ?
                 WHERE id = ?`,
                [actor, snapshot, verificationHash, pending.id]
            );
            const row = await db.get('SELECT * FROM od_letters WHERE id = ?', [pending.id]);
            return row ? { ...row, id: String(row.id) } : null;
        }
        const leader = (members || []).find((m) => String(m.role || '').toUpperCase() === 'LEADER') || (members && members[0]) || {};
        const ins = await db.run(
            `INSERT INTO od_letters (
                team_id, team_db_id, reference_id, status, requested_by_member_id, requested_by_name,
                requested_by_email, reviewed_by, reviewed_at, roster_snapshot, verification_hash
             ) VALUES (?, ?, ?, 'APPROVED', ?, ?, ?, ?, datetime('now'), ?, ?)`,
            [
                team.team_id, team.id, referenceId,
                String(leader.id || ''), leader.name || team.name, leader.email || team.email,
                actor, snapshot, verificationHash
            ]
        );
        const row = await db.get('SELECT * FROM od_letters WHERE id = ?', [ins.lastID]);
        return row ? { ...row, id: String(row.id) } : null;
    }

    return {
        reference_id: referenceId,
        roster_snapshot: snapshot,
        verification_hash: verificationHash,
        reviewed_at: now
    };
}

async function sendConfirmationEmailToTeam(team, members, options = {}) {
    const leader = (members || []).find((m) => String(m.role || '').toUpperCase() === 'LEADER') || (members && members[0]) || null;
    const leaderEmail = String((leader && leader.email) || team.email || '').trim().toLowerCase();
    if (!isEmailConfigured() || !leaderEmail) return false;

    const attachments = [];
    let odRefId = '';
    try {
        const odRecord = options.odRecord || await ensureApprovedOdRecordForTeam(team, members, options.actor || 'Administrator');
        odRefId = (odRecord && odRecord.reference_id) || '';
        const pdfBuffer = await generateODPdfInternal(
            { ...team, members },
            {
                referenceId: odRefId,
                issueDate: (odRecord && (odRecord.reviewed_at || odRecord.created_at)) || new Date(),
                rosterSnapshot: odRecord && odRecord.roster_snapshot,
                appUrl: options.appUrl
            }
        );
        if (pdfBuffer && Buffer.isBuffer(pdfBuffer)) {
            attachments.push({
                filename: `XPLOITX_OD_Letter_${team.team_id}.pdf`,
                content: pdfBuffer,
                contentType: 'application/pdf'
            });
        }
    } catch (err) {
        console.error('[Verify Email OD PDF Error]:', err.message);
    }

    try {
        const qrDataUri = await generateQrWithLogo(team.team_id);
        const qrBase64 = String(qrDataUri || '').replace(/^data:image\/png;base64,/, '');
        if (qrBase64) {
            attachments.push({
                filename: `XPLOITX_QR_Pass_${team.team_id}.png`,
                content: Buffer.from(qrBase64, 'base64'),
                contentType: 'image/png'
            });
        }
    } catch (err) {
        console.error('[Verify Email QR Error]:', err.message);
    }

    try {
        const rulesPdfBuffer = await generateRulesPdfInternal();
        if (rulesPdfBuffer && Buffer.isBuffer(rulesPdfBuffer)) {
            attachments.push({
                filename: 'XPLOITX_3rd_Edition_CTF_Rules.pdf',
                content: rulesPdfBuffer,
                contentType: 'application/pdf'
            });
        }
    } catch (err) {
        console.error('[Verify Email Rules PDF Error]:', err.message);
    }

    const sortedMembers = [...(members || [])].sort((a, b) => {
        const aLead = String(a.role || '').toUpperCase() === 'LEADER' ? 0 : 1;
        const bLead = String(b.role || '').toUpperCase() === 'LEADER' ? 0 : 1;
        return aLead - bLead;
    });
    const leaderName = (leader && leader.name) || team.leader_name || team.name || 'Team Leader';
    const paymentRef = team.transaction_id || 'VERIFIED';

    const membersHtmlList = sortedMembers.map((m, idx) => {
        const mName = escapeHtml(m.name || '-');
        const mCollege = escapeHtml(m.college || team.college || '-');
        const isLead = idx === 0 || String(m.role || '').toUpperCase() === 'LEADER';
        return `
            <tr>
                <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;color:#059669;font-family:monospace;font-weight:bold;width:32px;">0${idx + 1}</td>
                <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;color:#0f172a;font-weight:600;">
                    ${mName}
                    ${isLead ? '<span style="margin-left:6px;padding:2px 6px;border-radius:4px;background:#ecfdf5;border:1px solid #a7f3d0;color:#047857;font-size:10px;font-family:monospace;letter-spacing:0.6px;">LEADER</span>' : ''}
                </td>
                <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;color:#475569;font-size:12.5px;">${mCollege}</td>
            </tr>`;
    }).join('');

    const membersTextList = sortedMembers.map((m, idx) =>
        `${idx + 1}. ${m.name || '-'} – ${m.college || team.college || '-'}`
    ).join('\n');

    const html = wrapEmailHtml(`
        ${getEmailHeaderHtml('OFFICIAL REGISTRATION CONFIRMED', options.appUrl)}
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:22px;color:#334155;line-height:1.65;">
            <h2 style="margin:0 0 12px 0;font-size:20px;font-weight:800;color:#065f46;">Registration Confirmed</h2>

            <p style="margin:0 0 12px 0;font-size:15px;color:#0f172a;">Dear <strong style="color:#065f46;">${escapeHtml(leaderName)}</strong>,</p>
            <p style="margin:0 0 10px 0;color:#334155;">Greetings from <strong style="color:#0f172a;">Team XploitX</strong>!</p>
            <p style="margin:0 0 10px 0;color:#334155;">We are pleased to inform you that your payment for <strong style="color:#065f46;">XPLOITX 3rd Edition CTF</strong> has been successfully verified.</p>
            <p style="margin:0 0 18px 0;color:#334155;">Your team&rsquo;s registration is now officially confirmed for the event.</p>

            <!-- TEAM & REGISTRATION DETAILS -->
            <div style="background:#ffffff;border:1.5px solid #00D979;border-radius:10px;padding:16px 18px;margin:18px 0;">
                <div style="color:#065f46;margin:0 0 12px 0;font-size:12px;font-weight:800;letter-spacing:1px;text-transform:uppercase;">
                    TEAM &amp; REGISTRATION DETAILS
                </div>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;">
                    <tr>
                        <td style="padding:5px 0;color:#64748b;width:155px;">Team ID</td>
                        <td style="padding:5px 0;"><code style="background:#ecfdf5;border:1px solid #86efac;padding:2px 8px;border-radius:6px;color:#065f46;font-weight:700;">${escapeHtml(team.team_id)}</code></td>
                    </tr>
                    <tr>
                        <td style="padding:5px 0;color:#64748b;">Team Name</td>
                        <td style="padding:5px 0;color:#0f172a;font-weight:700;">${escapeHtml(team.name)}</td>
                    </tr>
                    <tr>
                        <td style="padding:5px 0;color:#64748b;">Team Leader</td>
                        <td style="padding:5px 0;color:#0f172a;">${escapeHtml(leaderName)}</td>
                    </tr>
                    <tr>
                        <td style="padding:5px 0;color:#64748b;">Payment Reference</td>
                        <td style="padding:5px 0;"><code style="color:#0f172a;background:#f1f5f9;padding:2px 6px;border-radius:4px;">${escapeHtml(paymentRef)}</code></td>
                    </tr>
                    <tr>
                        <td style="padding:5px 0;color:#64748b;">Payment Status</td>
                        <td style="padding:5px 0;"><span style="display:inline-block;padding:2px 10px;border-radius:999px;background:#ecfdf5;border:1px solid #86efac;color:#065f46;font-size:11px;font-weight:700;">VERIFIED</span></td>
                    </tr>
                    <tr>
                        <td style="padding:5px 0;color:#64748b;">Registration Status</td>
                        <td style="padding:5px 0;"><span style="display:inline-block;padding:2px 10px;border-radius:999px;background:#ecfdf5;border:1px solid #86efac;color:#065f46;font-size:11px;font-weight:700;">CONFIRMED</span></td>
                    </tr>
                </table>
            </div>

            <!-- TEAM MEMBERS -->
            <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;padding:16px 18px;margin:18px 0;">
                <div style="color:#065f46;margin:0 0 10px 0;font-size:12px;font-weight:800;letter-spacing:1px;text-transform:uppercase;">
                    TEAM MEMBERS
                </div>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;">
                    ${membersHtmlList}
                </table>
            </div>

            <!-- EVENT DETAILS -->
            <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;padding:16px 18px;margin:18px 0;">
                <div style="color:#065f46;margin:0 0 12px 0;font-size:12px;font-weight:800;letter-spacing:1px;text-transform:uppercase;">
                    EVENT DETAILS
                </div>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;">
                    <tr>
                        <td style="padding:4px 0;color:#64748b;width:130px;">Event</td>
                        <td style="padding:4px 0;color:#0f172a;font-weight:700;">XPLOITX 3rd Edition CTF</td>
                    </tr>
                    <tr>
                        <td style="padding:4px 0;color:#64748b;">Date &amp; Time</td>
                        <td style="padding:4px 0;color:#0f172a;">10th February 2027, 8:00 AM to 11th February 2027, 2:00 PM</td>
                    </tr>
                    <tr>
                        <td style="padding:4px 0;color:#64748b;">Venue</td>
                        <td style="padding:4px 0;color:#0f172a;">Prathyusha Engineering College, Tiruvallur</td>
                    </tr>
                    <tr>
                        <td style="padding:4px 0;color:#64748b;">Organized By</td>
                        <td style="padding:4px 0;color:#0f172a;">Department of Cybersecurity</td>
                    </tr>
                    <tr>
                        <td style="padding:4px 0;color:#64748b;">Institution</td>
                        <td style="padding:4px 0;color:#0f172a;">Prathyusha Engineering College</td>
                    </tr>
                </table>
            </div>

            <!-- ATTACHMENTS -->
            <div style="background:#ecfdf5;border:1px solid #86efac;border-radius:10px;padding:14px 16px;margin:18px 0;">
                <div style="color:#065f46;font-size:11.5px;font-weight:800;letter-spacing:0.8px;text-transform:uppercase;margin-bottom:8px;">
                    ATTACHED OFFICIAL DOCUMENTS
                </div>
                <ul style="margin:0;padding-left:18px;color:#065f46;font-size:13px;">
                    <li style="margin:4px 0;">Official <strong>On-Duty (OD) Letter (PDF)</strong></li>
                    <li style="margin:4px 0;">Official <strong>Attendance Check-In QR Code (PNG)</strong></li>
                    <li style="margin:4px 0;">Official <strong>XPLOITX 3rd Edition CTF Rules (PDF)</strong></li>
                </ul>
            </div>

            <p style="margin:14px 0 10px 0;color:#334155;">Your payment has been successfully verified, and your team is officially confirmed to participate in <strong style="color:#0f172a;">XPLOITX 3rd Edition CTF</strong>.</p>
            <p style="margin:0 0 10px 0;color:#334155;">Further information regarding the event, rules, guidelines, reporting time, and other instructions will be communicated to you through email.</p>
            <p style="margin:0 0 10px 0;color:#334155;">Please keep this email for your future reference and ensure that all team members are informed about the event details.</p>
            <p style="margin:0 0 10px 0;color:#334155;">Thank you for participating in <strong style="color:#0f172a;">XPLOITX 3rd Edition CTF</strong>.</p>
            <p style="margin:0 0 18px 0;color:#334155;">We look forward to welcoming your team and wish you the very best for the competition!</p>

            <div style="border-top:1px solid #e2e8f0;padding-top:14px;color:#64748b;font-size:13px;">
                <div style="margin-bottom:6px;">Regards,</div>
                <div style="color:#065f46;font-weight:800;font-size:14px;">Team XploitX</div>
                <div style="color:#0f172a;font-weight:600;">Department of Cybersecurity</div>
                <div>Prathyusha Engineering College</div>
                <div>Tiruvallur, Tamil Nadu</div>
            </div>
        </div>
        ${getEmailFooterHtml(true)}
    `, `XPLOITX 3rd Edition CTF - Team Confirmed (${team.team_id})`);

    const text = [
        `Dear ${leaderName},`,
        '',
        'Greetings from Team XploitX!',
        '',
        'We are pleased to inform you that your payment for XPLOITX 3rd Edition CTF has been successfully verified.',
        '',
        'Your team’s registration is now officially confirmed for the event.',
        '',
        'TEAM & REGISTRATION DETAILS',
        `Team ID: ${team.team_id}`,
        `Team Name: ${team.name}`,
        `Team Leader: ${leaderName}`,
        `Payment Reference: ${paymentRef}`,
        'Payment Status: VERIFIED',
        'Registration Status: CONFIRMED',
        '',
        'TEAM MEMBERS',
        membersTextList,
        '',
        'EVENT DETAILS',
        'Event: XPLOITX 3rd Edition CTF',
        'Date & Time: 10th February 2027, 8:00 AM to 11th February 2027, 2:00 PM',
        'Venue: Prathyusha Engineering College, Tiruvallur',
        'Organized By: Department of Cybersecurity',
        'Institution: Prathyusha Engineering College',
        '',
        'Your payment has been successfully verified, and your team is officially confirmed to participate in XPLOITX 3rd Edition CTF.',
        'Further information regarding the event, rules, guidelines, reporting time, and other instructions will be communicated to you through email.',
        'Please keep this email for your future reference and ensure that all team members are informed about the event details.',
        '',
        'Attached: Official On-Duty (OD) Letter (PDF), Attendance Check-In QR Code (PNG), and XPLOITX 3rd Edition CTF Rules (PDF).',
        '',
        'Thank you for participating in XPLOITX 3rd Edition CTF.',
        'We look forward to welcoming your team and wish you the very best for the competition!',
        '',
        'Regards,',
        'Team XploitX',
        'Department of Cybersecurity',
        'Prathyusha Engineering College',
        'Tiruvallur, Tamil Nadu'
    ].join('\n');

    const res = await sendEmail({
        to: leaderEmail,
        subject: `XPLOITX 3rd Edition CTF - Registration Confirmation, OD Letter, Attendance QR & Rules [${team.team_id}]`,
        text,
        html,
        attachments
    }).catch((err) => ({ success: false, error: err && err.message }));
    const ok = Boolean(res && res.success);
    await logActivity(
        ok ? 'EMAIL DISPATCHED' : 'EMAIL DISPATCH FAILED',
        ok
            ? `Confirmation email (OD Letter, Attendance QR & Rules) sent to "${leaderEmail}" for Team [${team.team_id}]`
            : `Failed to send confirmation email to "${leaderEmail}" for Team [${team.team_id}]${res && res.error ? `: ${res.error}` : ''}`,
        { actor: options.actor || 'Admin', actorRole: 'admin' }
    );
    return ok;
}

async function verifyPaymentAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = req.body && (req.body.teamId || req.body.team_id);
    if (!teamId) return res.status(400).json({ error: 'Team ID is required.' });

    const team = await findTeamById(teamId);
    if (!team) return res.status(404).json({ error: 'Team not found.' });
    if (team.payment_verified === PAYMENT_STATUS.VERIFIED) {
        return res.status(400).json({ error: 'Payment is already verified for this team.' });
    }

    if (isDbMongo()) {
        await models.Team.updateOne(
            { team_id: team.team_id },
            { $set: { payment_verified: PAYMENT_STATUS.VERIFIED, verified_by: req.user.username, verified_at: new Date(), rejection_reason: null } }
        );
    } else {
        await getSqliteDb().run(
            `UPDATE teams SET payment_verified = 1, verified_by = ?, verified_at = datetime('now'), rejection_reason = NULL WHERE team_id = ?`,
            [req.user.username, team.team_id]
        );
    }

    const members = await getTeamMembers(team);
    const odRecord = await ensureApprovedOdRecordForTeam(team, members, req.user.username).catch((err) => {
        console.error('[Verify Payment OD Record Error]:', err.message);
        return null;
    });
    const emailSent = await sendConfirmationEmailToTeam(team, members, {
        actor: req.user.username,
        appUrl: getAppUrl(req),
        odRecord
    });

    await sendTeamNotification(team.team_id, 'Payment Verified', 'Your payment proof was approved. Your team registration is officially confirmed!', 'SUCCESS');
    await logActivity('PAYMENT VERIFIED', `Verified payment for [${team.team_id}] "${team.name}"`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });

    return res.json({
        success: true,
        paymentVerified: true,
        emailSent,
        message: 'Payment verified and registration confirmed.'
    });
}

async function rejectPaymentAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = req.body && (req.body.teamId || req.body.team_id);
    if (!teamId) return res.status(400).json({ error: 'Team ID is required.' });
    const reason = String((req.body && req.body.reason) || 'Unable to match UTR / payment proof with bank settlement.').trim();

    const team = await findTeamById(teamId);
    if (!team) return res.status(404).json({ error: 'Team not found.' });

    if (isDbMongo()) {
        await models.Team.updateOne(
            { team_id: team.team_id },
            { $set: { payment_verified: PAYMENT_STATUS.REJECTED, rejection_reason: reason, verified_by: req.user.username, verified_at: new Date() } }
        );
    } else {
        await getSqliteDb().run(
            `UPDATE teams SET payment_verified = -1, rejection_reason = ?, verified_by = ?, verified_at = datetime('now') WHERE team_id = ?`,
            [reason, req.user.username, team.team_id]
        );
    }

    await revokeApprovedOdLetters(team.team_id, 'Payment verification rejected by administrator.', req.user.username);
    await sendTeamNotification(team.team_id, 'Payment Verification Rejected', `Payment rejected: ${reason}. Re-upload valid proof in Team Portal.`, 'WARNING');
    await logActivity('PAYMENT REJECTED', `Rejected payment for [${team.team_id}]: ${reason}`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });

    return res.json({ success: true, message: 'Payment marked rejected cleanly.' });
}

async function restorePaymentAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = req.body && (req.body.teamId || req.body.team_id);
    if (!teamId) return res.status(400).json({ error: 'Team ID is required.' });

    const team = await findTeamById(teamId);
    if (!team) return res.status(404).json({ error: 'Team not found.' });

    if (isDbMongo()) {
        await models.Team.updateOne(
            { team_id: team.team_id },
            { $set: { payment_verified: PAYMENT_STATUS.PENDING, rejection_reason: null } }
        );
    } else {
        await getSqliteDb().run(
            `UPDATE teams SET payment_verified = 0, rejection_reason = NULL WHERE team_id = ?`,
            [team.team_id]
        );
    }

    await logActivity('PAYMENT RESTORED TO PENDING', `Restored [${team.team_id}] to pending queue`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });
    return res.json({ success: true, message: 'Team restored to pending payment review queue.' });
}

async function resendConfirmationAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = req.body && (req.body.teamId || req.body.team_id);
    if (!teamId) return res.status(400).json({ error: 'Team ID is required.' });
    const team = await findTeamById(teamId);
    if (!team) return res.status(404).json({ error: 'Team not found.' });
    if (team.payment_verified !== PAYMENT_STATUS.VERIFIED) {
        return res.status(400).json({ error: 'Cannot resend confirmation for unverified payment.' });
    }
    if (!isEmailConfigured()) {
        return res.status(503).json({ error: 'Email delivery provider is not configured.' });
    }

    const members = await getTeamMembers(team);
    const sent = await sendConfirmationEmailToTeam(team, members, {
        actor: req.user.username,
        appUrl: getAppUrl(req)
    });
    if (!sent) return res.status(502).json({ error: 'Failed to dispatch confirmation email.' });
    return res.json({ success: true, message: 'Confirmation email resent successfully.' });
}

async function downloadAdminOdPdf(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const team = await findTeamById(req.params.teamId);
    if (!team) return res.status(404).json({ error: 'Team not found.' });

    let approved = null;
    if (isDbMongo()) {
        approved = await models.OdLetter.findOne({ team_id: team.team_id, status: OD_STATUS.APPROVED }).sort({ created_at: -1 }).lean();
    } else {
        approved = await getSqliteDb().get(`SELECT * FROM od_letters WHERE team_id = ? AND status = 'APPROVED' ORDER BY id DESC LIMIT 1`, [team.team_id]);
    }

    if (!approved) {
        return res.status(404).json({ error: 'No approved OD letter exists for this team yet. Approve an OD request first.' });
    }

    const pdfBuffer = await generateODPdfInternal(team, {
        referenceId: approved.reference_id,
        issueDate: approved.reviewed_at || approved.created_at,
        rosterSnapshot: approved.roster_snapshot,
        appUrl: getAppUrl(req)
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="OD_Letter_${team.team_id}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
    return res.send(pdfBuffer);
}

async function deleteTeamAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = req.body && (req.body.teamId || req.body.team_id);
    if (!teamId) return res.status(400).json({ error: 'Team ID is required.' });

    const team = await findTeamById(teamId);
    if (!team) return res.status(404).json({ error: 'Team not found.' });

    if (isDbMongo()) {
        await Promise.all([
            models.Member.deleteMany({ team_id: team.team_id }),
            models.Attendance.deleteMany({ team_id: team.team_id }),
            models.TeamNotification.deleteMany({ team_id: team.team_id }),
            models.TeamMessage.deleteMany({ team_id: team.team_id }),
            models.TeamChangeRequest.deleteMany({ team_id: team.team_id }),
            models.OdLetter.deleteMany({ team_id: team.team_id }),
            models.TechnicalAcknowledgement.deleteMany({ team_id: team.team_id }),
            models.PaymentProofBlob.deleteMany({ team_id: team.team_id }),
            models.Team.deleteOne({ team_id: team.team_id })
        ]);
    } else {
        const db = getSqliteDb();
        await db.run('DELETE FROM members WHERE team_db_id = ?', [team.id]);
        await db.run('DELETE FROM attendance WHERE team_id = ?', [team.team_id]);
        await db.run('DELETE FROM team_notifications WHERE team_id = ?', [team.team_id]);
        await db.run('DELETE FROM team_messages WHERE team_id = ?', [team.team_id]);
        await db.run('DELETE FROM team_change_requests WHERE team_id = ?', [team.team_id]);
        await db.run('DELETE FROM od_letters WHERE team_id = ?', [team.team_id]);
        await db.run('DELETE FROM technical_acknowledgements WHERE team_id = ?', [team.team_id]);
        await db.run('DELETE FROM payment_proof_blobs WHERE team_id = ?', [team.team_id]);
        await db.run('DELETE FROM teams WHERE team_id = ?', [team.team_id]);
    }

    await logActivity('TEAM DELETED', `Permanently removed team [${team.team_id}] "${team.name}"`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });

    return res.json({ success: true, message: `Team ${team.team_id} removed.` });
}

async function listChangeRequestsAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const statusFilter = String((req.query && req.query.status) || 'ALL').trim().toUpperCase();
    let requests = [];

    if (isDbMongo()) {
        const q = ['PENDING', 'APPROVED', 'REJECTED'].includes(statusFilter) ? { status: statusFilter } : {};
        requests = (await models.TeamChangeRequest.find(q).sort({ created_at: -1 }).lean()).map(mapMongoDoc);
    } else {
        const db = getSqliteDb();
        requests = ['PENDING', 'APPROVED', 'REJECTED'].includes(statusFilter)
            ? await db.all('SELECT * FROM team_change_requests WHERE status = ? ORDER BY id DESC', [statusFilter])
            : await db.all('SELECT * FROM team_change_requests ORDER BY id DESC');
        requests = requests.map((r) => ({ ...r, id: String(r.id) }));
    }

    const formatted = requests.map((r) => {
        let parsedData = r.requested_data;
        if (typeof parsedData === 'string') {
            try { parsedData = JSON.parse(parsedData); } catch { parsedData = {}; }
        }
        const summaryParts = [];
        if (r.request_type) summaryParts.push(`Type: ${r.request_type}`);
        if (r.target_member_name) summaryParts.push(`Target: ${r.target_member_name}`);
        if (parsedData && parsedData.teamName) summaryParts.push(`New Team Name: ${parsedData.teamName}`);
        if (parsedData && parsedData.name) summaryParts.push(`Name: ${parsedData.name}`);
        if (parsedData && parsedData.email) summaryParts.push(`Email: ${parsedData.email}`);
        if (parsedData && parsedData.phone) summaryParts.push(`Phone: ${parsedData.phone}`);
        if (parsedData && parsedData.college) summaryParts.push(`College: ${parsedData.college}`);
        if (parsedData && parsedData.reason) summaryParts.push(`Reason: ${parsedData.reason}`);

        return {
            ...r,
            requested_data: parsedData || {},
            requested_by_name: r.requester_name || r.requested_by_name || 'Team Leader',
            details: summaryParts.join(' | ') || String(r.request_type || 'Update')
        };
    });

    return res.json({ success: true, requests: formatted });
}

async function findChangeRequestById(id) {
    if (isDbMongo()) {
        return mapMongoDoc(await models.TeamChangeRequest.findById(id).lean().catch(() => null));
    }
    const db = getSqliteDb();
    if (db) {
        const row = await db.get('SELECT * FROM team_change_requests WHERE id = ?', [id]);
        return row ? { ...row, id: String(row.id) } : null;
    }
    return null;
}

async function approveChangeRequestAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const cr = await findChangeRequestById(req.params.id);
    if (!cr) return res.status(404).json({ error: 'Change request not found.' });
    if (cr.status !== 'PENDING') return res.status(400).json({ error: 'Change request already processed.' });

    const team = await findTeamById(cr.team_id);
    if (!team) return res.status(404).json({ error: 'Team not found.' });
    const members = await getTeamMembers(team);

    let payload = {};
    try { payload = JSON.parse(cr.requested_data || '{}'); } catch {}
    const rType = cr.request_type;

    if (rType === 'UPDATE_MEMBER' && cr.target_member_id) {
        if (isDbMongo()) {
            await models.Member.updateOne(
                { _id: cr.target_member_id, team_id: team.team_id },
                {
                    $set: {
                        ...(payload.name ? { name: payload.name } : {}),
                        ...(payload.email ? { email: String(payload.email).toLowerCase() } : {}),
                        ...(payload.phone ? { phone: payload.phone } : {}),
                        ...(payload.college ? { college: payload.college } : {}),
                        ...(payload.department ? { department: payload.department } : {}),
                        ...(payload.year ? { year: payload.year } : {}),
                        ...(payload.register_no ? { register_no: payload.register_no } : {})
                    }
                }
            );
        } else {
            const existing = await getSqliteDb().get('SELECT * FROM members WHERE id = ? AND team_db_id = ?', [cr.target_member_id, team.id]);
            if (existing) {
                await getSqliteDb().run(
                    `UPDATE members SET name = ?, email = ?, phone = ?, college = ?, department = ?, year = ?, register_no = ?
                     WHERE id = ? AND team_db_id = ?`,
                    [
                        payload.name || existing.name,
                        payload.email ? String(payload.email).toLowerCase() : existing.email,
                        payload.phone || existing.phone,
                        payload.college || existing.college,
                        payload.department || existing.department,
                        payload.year || existing.year,
                        payload.register_no || existing.register_no,
                        cr.target_member_id,
                        team.id
                    ]
                );
            }
        }
    } else if (rType === 'ADD_MEMBER') {
        if (members.length >= TEAM_LIMITS.MAX_MEMBERS) {
            return res.status(400).json({ error: 'Team already at maximum capacity.' });
        }
        const leader = members[0] || {};
        if (isDbMongo()) {
            await models.Member.create({
                team_id: team.team_id,
                name: payload.name,
                age: payload.age || 20,
                email: String(payload.email || '').toLowerCase(),
                phone: payload.phone || '',
                whatsapp: payload.whatsapp || payload.phone || '',
                college: payload.college || leader.college || '',
                district: payload.district || leader.district || '',
                department: payload.department || 'Cyber Security',
                year: payload.year || '3rd Year',
                register_no: payload.register_no || '',
                country: payload.country || 'India',
                role: 'MEMBER'
            });
        } else {
            await getSqliteDb().run(
                `INSERT INTO members (team_db_id, name, age, email, phone, whatsapp, college, district, department, year, register_no, country, role)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MEMBER')`,
                [
                    team.id, payload.name, payload.age || 20, String(payload.email || '').toLowerCase(),
                    payload.phone || '', payload.whatsapp || payload.phone || '',
                    payload.college || leader.college || '', payload.district || leader.district || '',
                    payload.department || 'Cyber Security', payload.year || '3rd Year',
                    payload.register_no || '', payload.country || 'India'
                ]
            );
        }
    } else if (rType === 'REMOVE_MEMBER' && cr.target_member_id) {
        if (members.length <= TEAM_LIMITS.MIN_MEMBERS) {
            return res.status(400).json({ error: 'Cannot remove final squad member.' });
        }
        if (isDbMongo()) {
            await models.Member.deleteOne({ _id: cr.target_member_id, team_id: team.team_id, role: { $ne: 'LEADER' } });
        } else {
            await getSqliteDb().run(`DELETE FROM members WHERE id = ? AND team_db_id = ? AND UPPER(role) != 'LEADER'`, [cr.target_member_id, team.id]);
        }
    } else if ((rType === 'UPDATE_TEAM_NAME' || rType === 'TEAM_NAME') && payload.teamName) {
        const cleanName = String(payload.teamName).trim();
        if (isDbMongo()) {
            await models.Team.updateOne({ team_id: team.team_id }, { $set: { name: cleanName, name_lower: cleanName.toLowerCase() } });
            await models.Attendance.updateOne({ team_id: team.team_id }, { $set: { team_name: cleanName } });
        } else {
            await getSqliteDb().run('UPDATE teams SET name = ? WHERE team_id = ?', [cleanName, team.team_id]);
            await getSqliteDb().run('UPDATE attendance SET team_name = ? WHERE team_id = ?', [cleanName, team.team_id]);
        }
    }

    const notes = (req.body && req.body.notes) || '';
    if (isDbMongo()) {
        await models.TeamChangeRequest.updateOne(
            { _id: cr._id || cr.id },
            { $set: { status: 'APPROVED', admin_notes: notes, reviewed_by: req.user.username, reviewed_at: new Date() } }
        );
    } else {
        await getSqliteDb().run(
            `UPDATE team_change_requests SET status = 'APPROVED', admin_notes = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?`,
            [notes, req.user.username, cr.id]
        );
    }

    await revokeApprovedOdLetters(team.team_id, `Approved change request #${cr.id} modified squad details.`, req.user.username);
    await sendTeamNotification(team.team_id, 'Change Request Approved', `Your ${rType} request has been approved and applied.`, 'SUCCESS');
    await logActivity('CHANGE REQUEST APPROVED', `Approved ${rType} #${cr.id} for [${team.team_id}]`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });

    return res.json({ success: true, status: 'APPROVED' });
}

async function rejectChangeRequestAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const cr = await findChangeRequestById(req.params.id);
    if (!cr) return res.status(404).json({ error: 'Change request not found.' });
    if (cr.status !== 'PENDING') return res.status(400).json({ error: 'Change request already processed.' });

    const notes = String((req.body && (req.body.notes || req.body.reason)) || 'Rejected by administrator.').trim();
    if (isDbMongo()) {
        await models.TeamChangeRequest.updateOne(
            { _id: cr._id || cr.id },
            { $set: { status: 'REJECTED', admin_notes: notes, reviewed_by: req.user.username, reviewed_at: new Date() } }
        );
    } else {
        await getSqliteDb().run(
            `UPDATE team_change_requests SET status = 'REJECTED', admin_notes = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?`,
            [notes, req.user.username, cr.id]
        );
    }

    await sendTeamNotification(cr.team_id, 'Change Request Rejected', `Your ${cr.request_type} request was rejected: ${notes}`, 'WARNING');
    await logActivity('CHANGE REQUEST REJECTED', `Rejected ${cr.request_type} #${cr.id} for [${cr.team_id}]`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });
    return res.json({ success: true, status: 'REJECTED' });
}

async function getAdminCommTeams(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teams = await getAllTeamsData();
    let msgSummary = new Map();

    if (isDbMongo()) {
        const msgs = await models.TeamMessage.find().sort({ created_at: 1 }).lean();
        for (const m of msgs) {
            const entry = msgSummary.get(m.team_id) || { unreadCount: 0, lastMessageAt: null };
            if (m.sender_type === 'TEAM' && !m.is_read) entry.unreadCount++;
            entry.lastMessageAt = m.created_at;
            msgSummary.set(m.team_id, entry);
        }
    } else {
        const msgs = await getSqliteDb().all('SELECT team_id, sender_type, is_read, created_at FROM team_messages ORDER BY id ASC');
        for (const m of msgs) {
            const entry = msgSummary.get(m.team_id) || { unreadCount: 0, lastMessageAt: null };
            if (m.sender_type === 'TEAM' && !m.is_read) entry.unreadCount++;
            entry.lastMessageAt = m.created_at;
            msgSummary.set(m.team_id, entry);
        }
    }

    const result = teams.map((t) => {
        const meta = msgSummary.get(t.team_id) || { unreadCount: 0, lastMessageAt: null };
        return {
            team_id: t.team_id,
            name: t.name,
            email: t.email,
            payment_verified: t.payment_verified,
            unread_count: meta.unreadCount,
            last_message_at: meta.lastMessageAt
        };
    });

    return res.json({ success: true, teams: result });
}

async function getAdminTeamMessages(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teamId = String(req.params.teamId || '').trim().toUpperCase();
    let rows = [];

    if (isDbMongo()) {
        rows = (await models.TeamMessage.find({ team_id: teamId }).sort({ created_at: 1 }).lean()).map(mapMongoDoc);
        await models.TeamMessage.updateMany({ team_id: teamId, sender_type: 'TEAM', is_read: 0 }, { $set: { is_read: 1 } });
    } else {
        const db = getSqliteDb();
        rows = await db.all('SELECT * FROM team_messages WHERE team_id = ? ORDER BY id ASC', [teamId]);
        await db.run(`UPDATE team_messages SET is_read = 1 WHERE team_id = ? AND sender_type = 'TEAM'`, [teamId]);
    }

    return res.json({
        success: true,
        messages: rows.map((m) => ({ ...m, message_text: decryptMessagePayload(m.message_text) }))
    });
}

async function postAdminTeamMessage(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const parsed = teamMessageSchema.safeParse(req.body || {});
    if (!parsed.success || !parsed.data.teamId) {
        return res.status(400).json({ error: parsed.success ? 'Team ID is required.' : parsed.error.issues[0].message });
    }

    const encryptedText = encryptMessagePayload(parsed.data.messageText);
    const idempotencyKey = parsed.data.idempotencyKey || String(req.headers['x-idempotency-key'] || '').trim() || null;

    if (isDbMongo()) {
        if (idempotencyKey) {
            const dup = await models.TeamMessage.findOne({ idempotency_key: idempotencyKey }).lean();
            if (dup) return res.json({ success: true, duplicate: true, message: { ...mapMongoDoc(dup), message_text: decryptMessagePayload(dup.message_text) } });
        }
        const doc = await models.TeamMessage.create({
            team_id: parsed.data.teamId,
            sender_type: 'ADMIN',
            sender_name: req.user.username,
            sender_role: req.user.role,
            message_text: encryptedText,
            category: parsed.data.category,
            is_read: 0,
            ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
            created_at: new Date()
        });
        await sendTeamNotification(parsed.data.teamId, 'New Message from Organizers', 'You received a new reply in Team Portal Communications.', 'INFO');
        return res.status(201).json({ success: true, message: { ...mapMongoDoc(doc.toObject()), message_text: parsed.data.messageText } });
    }

    const db = getSqliteDb();
    if (idempotencyKey) {
        const dup = await db.get('SELECT * FROM team_messages WHERE idempotency_key = ?', [idempotencyKey]);
        if (dup) return res.json({ success: true, duplicate: true, message: { ...dup, message_text: decryptMessagePayload(dup.message_text) } });
    }
    const ins = await db.run(
        `INSERT INTO team_messages (team_id, sender_type, sender_name, sender_role, message_text, category, is_read, idempotency_key)
         VALUES (?, 'ADMIN', ?, ?, ?, ?, 0, ?)`,
        [parsed.data.teamId, req.user.username, req.user.role, encryptedText, parsed.data.category, idempotencyKey]
    );
    const created = await db.get('SELECT * FROM team_messages WHERE id = ?', [ins.lastID]);
    await sendTeamNotification(parsed.data.teamId, 'New Message from Organizers', 'You received a new reply in Team Portal Communications.', 'INFO');
    return res.status(201).json({ success: true, message: { ...created, message_text: parsed.data.messageText } });
}

async function listAnnouncementsAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const search = String((req.query && req.query.search) || '').trim().toLowerCase();

    let rows = [];
    if (isDbMongo()) {
        const [anns, reads] = await Promise.all([
            models.Announcement.find().sort({ is_urgent: -1, created_at: -1 }).lean(),
            models.AnnouncementRead.find().lean()
        ]);
        const readCounts = new Map();
        for (const r of reads) {
            readCounts.set(String(r.announcement_id), (readCounts.get(String(r.announcement_id)) || 0) + 1);
        }
        rows = anns.map((a) => ({
            ...mapMongoDoc(a),
            read_count: readCounts.get(String(a._id)) || 0
        }));
    } else {
        const db = getSqliteDb();
        const anns = await db.all('SELECT * FROM announcements ORDER BY is_urgent DESC, id DESC');
        const reads = await db.all('SELECT announcement_id, COUNT(*) as cnt FROM announcement_reads GROUP BY announcement_id');
        const readMap = new Map(reads.map((r) => [String(r.announcement_id), r.cnt]));
        rows = anns.map((a) => ({
            ...a,
            id: String(a.id),
            read_count: readMap.get(String(a.id)) || 0
        }));
    }

    if (search) {
        rows = rows.filter((a) => `${a.title} ${a.content} ${a.category}`.toLowerCase().includes(search));
    }

    return res.json({ success: true, announcements: rows });
}

async function getAnnouncementByIdAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const id = String(req.params.id || '').trim();
    if (isDbMongo()) {
        const doc = await models.Announcement.findById(id).lean().catch(() => null);
        if (!doc) return res.status(404).json({ error: 'Announcement not found.' });
        const reads = await models.AnnouncementRead.find({ announcement_id: String(doc._id) }).lean();
        return res.json({ success: true, announcement: mapMongoDoc(doc), reads });
    }
    const db = getSqliteDb();
    const row = await db.get('SELECT * FROM announcements WHERE id = ?', [id]);
    if (!row) return res.status(404).json({ error: 'Announcement not found.' });
    const reads = await db.all('SELECT * FROM announcement_reads WHERE announcement_id = ?', [id]);
    return res.json({ success: true, announcement: { ...row, id: String(row.id) }, reads });
}

async function createAnnouncementAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const parsed = announcementSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0].message });

    const { title, content, category, targetAudience, isUrgent, idempotencyKey } = parsed.data;
    const key = idempotencyKey || String(req.headers['x-idempotency-key'] || '').trim() || null;

    if (isDbMongo()) {
        if (key) {
            const dup = await models.Announcement.findOne({ idempotency_key: key }).lean();
            if (dup) return res.json({ success: true, duplicate: true, announcement: mapMongoDoc(dup) });
        }
        const doc = await models.Announcement.create({
            title,
            content,
            category,
            target_audience: targetAudience,
            author_name: req.user.username,
            is_urgent: isUrgent ? 1 : 0,
            ...(key ? { idempotency_key: key } : {}),
            created_at: new Date()
        });
        await logActivity('ANNOUNCEMENT PUBLISHED', `Published announcement "${title}" to ${targetAudience}`, {
            actor: req.user.username,
            actorRole: req.user.role,
            ip: extractClientIp(req)
        });
        return res.status(201).json({ success: true, announcement: mapMongoDoc(doc.toObject()) });
    }

    const db = getSqliteDb();
    if (key) {
        const dup = await db.get('SELECT * FROM announcements WHERE idempotency_key = ?', [key]);
        if (dup) return res.json({ success: true, duplicate: true, announcement: { ...dup, id: String(dup.id) } });
    }
    const ins = await db.run(
        `INSERT INTO announcements (title, content, category, target_audience, author_name, is_urgent, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [title, content, category, targetAudience, req.user.username, isUrgent ? 1 : 0, key]
    );
    const created = await db.get('SELECT * FROM announcements WHERE id = ?', [ins.lastID]);
    await logActivity('ANNOUNCEMENT PUBLISHED', `Published announcement "${title}" to ${targetAudience}`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });
    return res.status(201).json({ success: true, announcement: { ...created, id: String(created.id) } });
}

async function deleteAnnouncementAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const id = String(req.params.id || '').trim();
    if (isDbMongo()) {
        await models.Announcement.deleteOne({ _id: id }).catch(() => {});
        await models.AnnouncementRead.deleteMany({ announcement_id: id }).catch(() => {});
    } else {
        const db = getSqliteDb();
        await db.run('DELETE FROM announcement_reads WHERE announcement_id = ?', [id]);
        await db.run('DELETE FROM announcements WHERE id = ?', [id]);
    }
    return res.json({ success: true });
}

function isAdministratorUsername(user) {
    return String((user && user.username) || '').trim().toLowerCase() === 'administrator';
}

function classifyLogSource(row) {
    const action = String((row && row.action) || '').toUpperCase();
    const role = String((row && row.actor_role) || '').toLowerCase();
    if (action.startsWith('ATTENDANCE') || role === 'attendance') {
        return 'xploitx-attendance.vercel.app';
    }
    if (
        action.startsWith('OPS ') ||
        action.startsWith('ANNOUNCEMENT') ||
        action.startsWith('TASK') ||
        action.startsWith('MILESTONE') ||
        action.startsWith('DAILY REPORT') ||
        action.startsWith('EXPENSE')
    ) {
        return 'xploitx-dashboard.vercel.app';
    }
    if (
        action.includes('OTP') ||
        action.startsWith('EMAIL') ||
        action.includes('REGISTERED') ||
        action.includes('REGISTRATION') ||
        action.startsWith('INTERNATIONAL') ||
        action.startsWith('PORTAL ') ||
        action === 'OD LETTER DOWNLOADED' ||
        action.startsWith('HONEYPOT')
    ) {
        return 'xploitxctf.me';
    }
    return 'Admin Console';
}

async function getActivityLogsAdmin(req, res) {
    if (!isAdministratorUsername(req.user)) {
        return res.status(403).json({ error: 'Access denied: Activity logs are restricted to the Administrator login only.' });
    }
    if (!isDbMongo() && !getSqliteDb()) {
        const mem = (global.__xploitxMemoryLogs || []).map((r) => ({ ...r, source: classifyLogSource(r) }));
        return res.json({ success: true, logs: mem, log: mem.map((r) => r.formatted || `[${r.timestamp || ''}] ${r.action || 'LOG'}: ${r.details || ''}`).join('\n') });
    }
    const includeHoneypot = String((req.query && req.query.includeHoneypot) || '').toLowerCase() === 'true';
    let rows = [];
    if (isDbMongo()) {
        const query = includeHoneypot ? {} : { action: { $ne: 'HONEYPOT INTERCEPT' } };
        const [opLogs, attAuditRows, verifiedEmailRows, activeOtpRows, activePhoneOtpRows] = await Promise.all([
            ActivityLog.find(query).sort({ created_at: -1, _id: -1 }).limit(1000).lean(),
            mongoose.connection.db
                ? mongoose.connection.db.collection('attendanceauditlogs').find({}).sort({ created_at: -1, _id: -1 }).limit(100).toArray().catch(() => [])
                : Promise.resolve([]),
            mongoose.connection.db
                ? mongoose.connection.db.collection('verifiedemails').find({}).sort({ verified_at: -1, _id: -1 }).limit(100).toArray().catch(() => [])
                : Promise.resolve([]),
            models.Otp
                ? models.Otp.find({}).sort({ last_sent_at: -1, created_at: -1, _id: -1 }).limit(50).lean().catch(() => [])
                : Promise.resolve([]),
            mongoose.connection.db
                ? mongoose.connection.db.collection('phoneotps').find({}).sort({ last_sent_at: -1, created_at: -1, _id: -1 }).limit(50).toArray().catch(() => [])
                : Promise.resolve([])
        ]);

        const mappedOp = opLogs.map((doc) => {
            const mapped = mapMongoDoc(doc);
            return { ...mapped, source: classifyLogSource(mapped) };
        });

        const mappedAttAudit = attAuditRows.map((row) => {
            const ts = row.created_at
                ? new Date(row.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }).replace(',', '') + ' IST'
                : '';
            const actor = row.marked_by || 'Attendance Portal';
            const details = `Team [${row.team_id || '-'}] attendance ${row.status || 'UPDATED'} (${row.present_count ?? 0}/${row.total_count ?? 0})`;
            return {
                id: String(row._id || ''),
                timestamp: ts,
                actor,
                actor_role: 'attendance',
                action: 'ATTENDANCE AUDIT',
                details,
                source: 'xploitx-attendance.vercel.app',
                formatted: `[${ts}] [ATTENDANCE AUDIT] [${actor}] ${details}`,
                created_at: row.created_at || new Date(0)
            };
        });

        const existingOtpLogs = mappedOp
            .filter((r) => String(r.action || '').toUpperCase().includes('OTP'))
            .map((r) => ({
                details: String(r.details || '').toLowerCase(),
                time: r.created_at ? new Date(r.created_at).getTime() : 0
            }));

        const mappedVerifiedEmails = verifiedEmailRows
            .filter((row) => {
                const em = String(row.email || '').toLowerCase();
                if (!em) return false;
                const vTime = row.verified_at ? new Date(row.verified_at).getTime() : 0;
                return !existingOtpLogs.some(
                    (o) => o.details.includes(em) && Math.abs(o.time - vTime) < 5 * 60 * 1000
                );
            })
            .map((row) => {
                const ts = row.verified_at
                    ? new Date(row.verified_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }).replace(',', '') + ' IST'
                    : '';
                const details = `Email address "${row.email}" verified via OTP`;
                return {
                    id: String(row._id || ''),
                    timestamp: ts,
                    actor: row.email || 'SYSTEM',
                    actor_role: 'system',
                    action: 'OTP VERIFIED',
                    details,
                    source: 'xploitxctf.me',
                    formatted: `[${ts}] [OTP VERIFIED] [${row.email || 'SYSTEM'}] ${details}`,
                    created_at: row.verified_at || new Date(0)
                };
            });

        const mapActiveOtp = (row, channel) => {
            const target = row.email || row.phone || 'Unknown';
            const when = row.last_sent_at || row.created_at || new Date();
            const ts = new Date(when).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }).replace(',', '') + ' IST';
            const purpose = row.purpose || 'verification';
            const details = `Active ${channel} OTP (${purpose}) pending for "${target}" (attempts: ${row.attempts || 0})`;
            return {
                id: String(row._id || ''),
                timestamp: ts,
                actor: target,
                actor_role: 'system',
                action: 'OTP PENDING',
                details,
                source: 'xploitxctf.me',
                formatted: `[${ts}] [OTP PENDING] [${target}] ${details}`,
                created_at: when
            };
        };

        const mappedActiveOtps = [
            ...activeOtpRows.map((r) => mapActiveOtp(r, 'email')),
            ...activePhoneOtpRows.map((r) => mapActiveOtp(r, 'phone'))
        ];

        rows = [...mappedOp, ...mappedAttAudit, ...mappedVerifiedEmails, ...mappedActiveOtps].sort(
            (a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0)
        );
    } else {
        const db = getSqliteDb();
        const rawRows = await db.all('SELECT * FROM activity_logs ORDER BY id DESC LIMIT 1000');
        const activeOtps = await db.all('SELECT email, purpose, attempts, last_sent_at, created_at FROM otps ORDER BY id DESC LIMIT 50').catch(() => []);
        const mappedSqliteOtps = activeOtps.map((r) => {
            const target = r.email || 'Unknown';
            const when = r.last_sent_at || r.created_at || '';
            const details = `Active email OTP (${r.purpose || 'verification'}) pending for "${target}" (attempts: ${r.attempts || 0})`;
            return {
                timestamp: when,
                actor: target,
                actor_role: 'system',
                action: 'OTP PENDING',
                details,
                source: 'xploitxctf.me',
                formatted: `[${when}] [OTP PENDING] [${target}] ${details}`,
                created_at: when
            };
        });
        rows = [
            ...rawRows
                .filter((r) => includeHoneypot || String(r.action || '').toUpperCase() !== 'HONEYPOT INTERCEPT')
                .map((r) => ({ ...r, source: classifyLogSource(r) })),
            ...mappedSqliteOtps
        ].sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    }
    const logText = rows.map((r) => r.formatted || `[${r.timestamp || r.created_at || ''}] [${r.action || 'LOG'}] [${r.actor || 'SYSTEM'}] ${r.details || ''}`).join('\n');
    return res.json({ success: true, logs: rows, log: logText });
}

async function clearActivityLogsAdmin(req, res) {
    if (!isAdministratorUsername(req.user)) {
        return res.status(403).json({ error: 'Access denied: Activity logs are restricted to the Administrator login only.' });
    }
    checkProductionSafety('clear_activity_log', true);
    if (isDbMongo()) await ActivityLog.deleteMany({});
    const db = getSqliteDb();
    if (db) await db.run('DELETE FROM activity_logs');
    global.__xploitxMemoryLogs = [];
    await logActivity('AUDIT LOG CLEARED', `Cleared by ${req.user.username}`, { actor: req.user.username, actorRole: req.user.role });
    return res.json({ success: true });
}

async function exportDatabaseBackupAdmin(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const teams = await getAllTeamsData();
    const sanitized = teams.map((t) => ({
        team_id: t.team_id,
        name: t.name,
        email: t.email,
        event: t.event,
        participation_type: t.participation_type,
        transaction_id: t.transaction_id,
        payment_verified: t.payment_verified,
        amount_inr: t.amount_inr,
        created_at: t.created_at,
        members: (t.members || []).map((m) => ({
            name: m.name,
            email: m.email,
            phone: m.phone,
            college: m.college,
            department: m.department,
            year: m.year,
            register_no: m.register_no,
            role: m.role,
            attendance_status: m.attendance_status
        }))
    }));
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="xploitx_registry_backup_${Date.now()}.json"`);
    res.setHeader('Cache-Control', 'private, no-cache, no-store');
    return res.json({ exportedAt: new Date().toISOString(), exportedBy: req.user.username, teamCount: sanitized.length, teams: sanitized });
}

module.exports = {
    adminLogin,
    adminVerifyMfa,
    setupAdminMfa,
    adminLogout,
    verifyAdminSession,
    listOperators,
    createOperator,
    getAdminDashboardData,
    getTeamByIdAdmin,
    listSponsorsAdmin,
    getRegistrationCountAdmin,
    updateTeamPostHandler,
    verifyPaymentAdmin,
    rejectPaymentAdmin,
    restorePaymentAdmin,
    resendConfirmationAdmin,
    sendConfirmationEmailToTeam,
    downloadAdminOdPdf,
    deleteTeamAdmin,
    listChangeRequestsAdmin,
    approveChangeRequestAdmin,
    rejectChangeRequestAdmin,
    getAdminCommTeams,
    getAdminTeamMessages,
    postAdminTeamMessage,
    listAnnouncementsAdmin,
    getAnnouncementByIdAdmin,
    createAnnouncementAdmin,
    deleteAnnouncementAdmin,
    getActivityLogsAdmin,
    clearActivityLogsAdmin,
    exportDatabaseBackupAdmin
};
