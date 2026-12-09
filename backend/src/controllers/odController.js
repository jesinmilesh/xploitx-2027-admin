'use strict';

const { getAppUrl, isEmailConfigured } = require('../config/env');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { OD_STATUS, PAYMENT_STATUS, ROLES } = require('../../../shared/constants');
const { buildOdVerificationHash } = require('../security/crypto');
const { escapeHtml, escapeRegex } = require('../security/sanitize');
const { findTeamById, getTeamMembers, mapMongoDoc, models } = require('../services/dataAccess');
const { generateQrWithLogo, generateODPdfInternal, buildSnapshotFromMembers, verifyOdRecordIntegrity } = require('../services/odService');
const { sendEmail, getEmailHeaderHtml, getEmailFooterHtml, wrapEmailHtml } = require('../services/emailService');
const { generateUniqueOdReferenceId } = require('../utils/idGenerator');
const { logActivity, sendTeamNotification } = require('../utils/logger');
const { extractClientIp } = require('../middleware/rateLimiters');

async function getLatestOdLetter(teamId) {
    if (isDbMongo()) {
        const doc = await models.OdLetter.findOne({ team_id: teamId }).sort({ created_at: -1 }).lean();
        return mapMongoDoc(doc);
    }
    const db = getSqliteDb();
    if (db) {
        const row = await db.get('SELECT * FROM od_letters WHERE team_id = ? ORDER BY id DESC LIMIT 1', [teamId]);
        return row ? { ...row, id: String(row.id) } : null;
    }
    return null;
}

async function getPortalOdStatus(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const team = await findTeamById(req.teamUser.team_id);
    if (!team) return res.status(404).json({ error: 'Team not found.' });

    const members = await getTeamMembers(team);
    const latestLetter = await getLatestOdLetter(team.team_id);
    const isPaymentVerified = team.payment_verified === PAYMENT_STATUS.VERIFIED;
    const isLeader = String(req.teamUser.member_role || '').toUpperCase() === 'LEADER';

    let hasPendingChangeRequest = false;
    if (isDbMongo()) {
        hasPendingChangeRequest = Boolean(await models.TeamChangeRequest.exists({ team_id: team.team_id, status: 'PENDING' }));
    } else {
        const db = getSqliteDb();
        hasPendingChangeRequest = Boolean(await db.get(`SELECT 1 FROM team_change_requests WHERE team_id = ? AND status = 'PENDING'`, [team.team_id]));
    }

    const isOffline = String(team.participation_type || '').toLowerCase() !== 'online' &&
        !String(team.event || '').toLowerCase().includes('international');

    let computedState = 'NOT_YET_REQUESTED';
    if (!isOffline) {
        computedState = 'NOT_ELIGIBLE';
    } else if (!isPaymentVerified) {
        computedState = 'NOT_YET_AVAILABLE';
    } else if (latestLetter && latestLetter.status) {
        computedState = latestLetter.status;
    }

    const canRequest = Boolean(
        isOffline &&
        isPaymentVerified &&
        isLeader &&
        !hasPendingChangeRequest &&
        (!latestLetter || latestLetter.status === OD_STATUS.REJECTED || latestLetter.status === OD_STATUS.REVOKED)
    );

    const canDownload = Boolean(latestLetter && latestLetter.status === OD_STATUS.APPROVED);

    return res.json({
        success: true,
        state: computedState,
        eligible: isOffline && isPaymentVerified,
        isPaymentVerified,
        isLeader,
        hasPendingChangeRequest,
        canRequest,
        canDownload,
        odLetter: latestLetter,
        latestLetter,
        team: {
            team_id: team.team_id,
            name: team.name,
            payment_verified: team.payment_verified
        },
        members
    });
}

