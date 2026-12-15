'use strict';

const { isDbMongo, getSqliteDb } = require('../config/database');
const {
    Team,
    Member,
    Attendance,
    RegistrationDraft,
    TechnicalAcknowledgement,
    TeamChangeRequest,
    TeamNotification,
    TeamMessage,
    Announcement,
    AnnouncementRead,
    OdLetter,
    PaymentProofBlob,
    InternationalInterest
} = require('../models/mongooseModels');
const { escapeRegex } = require('../security/sanitize');
const { normalizePhoneDigits } = require('../../../shared/validators');
const { EVENT_INFO } = require('../../../shared/constants');
const { decryptAtRest } = require('../utils/decryptField');

function decryptTeamFields(team) {
    if (!team) return null;
    const out = {
        ...team,
        transaction_id: decryptAtRest(team.transaction_id)
    };
    if (out.payment_proof_data) {
        out.payment_proof_data = decryptAtRest(out.payment_proof_data);
    }
    return out;
}

function decryptMemberFields(member) {
    if (!member) return null;
    return {
        ...member,
        register_no: decryptAtRest(member.register_no)
    };
}

function mapSqliteTeam(row) {
    if (!row) return null;
    return decryptTeamFields({
        ...row,
        id: String(row.id)
    });
}

function mapMongoDoc(doc) {
    if (!doc) return null;
    const obj = { ...doc };
    if (obj._id !== undefined && obj.id === undefined) {
        obj.id = String(obj._id);
    }
    return obj;
}

async function findTeamById(teamId) {
    const cleanId = String(teamId || '').trim();
    if (!cleanId) return null;
    if (isDbMongo()) {
        const team = await Team.findOne({ team_id: new RegExp(`^${escapeRegex(cleanId)}$`, 'i') }).lean();
        return decryptTeamFields(mapMongoDoc(team));
    }
    const db = getSqliteDb();
    if (db) {
        return mapSqliteTeam(await db.get('SELECT * FROM teams WHERE UPPER(team_id) = UPPER(?)', [cleanId]));
    }
    return null;
}

async function findTeamByName(name) {
    const clean = String(name || '').trim();
    if (!clean) return null;
    if (isDbMongo()) {
        return decryptTeamFields(mapMongoDoc(await Team.findOne({ name: new RegExp(`^${escapeRegex(clean)}$`, 'i') }).lean()));
    }
    const db = getSqliteDb();
    if (db) {
        return mapSqliteTeam(await db.get('SELECT * FROM teams WHERE LOWER(name) = LOWER(?)', [clean]));
    }
    return null;
}

async function findTeamByUTR(utr) {
    const clean = String(utr || '').trim();
    if (!clean) return null;
    if (isDbMongo()) {
        return decryptTeamFields(mapMongoDoc(await Team.findOne({ transaction_id: new RegExp(`^${escapeRegex(clean)}$`, 'i') }).lean()));
    }
    const db = getSqliteDb();
    if (db) {
        return mapSqliteTeam(await db.get('SELECT * FROM teams WHERE LOWER(transaction_id) = LOWER(?)', [clean]));
    }
    return null;
}

async function findRegistrationByEmail(email) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail) return null;

    if (isDbMongo()) {
        const team = await Team.findOne({ email: new RegExp(`^${escapeRegex(cleanEmail)}$`, 'i') }).lean();
        if (team) {
            return { registered: true, teamId: team.team_id, teamName: team.name, role: 'LEADER', email: team.email };
        }
        const member = await Member.findOne({ email: new RegExp(`^${escapeRegex(cleanEmail)}$`, 'i') }).lean();
        if (member) {
            const parent = await Team.findOne({ team_id: member.team_id }).lean();
            return {
                registered: true,
                teamId: member.team_id,
                teamName: parent ? parent.name : member.team_id,
                role: member.role || 'MEMBER',
                email: member.email
            };
        }
        return null;
    }

    const db = getSqliteDb();
    if (db) {
        const team = await db.get('SELECT team_id, name, email FROM teams WHERE LOWER(email) = ?', [cleanEmail]);
        if (team) {
            return { registered: true, teamId: team.team_id, teamName: team.name, role: 'LEADER', email: team.email };
        }
        const member = await db.get(
            `SELECT m.email, m.role, t.team_id, t.name as team_name
             FROM members m
             LEFT JOIN teams t ON m.team_db_id = t.id
             WHERE LOWER(m.email) = ?`,
            [cleanEmail]
        );
        if (member) {
            return {
                registered: true,
                teamId: member.team_id,
                teamName: member.team_name || member.team_id,
                role: member.role || 'MEMBER',
                email: member.email
            };
        }
    }
    return null;
}

