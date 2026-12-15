'use strict';

const fs = require('fs');
const path = require('path');
const { getPrivateUploadDir } = require('../config/env');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { PaymentProofBlob } = require('../models/mongooseModels');
const { getSafeStoredFilename } = require('../security/uploadSecurity');
const { COOKIE_NAMES, ROLES } = require('../../../shared/constants');
const { verifySessionToken, isTokenRevoked } = require('../security/secrets');
const { normalizeRole } = require('../security/rbac');
const { extractToken } = require('../middleware/authMiddleware');
const { findTeamById } = require('../services/dataAccess');
const { decryptAtRest } = require('../utils/decryptField');

async function authorizeUploadViewer(req, requestedFilename) {
    // 1. Check Admin session (cookie or header)
    const adminAuth = extractToken(req, COOKIE_NAMES.ADMIN);
    if (adminAuth.token && !(await isTokenRevoked(adminAuth.token))) {
        try {
            const dec = verifySessionToken(adminAuth.token);
            const role = normalizeRole(dec && dec.role);
            if (dec && dec.username && dec.scope === 'admin' && role && role !== ROLES.ATTENDANCE_MANAGER && role !== ROLES.PARTICIPANT) {
                return { authorized: true, actor: dec.username };
            }
        } catch {
            // Fall through to participant check
        }
    }

    // 2. Check Participant Portal session — must strictly own this file!
    const portalAuth = extractToken(req, COOKIE_NAMES.PORTAL);
    if (portalAuth.token && !(await isTokenRevoked(portalAuth.token))) {
        try {
            const dec = verifySessionToken(portalAuth.token);
            if (dec && dec.type === 'team_portal' && dec.team_id) {
                const team = await findTeamById(dec.team_id);
                if (team && team.payment_proof && team.payment_proof.endsWith('/' + requestedFilename)) {
                    return { authorized: true, actor: dec.team_id };
                }
            }
        } catch {
            // Invalid portal token
        }
    }

    return { authorized: false };
}

function getMimeFromExt(filename) {
    const ext = path.extname(filename).toLowerCase();
    if (ext === '.png') return 'image/png';
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.webp') return 'image/webp';
    if (ext === '.pdf') return 'application/pdf';
    return 'application/octet-stream';
}

async function readStoredProofFile(safeFilename) {
    let fileBuf = null;
    let mimeType = getMimeFromExt(safeFilename);

    const diskPath = path.join(getPrivateUploadDir(), safeFilename);
    if (fs.existsSync(diskPath)) {
        fileBuf = fs.readFileSync(diskPath);
    } else if (isDbMongo()) {
        const doc = await PaymentProofBlob.findOne({ filename: safeFilename }).lean();
        if (doc && doc.data_base64) {
            const plainBase64 = decryptAtRest(doc.data_base64);
            if (plainBase64) {
                fileBuf = Buffer.from(plainBase64, 'base64');
                mimeType = doc.mime_type || mimeType;
            }
        }
    } else {
        const db = getSqliteDb();
        if (db) {
            const row = await db.get('SELECT mime_type, data_base64 FROM payment_proof_blobs WHERE filename = ?', [safeFilename]);
            if (row && row.data_base64) {
                const plainBase64 = decryptAtRest(row.data_base64);
                if (plainBase64) {
                    fileBuf = Buffer.from(plainBase64, 'base64');
                    mimeType = row.mime_type || mimeType;
                }
            }
        }
    }
    return { fileBuf, mimeType };
}

function sendProofBuffer(res, fileBuf, mimeType, safeFilename) {
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Length', String(fileBuf.length));
    res.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-cache, no-store, must-revalidate, max-age=0');
    return res.send(fileBuf);
}

async function getProtectedUpload(req, res) {
    const safeFilename = getSafeStoredFilename(req.params.filename);
    if (!safeFilename) {
        return res.status(400).json({ error: 'Invalid filename requested.' });
    }

    const authz = await authorizeUploadViewer(req, safeFilename);
    if (!authz.authorized) {
        return res.status(401).json({ error: 'Unauthorized: Valid administrator or owning team authentication required.' });
    }

    const { fileBuf, mimeType } = await readStoredProofFile(safeFilename);
    if (!fileBuf) {
        return res.status(404).json({ error: 'Payment proof file not found.' });
    }

    return sendProofBuffer(res, fileBuf, mimeType, safeFilename);
}

/**
 * Ported persistent Admin receipt lookup by teamId (`/api/admin/payment-proof/:teamId`).
 * Checks inline base64 data URI first, then falls back to stored proof blob/disk file.
 */
async function getAdminTeamPaymentProof(req, res) {
    const rawId = String((req.params && req.params.teamId) || '').trim();
    if (!rawId) {
        return res.status(400).json({ error: 'Missing teamId parameter.' });
    }

    const team = await findTeamById(rawId);
    if (!team) {
        return res.status(404).json({ error: 'Team not found.' });
    }

    const rawInline = decryptAtRest(team.payment_proof_data) || (team.payment_proof && String(team.payment_proof).startsWith('data:') ? team.payment_proof : null);
    if (rawInline && typeof rawInline === 'string') {
        const trimmed = rawInline.trim();
        const dataMatch = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+|application\/pdf);base64,(.+)$/s);
        if (dataMatch) {
            const mime = dataMatch[1] === 'image/jpg' ? 'image/jpeg' : dataMatch[1];
            const buf = Buffer.from(dataMatch[2].replace(/\s+/g, ''), 'base64');
            return sendProofBuffer(res, buf, mime, `${team.team_id}_proof`);
        }
    }

    const safeFilename = getSafeStoredFilename(path.basename(String(team.payment_proof || '')));
    if (safeFilename) {
        const { fileBuf, mimeType } = await readStoredProofFile(safeFilename);
        if (fileBuf) {
            return sendProofBuffer(res, fileBuf, mimeType, safeFilename);
        }
    }

    return res.status(404).json({ error: 'Payment proof not uploaded or unavailable.' });
}

module.exports = {
    getProtectedUpload,
    getAdminTeamPaymentProof
};