async function submitPortalOdRequest(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    if (String(req.teamUser.member_role || '').toUpperCase() !== 'LEADER') {
        return res.status(403).json({ error: 'Only the Team Leader can request an On-Duty letter.' });
    }

    const team = await findTeamById(req.teamUser.team_id);
    if (!team) return res.status(404).json({ error: 'Team not found.' });

    if (team.payment_verified !== PAYMENT_STATUS.VERIFIED) {
        return res.status(403).json({ error: 'Payment must be verified by administrators before requesting an On-Duty letter.' });
    }

    const existing = await getLatestOdLetter(team.team_id);
    if (existing && (existing.status === OD_STATUS.PENDING || existing.status === OD_STATUS.APPROVED)) {
        return res.status(409).json({
            error: existing.status === OD_STATUS.APPROVED
                ? 'An approved On-Duty letter already exists for your team.'
                : 'An On-Duty letter request is already pending administrator review.'
        });
    }

    const referenceId = await generateUniqueOdReferenceId(team.team_id);
    let requestId = null;

    if (isDbMongo()) {
        const doc = await models.OdLetter.create({
            team_id: team.team_id,
            team_db_id: String(team.id),
            reference_id: referenceId,
            status: OD_STATUS.PENDING,
            requested_by_member_id: String(req.teamUser.member_id),
            requested_by_name: req.teamUser.name,
            requested_by_email: req.teamUser.email,
            requested_at: new Date(),
            created_at: new Date()
        });
        requestId = String(doc._id);
    } else {
        const db = getSqliteDb();
        const ins = await db.run(
            `INSERT INTO od_letters (
                team_id, team_db_id, reference_id, status, requested_by_member_id, requested_by_name, requested_by_email
             ) VALUES (?, ?, ?, 'PENDING', ?, ?, ?)`,
            [team.team_id, team.id, referenceId, req.teamUser.member_id, req.teamUser.name, req.teamUser.email]
        );
        requestId = String(ins.lastID);
    }

    await sendTeamNotification(team.team_id, 'OD Letter Request Submitted', `Reference ${referenceId} submitted for administrator approval.`, 'INFO');
    await logActivity('OD LETTER REQUEST', `Team [${team.team_id}] submitted OD letter request ${referenceId}`, {
        actor: req.teamUser.email,
        actorRole: ROLES.PARTICIPANT,
        ip: extractClientIp(req)
    });

    return res.status(201).json({
        success: true,
        requestId,
        referenceId,
        status: OD_STATUS.PENDING,
        message: 'On-Duty letter request submitted successfully.'
    });
}

