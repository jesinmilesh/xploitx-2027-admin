'use strict';

const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const { PNG } = require('pngjs');
const { getAppUrl } = require('../config/env');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { Member, OdLetter } = require('../models/mongooseModels');
const { buildOdVerificationHash } = require('../security/crypto');
const { OD_STATUS } = require('../../../shared/constants');
const { logActivity, sendTeamNotification } = require('../utils/logger');

function resolveLogoAsset(filename) {
    const candidates = [
        path.resolve(__dirname, '../../../frontend/assets/brand', filename),
        path.resolve(__dirname, '../../../frontend', filename)
    ];
    return candidates.find((p) => fs.existsSync(p)) || null;
}

async function generateQrWithLogo(qrData) {
    const qrBuffer = await QRCode.toBuffer(String(qrData || 'XPLOITX 2027'), {
        errorCorrectionLevel: 'H',
        type: 'png',
        margin: 2,
        width: 420,
        color: { dark: '#000000', light: '#ffffff' }
    });

    const qrPng = PNG.sync.read(qrBuffer);
    const logoPath = resolveLogoAsset('xploitx_logo.png');

    if (logoPath) {
        try {
            const logoPng = PNG.sync.read(fs.readFileSync(logoPath));
            const targetW = 110;
            const targetH = Math.max(1, Math.round(targetW / (logoPng.width / logoPng.height)));
            const pad = 3;
            const startX = Math.round((qrPng.width - targetW) / 2);
            const startY = Math.round((qrPng.height - targetH) / 2);

            for (let y = -pad; y < targetH + pad; y++) {
                for (let x = -pad; x < targetW + pad; x++) {
                    const px = startX + x;
                    const py = startY + y;
                    if (px >= 0 && px < qrPng.width && py >= 0 && py < qrPng.height) {
                        const idx = (qrPng.width * py + px) << 2;
                        qrPng.data[idx] = 255;
                        qrPng.data[idx + 1] = 255;
                        qrPng.data[idx + 2] = 255;
                        qrPng.data[idx + 3] = 255;
                    }
                }
            }

            for (let y = 0; y < targetH; y++) {
                for (let x = 0; x < targetW; x++) {
                    const srcX = Math.floor((x / targetW) * logoPng.width);
                    const srcY = Math.floor((y / targetH) * logoPng.height);
                    const srcIdx = (logoPng.width * srcY + srcX) << 2;
                    const srcA = logoPng.data[srcIdx + 3] / 255;
                    if (srcA > 0.05) {
                        const destIdx = (qrPng.width * (startY + y) + (startX + x)) << 2;
                        qrPng.data[destIdx] = Math.round(logoPng.data[srcIdx] * srcA + 255 * (1 - srcA));
                        qrPng.data[destIdx + 1] = Math.round(logoPng.data[srcIdx + 1] * srcA + 255 * (1 - srcA));
                        qrPng.data[destIdx + 2] = Math.round(logoPng.data[srcIdx + 2] * srcA + 255 * (1 - srcA));
                        qrPng.data[destIdx + 3] = 255;
                    }
                }
            }
        } catch (err) {
            console.warn('[QR Logo Overlay Notice]:', err.message);
        }
    }

    return 'data:image/png;base64,' + PNG.sync.write(qrPng).toString('base64');
}

async function fetchMembersForTeam(teamObj) {
    if (Array.isArray(teamObj.members) && teamObj.members.length > 0) {
        return teamObj.members;
    }
    if (isDbMongo()) {
        return await Member.find({ team_id: teamObj.team_id }).lean();
    }
    const db = getSqliteDb();
    if (db) {
        return await db.all('SELECT * FROM members WHERE team_db_id = ?', [teamObj.id]);
    }
    return [];
}

