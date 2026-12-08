'use strict';

const crypto = require('crypto');
const fs = require('fs');
const multer = require('multer');
const path = require('path');
const { ALLOWED_PROOF_EXTENSIONS, ALLOWED_PROOF_MIME_TYPES } = require('../../../shared/constants');
const { getMaxProofBytes, getPrivateUploadDir } = require('../config/env');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { PaymentProofBlob } = require('../models/mongooseModels');

const DANGEROUS_TEXT_SIGNATURES = [
    '<script',
    '<svg',
    '<html',
    '<!doctype',
    'javascript:',
    'onerror=',
    'onload='
];

/**
 * Validates file buffer against real magic bytes and checks for disguised active content (SVG/HTML/JS/EXE).
 */
function detectVerifiedFileType(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
        return { valid: false, error: 'Uploaded file is empty or corrupted.' };
    }

    // Reject Windows PE / ELF / Shebang scripts explicitly
    if (buffer[0] === 0x4d && buffer[1] === 0x5a) {
        return { valid: false, error: 'Executable files are strictly prohibited.' };
    }
    if (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
        return { valid: false, error: 'Executable binaries are strictly prohibited.' };
    }
    if (buffer[0] === 0x23 && buffer[1] === 0x21) {
        return { valid: false, error: 'Script files are strictly prohibited.' };
    }

    const headAscii = buffer.subarray(0, Math.min(buffer.length, 512)).toString('utf8').toLowerCase();
    if (DANGEROUS_TEXT_SIGNATURES.some((sig) => headAscii.includes(sig))) {
        return { valid: false, error: 'Active HTML/SVG/JavaScript payloads are strictly prohibited.' };
    }

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
    ) {
        return { valid: true, mimeType: 'image/png', ext: '.png' };
    }

    // JPEG: FF D8 FF
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return { valid: true, mimeType: 'image/jpeg', ext: '.jpg' };
    }

    // WEBP: RIFF....WEBP
    if (
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
        return { valid: true, mimeType: 'image/webp', ext: '.webp' };
    }

    // PDF: %PDF-
    if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
        // Reject PDFs containing embedded JavaScript actions
        const fullSample = buffer.subarray(0, Math.min(buffer.length, 65536)).toString('latin1');
        if (/\/JavaScript\b|\/JS\b/i.test(fullSample)) {
            return { valid: false, error: 'PDF containing embedded scripts is rejected for security.' };
        }
        return { valid: true, mimeType: 'application/pdf', ext: '.pdf' };
    }

    return { valid: false, error: 'Invalid file signature. Upload a genuine PNG, JPG/JPEG, WebP image, or clean PDF.' };
}

function createProofUploader() {
    return multer({
        storage: multer.memoryStorage(),
        limits: {
            fileSize: getMaxProofBytes(),
            files: 1,
            fields: 40
        },
        fileFilter: (req, file, cb) => {
            const ext = path.extname(file.originalname || '').toLowerCase();
            const mime = String(file.mimetype || '').toLowerCase();

            if (!ALLOWED_PROOF_EXTENSIONS.includes(ext) || !ALLOWED_PROOF_MIME_TYPES.includes(mime)) {
                return cb(new Error('Invalid file format. Only PNG, JPG/JPEG, WebP, or PDF payment proofs are permitted.'));
            }
            return cb(null, true);
        }
    });
}

/**
 * Validates payment proof buffer magic bytes and declared MIME type before persisting or issuing a Team ID.
 */
function validateVerifiedPaymentProof({ buffer, declaredMime }) {
    const sig = detectVerifiedFileType(buffer);
    if (!sig.valid) {
        const err = new Error(sig.error);
        err.statusCode = 400;
        throw err;
    }

    // Ensure declared MIME isn't completely unrelated (prevent spoofed image/svg+xml etc.)
    if (declaredMime && declaredMime.toLowerCase().includes('svg')) {
        const err = new Error('SVG files are not permitted for payment proofs.');
        err.statusCode = 400;
        throw err;
    }

    return sig;
}

async function storeVerifiedPaymentProof({ buffer, teamId, declaredMime }) {
    const sig = validateVerifiedPaymentProof({ buffer, declaredMime });

    const safeTeamSegment = String(teamId || 'team').replace(/[^a-zA-Z0-9_-]/g, '').substring(0, 32) || 'team';
    const filename = `proof_${safeTeamSegment}_${Date.now()}_${crypto.randomUUID()}${sig.ext}`;

    const uploadDir = getPrivateUploadDir();
    try {
        if (!fs.existsSync(uploadDir)) {
            fs.mkdirSync(uploadDir, { recursive: true });
        }
        fs.writeFileSync(path.join(uploadDir, filename), buffer);
    } catch (fsErr) {
        console.warn('[Upload Private Disk Notice]:', fsErr.message);
    }

    const dataBase64 = buffer.toString('base64');
    if (isDbMongo()) {
        await PaymentProofBlob.create({
            filename,
            team_id: teamId || '',
            mime_type: sig.mimeType,
            size_bytes: buffer.length,
            data_base64: dataBase64,
            created_at: new Date()
        });
    }

    const db = getSqliteDb();
    if (db) {
        await db.run(
            `INSERT INTO payment_proof_blobs (filename, team_id, mime_type, size_bytes, data_base64)
             VALUES (?, ?, ?, ?, ?)`,
            [filename, teamId || '', sig.mimeType, buffer.length, dataBase64]
        );
    }

    return {
        filename,
        mimeType: sig.mimeType,
        sizeBytes: buffer.length,
        publicUrlPath: `/uploads/${filename}`,
        dataUri: `data:${sig.mimeType};base64,${dataBase64}`
    };
}

function getSafeStoredFilename(rawFilename) {
    const clean = path.basename(String(rawFilename || '').trim());
    if (!clean || clean !== rawFilename || clean.includes('..')) {
        return null;
    }
    if (!/^[a-zA-Z0-9_.-]{4,140}$/.test(clean)) {
        return null;
    }
    return clean;
}

module.exports = {
    detectVerifiedFileType,
    validateVerifiedPaymentProof,
    createProofUploader,
    storeVerifiedPaymentProof,
    getSafeStoredFilename
};