async function findRegistrationByPhone(phone) {
    const clean10 = normalizePhoneDigits(phone, { stripCountryCode91: true });
    if (!clean10 || clean10.length < 7) return null;
    const regexSuffix = new RegExp(`${escapeRegex(clean10)}$`);

    if (isDbMongo()) {
        const member = await Member.findOne({
            $or: [{ phone: regexSuffix }, { whatsapp: regexSuffix }]
        }).lean();
        if (member) {
            return { registered: true, role: member.role || 'MEMBER', teamId: member.team_id };
        }
        const att = await Attendance.findOne({ team_leader_phone: regexSuffix }).lean();
        if (att) {
            return { registered: true, role: 'LEADER', teamId: att.team_id };
        }
        return null;
    }

    const db = getSqliteDb();
    if (db) {
        const member = await db.get(
            `SELECT m.id, m.role, t.team_id FROM members m LEFT JOIN teams t ON m.team_db_id = t.id
             WHERE m.phone LIKE '%' || ? OR m.whatsapp LIKE '%' || ?`,
            [clean10, clean10]
        );
        if (member) {
            return { registered: true, role: member.role || 'MEMBER', teamId: member.team_id };
        }
        const att = await db.get(`SELECT team_id FROM attendance WHERE team_leader_phone LIKE '%' || ?`, [clean10]);
        if (att) {
            return { registered: true, role: 'LEADER', teamId: att.team_id };
        }
    }
    return null;
}

async function getTeamMembers(team) {
    if (!team) return [];
    if (isDbMongo()) {
        const rows = await Member.find({ team_id: team.team_id }).lean();
        return rows.map((m) => decryptMemberFields({ ...m, id: String(m._id) }));
    }
    const db = getSqliteDb();
    if (db) {
        const rows = await db.all('SELECT * FROM members WHERE team_db_id = ? ORDER BY id ASC', [team.id]);
        return rows.map((m) => decryptMemberFields({ ...m, id: String(m.id) }));
    }
    return [];
}

async function getTeamDataWithMembers(teamId) {
    const team = await findTeamById(teamId);
    if (!team) return null;

    const members = await getTeamMembers(team);
    let attendance = null;
    if (isDbMongo()) {
        attendance = mapMongoDoc(await Attendance.findOne({ team_id: team.team_id }).lean());
    } else {
        const db = getSqliteDb();
        if (db) {
            attendance = await db.get('SELECT * FROM attendance WHERE team_id = ?', [team.team_id]);
        }
    }

    return { team, members, attendance };
}

async function getAllTeamsData() {
    if (isDbMongo()) {
        const [teams, allMembers, allAttendance] = await Promise.all([
            Team.find().sort({ created_at: -1 }).lean(),
            Member.find().lean(),
            Attendance.find().lean()
        ]);

        const memberMap = new Map();
        for (const m of allMembers) {
            const key = m.team_id;
            if (!memberMap.has(key)) memberMap.set(key, []);
            memberMap.get(key).push(decryptMemberFields({ ...m, id: String(m._id) }));
        }

        const attMap = new Map();
        for (const a of allAttendance) {
            attMap.set(a.team_id, a);
        }

        return teams.map((t) => {
            const members = memberMap.get(t.team_id) || [];
            const att = attMap.get(t.team_id);
            const leader = members.find((m) => m.role === 'LEADER') || members[0];
            return decryptTeamFields({
                ...t,
                id: String(t._id),
                members,
                leader_name: leader ? leader.name : t.name,
                leader_phone: leader ? leader.phone : (att ? att.team_leader_phone : ''),
                attendance_status: att ? att.status : 'ABSENT',
                entry_time: att ? att.entry_time : null
            });
        }).sort((a, b) => String(a.team_id || '').localeCompare(String(b.team_id || ''), undefined, { numeric: true, sensitivity: 'base' }));
    }

    const db = getSqliteDb();
    if (db) {
        const [teams, allMembers, allAttendance] = await Promise.all([
            db.all('SELECT * FROM teams ORDER BY id DESC'),
            db.all('SELECT * FROM members ORDER BY id ASC'),
            db.all('SELECT * FROM attendance')
        ]);

        const memberMap = new Map();
        for (const m of allMembers) {
            const key = String(m.team_db_id);
            if (!memberMap.has(key)) memberMap.set(key, []);
            memberMap.get(key).push(decryptMemberFields({ ...m, id: String(m.id) }));
        }

        const attMap = new Map();
        for (const a of allAttendance) {
            attMap.set(a.team_id, a);
        }

        return teams.map((t) => {
            const members = memberMap.get(String(t.id)) || [];
            const att = attMap.get(t.team_id);
            const leader = members.find((m) => m.role === 'LEADER') || members[0];
            return decryptTeamFields({
                ...t,
                id: String(t.id),
                members,
                leader_name: leader ? leader.name : t.name,
                leader_phone: leader ? leader.phone : (att ? att.team_leader_phone : ''),
                attendance_status: att ? att.status : 'ABSENT',
                entry_time: att ? att.entry_time : null
            });
        }).sort((a, b) => String(a.team_id || '').localeCompare(String(b.team_id || ''), undefined, { numeric: true, sensitivity: 'base' }));
    }
    return [];
}