async function generateODPdfInternal(teamObj, options = {}) {
    let members = [];
    if (options && options.rosterSnapshot) {
        try {
            const parsed = typeof options.rosterSnapshot === 'string'
                ? JSON.parse(options.rosterSnapshot)
                : options.rosterSnapshot;
            if (Array.isArray(parsed) && parsed.length > 0) members = parsed;
        } catch {
            // Fall back to DB roster lookup
        }
    }
    if (!members.length) {
        members = await fetchMembersForTeam(teamObj);
    }

    return await new Promise(async (resolve, reject) => {
        try {
            const doc = new PDFDocument({ size: 'A4', margin: 35 });
            const chunks = [];
            doc.on('data', (c) => chunks.push(c));
            doc.on('end', () => resolve(Buffer.concat(chunks)));

            const pecLogoPath = resolveLogoAsset('PEC Logo.png');
            const headerY = 24;
            if (pecLogoPath) {
                try {
                    doc.image(pecLogoPath, 42, headerY + 2, { width: 55, height: 55 });
                } catch {
                    // Optional decorative logo
                }
            }

            doc.font('Times-Bold').fontSize(15).fillColor('#000000')
                .text('PRATHYUSHA ENGINEERING COLLEGE', 105, headerY + 2, { width: 455, align: 'center' });
            doc.font('Times-Bold').fontSize(9.5)
                .text('(AN AUTONOMOUS INSTITUTION)', 105, headerY + 20, { width: 455, align: 'center' });
            doc.font('Times-Roman').fontSize(8.5)
                .text('Approved by AICTE | Affiliated to Anna University', 105, headerY + 34, { width: 455, align: 'center' });
            doc.text("Accredited by NAAC with 'A' Grade", 105, headerY + 45, { width: 455, align: 'center' });
            doc.text('Tiruvallur – 602 025, Tamil Nadu, India.', 105, headerY + 56, { width: 455, align: 'center' });

            doc.moveTo(35, 102).lineTo(560, 102).lineWidth(0.8).strokeColor('#000000').stroke();

            const issueDateRaw = (options && options.issueDate) ? options.issueDate : new Date();
            const d = new Date(issueDateRaw);
            const pad = (n) => String(n).padStart(2, '0');
            const formattedDate = !isNaN(d.getTime()) ? `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}` : '15-02-2027';
            const refId = (options && options.referenceId)
                ? options.referenceId
                : `XCTF-27-OD-${String(teamObj.team_id || '0001').replace(/^XCTF-(?:26|27)-/i, '')}`;

            doc.font('Times-Roman').fontSize(9).text(`Ref: ${refId}`, 38, 109, { width: 250, align: 'left' });
            doc.font('Times-Roman').fontSize(9).text(`Date: ${formattedDate}`, 390, 109, { width: 170, align: 'right' });

            let currentY = 126;
            doc.font('Times-Bold').fontSize(12).text('ON-DUTY (OD) LETTER', 35, currentY, { align: 'center', underline: true });
            currentY += 20;
            doc.font('Times-Bold').fontSize(10).text('TO WHOMSOEVER IT MAY CONCERN', 35, currentY, { align: 'center' });

            currentY += 24;
            doc.font('Times-Roman').fontSize(9.5).fillColor('#000000');
            doc.text('This is to certify that the following students are permitted to participate in ', 35, currentY, { continued: true });
            doc.font('Times-Bold').text('“ XPLOITX 2027 ”', { continued: true });
            doc.font('Times-Roman').text(', organized by the Department of Cybersecurity, Prathyusha Engineering College, Tiruvallur.');
            currentY += 26;

            doc.font('Times-Roman').text('The event is scheduled to be conducted from ', 35, currentY, { continued: true });
            doc.font('Times-Bold').text('10th February 2027, 08:00 AM to 11th February 2027, 10:00 AM', { continued: true });
            doc.font('Times-Roman').text(' at ', { continued: true });
            doc.font('Times-Bold').text('Prathyusha Engineering College, Tiruvallur.');
            currentY += 26;

            const numWords = ['one', 'two', 'three', 'four'];
            const countWord = numWords[members.length - 1] || `${members.length}`;
            doc.font('Times-Roman').text(
                `The following ${countWord}-member team, including the Team Leader, may be granted On-Duty (OD) permission for the duration of the event to enable them to participate in `,
                35, currentY, { continued: true }
            );
            doc.font('Times-Bold').text('XPLOITX 2027.');
            currentY += 30;

            doc.font('Times-Bold').fontSize(10).text('TEAM DETAILS', 35, currentY, { align: 'center' });
            currentY += 16;
            doc.font('Times-Bold').fontSize(9.5).text(`Team ID: ${teamObj.team_id || teamObj.id}   |   Team Name: ${teamObj.name || ''}`, 35, currentY);
            currentY += 16;

            const colWidths = [28, 65, 115, 65, 132, 70, 50];
            const headers = ['S. No.', 'Role', 'Name of the Participant', 'Register /\nID No.', 'College /\nInstitution', 'Department', 'Year'];
            const startX = 35;
            const headerHeight = 24;
            const rowHeight = 22;

            doc.lineWidth(0.8).strokeColor('#000000');
            doc.rect(startX, currentY, 525, headerHeight).stroke();
            let curX = startX;
            doc.font('Times-Bold').fontSize(8);

            headers.forEach((h, idx) => {
                const w = colWidths[idx];
                doc.text(h, curX + 2, currentY + (h.includes('\n') ? 3 : 7), { width: w - 4, align: 'center' });
                curX += w;
                if (idx < headers.length - 1) {
                    doc.moveTo(curX, currentY).lineTo(curX, currentY + headerHeight).stroke();
                }
            });

            currentY += headerHeight;
            doc.font('Times-Roman').fontSize(7.5);

            members.forEach((m, idx) => {
                doc.rect(startX, currentY, 525, rowHeight).stroke();
                let xPos = startX;
                const roleLabel = (m.role && String(m.role).toUpperCase() === 'LEADER') || idx === 0 ? 'Team Leader' : 'Team Member';
                const rowData = [
                    String(idx + 1),
                    roleLabel,
                    m.name || '-',
                    m.register_no || m.id_no || '-',
                    m.college || teamObj.college || (members[0] && members[0].college) || 'Prathyusha Engineering College',
                    m.department || 'Cyber Security',
                    m.year || '3rd Year'
                ];

                rowData.forEach((val, cIdx) => {
                    const w = colWidths[cIdx];
                    const align = cIdx === 2 ? 'left' : 'center';
                    const padLeft = cIdx === 2 ? 6 : 2;
                    doc.text(String(val), xPos + padLeft, currentY + 5, { width: w - padLeft * 2, align, lineGap: 0 });
                    xPos += w;
                    if (cIdx < rowData.length - 1) {
                        doc.moveTo(xPos, currentY).lineTo(xPos, currentY + rowHeight).stroke();
                    }
                });
                currentY += rowHeight;
            });

            currentY += 20;
            doc.font('Times-Bold').fontSize(10).text('EVENT DETAILS', 35, currentY, { align: 'center' });
            currentY += 16;

            const evtDetails = [
                { label: 'Event Name', val: 'XPLOITX 2027' },
                { label: 'Organized By', val: 'Department of Cybersecurity, Prathyusha Engineering College' },
                { label: 'Date & Time', val: '10th February 2027, 08:00 AM to 11th February 2027, 10:00 AM' },
                { label: 'Venue', val: 'Prathyusha Engineering College, Tiruvallur' },
                { label: 'Purpose', val: 'Participation in XPLOITX 2027' }
            ];

            for (const item of evtDetails) {
                doc.font('Times-Bold').fontSize(9).text(item.label, 65, currentY, { width: 90 });
                doc.text(':', 160, currentY);
                doc.text(item.val, 170, currentY, { width: 350 });
                currentY += 14;
            }

            currentY += 14;
            doc.font('Times-Roman').fontSize(9.5).text(
                'This letter is issued for the purpose of granting On-Duty permission to the above-mentioned participants for attending and participating in ',
                35, currentY, { continued: true }
            );
            doc.font('Times-Bold').text('XPLOITX 2027.');

            try {
                const verifyBase = (options && options.appUrl) ? options.appUrl : getAppUrl();
                const qrUrl = `${verifyBase.replace(/\/+$/, '')}/verify-od/${encodeURIComponent(refId)}`;
                const qrBuffer = await QRCode.toBuffer(qrUrl, { margin: 1, width: 64 });
                doc.image(qrBuffer, 490, 645, { width: 55, height: 55 });
                doc.font('Times-Roman').fontSize(6).fillColor('#666666').text('Scan to Verify', 490, 703, { width: 55, align: 'center' });
            } catch (err) {
                console.error('[OD QR Generation Error]:', err.message);
            }

            const sigY = 720;
            doc.moveTo(55, sigY).lineTo(165, sigY).lineWidth(0.8).strokeColor('#000000').stroke();
            doc.moveTo(230, sigY).lineTo(340, sigY).stroke();
            doc.moveTo(405, sigY).lineTo(515, sigY).stroke();

            doc.font('Times-Bold').fontSize(8.5).fillColor('#000000');
            doc.text('Signature of Student', 55, sigY + 8, { width: 110, align: 'center' });
            doc.text('Signature of Mentor', 230, sigY + 8, { width: 110, align: 'center' });
            doc.text('Signature of HOD', 405, sigY + 8, { width: 110, align: 'center' });

            doc.moveTo(35, 762).lineTo(560, 762).lineWidth(0.8).strokeColor('#000000').stroke();
            doc.font('Times-Roman').fontSize(7).fillColor('#555555').text(
                `Digitally Generated & Verified via XPLOITX Official Registry | Ref: ${refId} | Tamper-evident bonafide institutional record`,
                35, 770, { align: 'center' }
            );

            doc.end();
        } catch (err) {
            reject(err);
        }
    });
}