async function downloadPortalOdPdf(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const team = await findTeamById(req.teamUser.team_id);
    if (!team) return res.status(404).json({ error: 'Team not found.' });

    const approvedLetter = await getLatestOdLetter(team.team_id);
    if (!approvedLetter || approvedLetter.status !== OD_STATUS.APPROVED) {
        return res.status(403).json({ error: 'Access Denied: No approved On-Duty letter is available for this team.' });
    }

    if (approvedLetter.verification_hash && !verifyOdRecordIntegrity(approvedLetter)) {
        return res.status(409).json({ error: 'OD letter integrity verification failed. Request a refreshed approval from administrators.' });
    }

    const pdfBuffer = await generateODPdfInternal(team, {
        referenceId: approvedLetter.reference_id,
        issueDate: approvedLetter.reviewed_at || approvedLetter.created_at,
        rosterSnapshot: approvedLetter.roster_snapshot,
        verificationHash: approvedLetter.verification_hash,
        appUrl: getAppUrl(req)
    });

    if (isDbMongo()) {
        await models.OdLetter.updateOne(
            { _id: approvedLetter._id || approvedLetter.id },
            { $inc: { download_count: 1 }, $set: { last_downloaded_at: new Date() } }
        );
    } else {
        const db = getSqliteDb();
        await db.run(
            `UPDATE od_letters SET download_count = download_count + 1, last_downloaded_at = datetime('now') WHERE id = ?`,
            [approvedLetter.id]
        );
    }

    await logActivity('OD LETTER DOWNLOADED', `Team [${team.team_id}] downloaded ${approvedLetter.reference_id}`, {
        actor: req.teamUser.email,
        actorRole: ROLES.PARTICIPANT,
        ip: extractClientIp(req)
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="XPLOITX_OD_Letter_${team.team_id}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate');
    return res.send(pdfBuffer);
}

async function findOdLetterByReference(referenceId) {
    const cleanRef = String(referenceId || '').trim();
    if (!cleanRef || cleanRef.length > 64) return null;

    if (isDbMongo()) {
        const doc = await models.OdLetter.findOne({ reference_id: new RegExp(`^${escapeRegex(cleanRef)}$`, 'i') }).lean();
        return mapMongoDoc(doc);
    }
    const db = getSqliteDb();
    if (db) {
        const row = await db.get('SELECT * FROM od_letters WHERE UPPER(reference_id) = UPPER(?)', [cleanRef]);
        return row ? { ...row, id: String(row.id) } : null;
    }
    return null;
}

async function verifyOdJsonEndpoint(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const record = await findOdLetterByReference(req.params.referenceId);
    if (!record) {
        return res.status(404).json({ valid: false, status: 'NOT_FOUND', error: 'Invalid or unknown OD letter reference ID.' });
    }

    const integrityValid = verifyOdRecordIntegrity(record);
    const isApproved = record.status === OD_STATUS.APPROVED && integrityValid;
    let participants = [];
    try {
        participants = JSON.parse(record.roster_snapshot || '[]').map((m) => ({
            name: m.name,
            role: m.role,
            college: m.college,
            department: m.department,
            year: m.year
        }));
    } catch {
        participants = [];
    }

    const team = await findTeamById(record.team_id);

    return res.json({
        valid: isApproved,
        integrityValid,
        referenceId: record.reference_id,
        teamId: record.team_id,
        teamName: team ? team.name : record.team_id,
        status: !integrityValid ? 'TAMPERED' : record.status,
        issuedAt: record.reviewed_at || record.created_at,
        revocationReason: record.revocation_reason || null,
        participants
    });
}

async function verifyOdHtmlPage(req, res) {
    const refId = String(req.params.referenceId || '').trim();
    const record = await findOdLetterByReference(refId);
    const integrityOk = record ? verifyOdRecordIntegrity(record) : false;
    const valid = Boolean(record && record.status === OD_STATUS.APPROVED && integrityOk);
    const team = record ? await findTeamById(record.team_id) : null;

    let participants = [];
    if (record && record.roster_snapshot) {
        try { participants = JSON.parse(record.roster_snapshot); } catch {}
    }

    const statusBadge = !record
        ? '<span style="background:#fee2e2;color:#991b1b;padding:6px 14px;border-radius:999px;font-weight:700;">NOT FOUND</span>'
        : valid
            ? '<span style="background:#dcfce7;color:#166534;padding:6px 14px;border-radius:999px;font-weight:700;">VERIFIED OFFICIAL OD LETTER</span>'
            : `<span style="background:#fee2e2;color:#991b1b;padding:6px 14px;border-radius:999px;font-weight:700;">${escapeHtml(!integrityOk ? 'TAMPERED' : record.status)}</span>`;

    const memberRows = participants.map((m, idx) => `
        <tr>
            <td style="padding:8px;border:1px solid #cbd5e1;">${idx + 1}</td>
            <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(m.name)}</td>
            <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(m.role)}</td>
            <td style="padding:8px;border:1px solid #cbd5e1;">${escapeHtml(m.college)}</td>
        </tr>
    `).join('');

    return res.status(record ? 200 : 404).send(`<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>OD Verification | XPLOITX 2027</title>
</head>
<body style="font-family:Inter,Arial,sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:32px 16px;">
    <div style="max-width:680px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;box-shadow:0 8px 24px rgba(15,23,42,.06);">
        <h1 style="margin:0 0 8px 0;font-size:22px;">XPLOITX INTERNATIONAL 2027 — OD Verification</h1>
        <p style="margin:0 0 20px 0;color:#64748b;font-size:14px;">Prathyusha Engineering College • Department of Cyber Security</p>
        <div style="margin-bottom:20px;">${statusBadge}</div>
        ${record ? `
            <p><strong>Reference ID:</strong> <code>${escapeHtml(record.reference_id)}</code></p>
            <p><strong>Team ID:</strong> <code>${escapeHtml(record.team_id)}</code> (${escapeHtml(team ? team.name : '')})</p>
            <p><strong>Approved / Reviewed At:</strong> ${escapeHtml(record.reviewed_at ? new Date(record.reviewed_at).toISOString() : 'N/A')}</p>
            ${record.revocation_reason ? `<p style="color:#991b1b;"><strong>Revocation Reason:</strong> ${escapeHtml(record.revocation_reason)}</p>` : ''}
            ${participants.length ? `<table style="width:100%;border-collapse:collapse;margin-top:16px;font-size:13px;">
                <thead><tr style="background:#f1f5f9;">
                    <th style="padding:8px;border:1px solid #cbd5e1;text-align:left;">#</th>
                    <th style="padding:8px;border:1px solid #cbd5e1;text-align:left;">Participant</th>
                    <th style="padding:8px;border:1px solid #cbd5e1;text-align:left;">Role</th>
                    <th style="padding:8px;border:1px solid #cbd5e1;text-align:left;">Institution</th>
                </tr></thead>
                <tbody>${memberRows}</tbody>
            </table>` : ''}
        ` : '<p>No On-Duty letter exists matching that reference identifier.</p>'}
    </div>
</body>
</html>`);
}

async function listAdminOdLetters(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const statusFilter = String((req.query && req.query.status) || 'ALL').trim().toUpperCase();
    const search = String((req.query && req.query.search) || '').trim().toLowerCase();

    let rows = [];
    if (isDbMongo()) {
        const q = {};
        if (statusFilter !== 'ALL' && Object.values(OD_STATUS).includes(statusFilter)) {
            q.status = statusFilter;
        }
        rows = (await models.OdLetter.find(q).sort({ created_at: -1 }).lean()).map(mapMongoDoc);
    } else {
        const db = getSqliteDb();
        if (statusFilter !== 'ALL' && Object.values(OD_STATUS).includes(statusFilter)) {
            rows = await db.all('SELECT * FROM od_letters WHERE status = ? ORDER BY id DESC', [statusFilter]);
        } else {
            rows = await db.all('SELECT * FROM od_letters ORDER BY id DESC');
        }
        rows = rows.map((r) => ({ ...r, id: String(r.id) }));
    }

    const enriched = [];
    for (const r of rows) {
        const team = await findTeamById(r.team_id);
        const members = team ? await getTeamMembers(team) : [];
        const hay = `${r.reference_id} ${r.team_id} ${team ? team.name : ''} ${r.requested_by_name || ''}`.toLowerCase();
        if (search && !hay.includes(search)) continue;
        const leader = members.find((m) => String(m.role || '').toUpperCase() === 'LEADER') || members[0];
        enriched.push({
            ...r,
            team_name: team ? team.name : r.team_id,
            team_email: team ? team.email : r.requested_by_email,
            institution_name: leader ? leader.college : '',
            payment_verified: team ? team.payment_verified : 0,
            member_count: members.length
        });
    }

    return res.json({ success: true, requests: enriched, letters: enriched });
}

async function findOdById(id) {
    if (isDbMongo()) {
        const doc = await models.OdLetter.findById(id).lean().catch(() => null);
        return mapMongoDoc(doc);
    }
    const db = getSqliteDb();
    if (db) {
        const row = await db.get('SELECT * FROM od_letters WHERE id = ?', [id]);
        return row ? { ...row, id: String(row.id) } : null;
    }
    return null;
}

async function approveAdminOdLetter(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const record = await findOdById(req.params.id);
    if (!record) return res.status(404).json({ error: 'OD letter request not found.' });
    if (record.status !== OD_STATUS.PENDING) {
        return res.status(400).json({ error: `Cannot approve an OD letter in "${record.status}" state.` });
    }

    const team = await findTeamById(record.team_id);
    if (!team) return res.status(404).json({ error: 'Associated team not found.' });
    if (team.payment_verified !== PAYMENT_STATUS.VERIFIED) {
        return res.status(400).json({ error: 'Team payment must be verified before approving OD letter.' });
    }

    const members = await getTeamMembers(team);
    const snapshot = buildSnapshotFromMembers(members);
    const verificationHash = buildOdVerificationHash({
        referenceId: record.reference_id,
        teamId: team.team_id,
        rosterSnapshot: snapshot
    });
    const adminNotes = req.body && req.body.notes ? String(req.body.notes).trim() : '';

    if (isDbMongo()) {
        await models.OdLetter.updateOne(
            { _id: record._id || record.id },
            {
                $set: {
                    status: OD_STATUS.APPROVED,
                    reviewed_by: req.user.username,
                    reviewed_at: new Date(),
                    admin_notes: adminNotes,
                    roster_snapshot: snapshot,
                    verification_hash: verificationHash
                }
            }
        );
    } else {
        const db = getSqliteDb();
        await db.run(
            `UPDATE od_letters
             SET status = 'APPROVED', reviewed_by = ?, reviewed_at = datetime('now'),
                 admin_notes = ?, roster_snapshot = ?, verification_hash = ?
             WHERE id = ?`,
            [req.user.username, adminNotes, snapshot, verificationHash, record.id]
        );
    }

    await sendTeamNotification(
        team.team_id,
        'On-Duty Letter Approved',
        `Your official On-Duty (OD) letter (${record.reference_id}) has been approved and is ready to download inside Team Portal.`,
        'SUCCESS'
    );
    await logActivity('OD LETTER APPROVED', `Approved OD ${record.reference_id} for [${team.team_id}]`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });

    const leader = (members || []).find((m) => String(m.role || '').toUpperCase() === 'LEADER') || (members && members[0]) || null;
    const leaderEmail = String((leader && leader.email) || team.email || '').trim().toLowerCase();
    if (isEmailConfigured() && leaderEmail) {
        const attachments = [];
        try {
            const pdfBuffer = await generateODPdfInternal(
                { ...team, members },
                {
                    referenceId: record.reference_id,
                    issueDate: new Date(),
                    rosterSnapshot: snapshot,
                    appUrl: getAppUrl(req)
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
            console.error('[OD Approval Email PDF Error]:', err.message);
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
            console.error('[OD Approval Email QR Error]:', err.message);
        }

        await sendEmail({
            to: leaderEmail,
            subject: `XPLOITX 2027 - Official On-Duty Letter Approved [${record.reference_id}]`,
            text: `Your On-Duty letter (${record.reference_id}) for Team ${team.name} (${team.team_id}) has been approved. Your OD Letter PDF and Check-In QR Code are attached.`,
            html: wrapEmailHtml(`
                ${getEmailHeaderHtml('ON-DUTY LETTER APPROVED', getAppUrl(req))}
                <div style="background:#0f172a;border:1px solid #1e293b;border-radius:10px;padding:24px;color:#e2e8f0;">
                    <h2 style="color:#00ff66;margin-top:0;">Official OD Letter Ready</h2>
                    <p>Team <strong>${escapeHtml(team.name)}</strong> (<code>${team.team_id}</code>) On-Duty Letter request <code>${record.reference_id}</code> has been approved.</p>
                    <p>Your official <strong>On-Duty (OD) Letter (PDF)</strong> and <strong>Event Check-In QR Code (PNG)</strong> are attached to this email, and are also available in the Team Portal.</p>
                </div>
                ${getEmailFooterHtml(true)}
            `, `XPLOITX 2027 - OD Approved (${record.reference_id})`),
            attachments
        }).catch(() => {});
    }

    return res.json({ success: true, status: OD_STATUS.APPROVED, referenceId: record.reference_id });
}

async function rejectAdminOdLetter(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const record = await findOdById(req.params.id);
    if (!record) return res.status(404).json({ error: 'OD letter request not found.' });
    if (record.status !== OD_STATUS.PENDING) {
        return res.status(400).json({ error: `Cannot reject an OD letter in "${record.status}" state.` });
    }

    const reason = String((req.body && (req.body.reason || req.body.rejectionReason)) || 'Incomplete or invalid roster details').trim();

    if (isDbMongo()) {
        await models.OdLetter.updateOne(
            { _id: record._id || record.id },
            { $set: { status: OD_STATUS.REJECTED, rejection_reason: reason, reviewed_by: req.user.username, reviewed_at: new Date() } }
        );
    } else {
        const db = getSqliteDb();
        await db.run(
            `UPDATE od_letters SET status = 'REJECTED', rejection_reason = ?, reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?`,
            [reason, req.user.username, record.id]
        );
    }

    await sendTeamNotification(record.team_id, 'OD Letter Request Rejected', `OD Request ${record.reference_id} was rejected: ${reason}`, 'WARNING');
    await logActivity('OD LETTER REJECTED', `Rejected OD ${record.reference_id} for [${record.team_id}]: ${reason}`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });

    return res.json({ success: true, status: OD_STATUS.REJECTED });
}

async function revokeAdminOdLetter(req, res) {
    if (!isDbMongo() && !getSqliteDb()) return res.status(503).json({ error: 'Database unavailable.' });
    const record = await findOdById(req.params.id);
    if (!record) return res.status(404).json({ error: 'OD letter request not found.' });
    if (record.status !== OD_STATUS.APPROVED) {
        return res.status(400).json({ error: 'Only approved OD letters can be revoked.' });
    }

    const reason = String((req.body && (req.body.reason || req.body.revocationReason)) || 'Revoked by administrator').trim();

    if (isDbMongo()) {
        await models.OdLetter.updateOne(
            { _id: record._id || record.id },
            { $set: { status: OD_STATUS.REVOKED, revocation_reason: reason, revoked_at: new Date(), reviewed_by: req.user.username } }
        );
    } else {
        const db = getSqliteDb();
        await db.run(
            `UPDATE od_letters SET status = 'REVOKED', revocation_reason = ?, revoked_at = datetime('now'), reviewed_by = ? WHERE id = ?`,
            [reason, req.user.username, record.id]
        );
    }

    await sendTeamNotification(record.team_id, 'OD Letter Revoked', `Approved OD Letter ${record.reference_id} was revoked: ${reason}`, 'WARNING');
    await logActivity('OD LETTER REVOKED', `Revoked OD ${record.reference_id} for [${record.team_id}]: ${reason}`, {
        actor: req.user.username,
        actorRole: req.user.role,
        ip: extractClientIp(req)
    });

    return res.json({ success: true, status: OD_STATUS.REVOKED });
}

module.exports = {
    getPortalOdStatus,
    submitPortalOdRequest,
    downloadPortalOdPdf,
    verifyOdJsonEndpoint,
    verifyOdHtmlPage,
    listAdminOdLetters,
    approveAdminOdLetter,
    rejectAdminOdLetter,
    revokeAdminOdLetter
};