async function getTeamCount() {
    if (isDbMongo()) {
        return await Team.countDocuments();
    }
    const db = getSqliteDb();
    if (db) {
        const res = await db.get('SELECT COUNT(*) as count FROM teams');
        return res ? res.count : 0;
    }
    return 0;
}

async function saveDraft({ draftToken, track, step, formData }) {
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const payload = {
        draft_token: draftToken,
        participation_type: track || 'offline',
        step: step || 1,
        team_name: formData.teamName || '',
        leader_email: (formData.leaderEmail || '').toLowerCase(),
        leader_phone: normalizePhoneDigits(formData.leaderPhone || ''),
        email_verified: formData.emailVerified ? 1 : 0,
        phone_verified: formData.phoneVerified ? 1 : 0,
        terms_version: formData.termsVersion || EVENT_INFO.TERMS_VERSION,
        terms_accepted_at: formData.termsAcceptedAt ? new Date(formData.termsAcceptedAt) : null,
        team_size: parseInt(formData.teamSize || '1', 10) || 1,
        draft_data: JSON.stringify(formData),
        expires_at: expiresAt
    };

    if (isDbMongo()) {
        await RegistrationDraft.findOneAndUpdate(
            { draft_token: draftToken },
            payload,
            { upsert: true, new: true }
        );
        return { draftToken, expiresAt };
    }

    const db = getSqliteDb();
    if (db) {
        await db.run(
            `INSERT INTO registration_drafts (
                draft_token, participation_type, step, team_name, leader_email, leader_phone,
                email_verified, phone_verified, terms_version, terms_accepted_at, team_size, draft_data, expires_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(draft_token) DO UPDATE SET
                participation_type = excluded.participation_type,
                step = excluded.step,
                team_name = excluded.team_name,
                leader_email = excluded.leader_email,
                leader_phone = excluded.leader_phone,
                email_verified = excluded.email_verified,
                phone_verified = excluded.phone_verified,
                terms_version = excluded.terms_version,
                terms_accepted_at = excluded.terms_accepted_at,
                team_size = excluded.team_size,
                draft_data = excluded.draft_data,
                expires_at = excluded.expires_at`,
            [
                payload.draft_token, payload.participation_type, payload.step, payload.team_name,
                payload.leader_email, payload.leader_phone, payload.email_verified, payload.phone_verified,
                payload.terms_version, payload.terms_accepted_at ? payload.terms_accepted_at.toISOString() : null,
                payload.team_size, payload.draft_data, expiresAt.toISOString()
            ]
        );
    }
    return { draftToken, expiresAt };
}

async function getDraft(draftToken) {
    if (!draftToken) return null;
    const now = new Date();
    if (isDbMongo()) {
        const draft = await RegistrationDraft.findOne({ draft_token: draftToken }).lean();
        if (!draft) return null;
        if (new Date(draft.expires_at) < now) {
            await RegistrationDraft.deleteOne({ draft_token: draftToken });
            return { expired: true };
        }
        return {
            expired: false,
            draftToken: draft.draft_token,
            track: draft.participation_type,
            step: draft.step,
            expiresAt: draft.expires_at,
            formData: JSON.parse(draft.draft_data || '{}')
        };
    }

    const db = getSqliteDb();
    if (db) {
        const row = await db.get('SELECT * FROM registration_drafts WHERE draft_token = ?', [draftToken]);
        if (!row) return null;
        if (new Date(row.expires_at) < now) {
            await db.run('DELETE FROM registration_drafts WHERE draft_token = ?', [draftToken]);
            return { expired: true };
        }
        return {
            expired: false,
            draftToken: row.draft_token,
            track: row.participation_type,
            step: row.step,
            expiresAt: row.expires_at,
            formData: JSON.parse(row.draft_data || '{}')
        };
    }
    return null;
}

async function deleteDraft(draftToken) {
    if (!draftToken) return;
    if (isDbMongo()) {
        await RegistrationDraft.deleteOne({ draft_token: draftToken });
    }
    const db = getSqliteDb();
    if (db) {
        await db.run('DELETE FROM registration_drafts WHERE draft_token = ?', [draftToken]);
    }
}

module.exports = {
    mapMongoDoc,
    findTeamById,
    findTeamByName,
    findTeamByUTR,
    findRegistrationByEmail,
    findRegistrationByPhone,
    getTeamMembers,
    getTeamDataWithMembers,
    getAllTeamsData,
    getTeamCount,
    saveDraft,
    getDraft,
    deleteDraft,
    // Direct models re-exported for domain services
    models: {
        Team,
        Member,
        Attendance,
        TechnicalAcknowledgement,
        TeamChangeRequest,
        TeamNotification,
        TeamMessage,
        Announcement,
        AnnouncementRead,
        OdLetter,
        PaymentProofBlob,
        InternationalInterest
    }
};