async function revokeApprovedOdLetters(teamId, reason, actor = 'SYSTEM') {
    const revReason = reason || 'Team roster modified after OD approval; document automatically revoked for re-issuance.';
    let revokedCount = 0;

    if (isDbMongo()) {
        const res = await OdLetter.updateMany(
            { team_id: teamId, status: OD_STATUS.APPROVED },
            {
                $set: {
                    status: OD_STATUS.REVOKED,
                    revocation_reason: revReason,
                    revoked_at: new Date(),
                    reviewed_by: actor
                }
            }
        );
        revokedCount += res.modifiedCount || 0;
    }

    const db = getSqliteDb();
    if (db) {
        const res = await db.run(
            `UPDATE od_letters
             SET status = ?, revocation_reason = ?, revoked_at = datetime('now'), reviewed_by = ?
             WHERE team_id = ? AND status = ?`,
            [OD_STATUS.REVOKED, revReason, actor, teamId, OD_STATUS.APPROVED]
        );
        revokedCount += res.changes || 0;
    }

    if (revokedCount > 0) {
        await sendTeamNotification(
            teamId,
            'On-Duty (OD) Letter Revoked',
            'Your previously approved OD letter was automatically revoked because your team roster changed. Request a fresh OD letter if needed.',
            'WARNING'
        );
        await logActivity('OD LETTER AUTO-REVOKED', `Auto-revoked approved OD letter(s) for [${teamId}]: ${revReason}`, { actor });
    }
    return revokedCount;
}

function buildSnapshotFromMembers(members) {
    return JSON.stringify(
        (members || []).map((m) => ({
            name: m.name || '',
            role: m.role || 'MEMBER',
            register_no: m.register_no || '',
            college: m.college || '',
            department: m.department || '',
            year: m.year || ''
        }))
    );
}

function verifyOdRecordIntegrity(letterRecord) {
    if (!letterRecord || !letterRecord.reference_id || !letterRecord.team_id || !letterRecord.verification_hash) {
        return false;
    }
    const expected = buildOdVerificationHash({
        referenceId: letterRecord.reference_id,
        teamId: letterRecord.team_id,
        rosterSnapshot: letterRecord.roster_snapshot || '[]'
    });
    return expected === letterRecord.verification_hash;
}

module.exports = {
    generateQrWithLogo,
    generateODPdfInternal,
    revokeApprovedOdLetters,
    buildSnapshotFromMembers,
    verifyOdRecordIntegrity
};
