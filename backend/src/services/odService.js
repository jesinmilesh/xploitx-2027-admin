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
            const doc = new PDFDocument({ size: 'A4', margin: 45 });
            const chunks = [];
            doc.on('data', (c) => chunks.push(c));
            doc.on('end', () => resolve(Buffer.concat(chunks)));

            const pageWidth = 595.28;
            const leftX = 45;
            const rightX = 550;
            const contentWidth = rightX - leftX; // 505

            // 1. Institution Header (matching XploitX_2_0_CTF_OD_Letter_2027.pdf)
            const pecLogoPath = resolveLogoAsset('PEC Logo.png');
            const headerY = 26;
            if (pecLogoPath) {
                try {
                    doc.image(pecLogoPath, 48, headerY + 2, { width: 62, height: 62 });
                } catch {
                    // Optional decorative logo
                }
            }

            doc.font('Times-Bold').fontSize(16).fillColor('#000000')
                .text('PRATHYUSHA ENGINEERING COLLEGE', 112, headerY + 2, { width: 430, align: 'center' });
            doc.font('Times-Bold').fontSize(10)
                .text('AN AUTONOMOUS INSTITUTION', 112, headerY + 22, { width: 430, align: 'center' });
            doc.font('Times-Roman').fontSize(9)
                .text('Approved by AICTE | Affiliated to Anna University', 112, headerY + 36, { width: 430, align: 'center' });
            doc.text("Accredited by NAAC with 'A' Grade", 112, headerY + 48, { width: 430, align: 'center' });
            doc.text('Tiruvallur \u2013 602 025, Tamil Nadu, India.', 112, headerY + 60, { width: 430, align: 'center' });

            doc.moveTo(leftX, 104).lineTo(rightX, 104).lineWidth(0.8).strokeColor('#000000').stroke();

            // 2. XploitX 2.0 Logo (centered) & Date (right)
            const xploitxLogoPath = resolveLogoAsset('xploitx_logo.png');
            if (xploitxLogoPath) {
                try {
                    doc.image(xploitxLogoPath, (pageWidth - 140) / 2, 112, { fit: [140, 52], align: 'center', valign: 'center' });
                } catch {
                    // Optional decorative logo
                }
            }

            const issueDateRaw = (options && options.issueDate) ? options.issueDate : new Date();
            const d = new Date(issueDateRaw);
            const pad = (n) => String(n).padStart(2, '0');
            const formattedDate = !isNaN(d.getTime()) ? `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}` : '10-02-2027';
            const refId = (options && options.referenceId)
                ? options.referenceId
                : `XCTF-27-OD-${String(teamObj.team_id || '0001').replace(/^XCTF-(?:26|27)-/i, '')}`;

            doc.font('Times-Bold').fontSize(10).text(`Date: ${formattedDate}`, 390, 116, { width: 160, align: 'right' });

            // 3. Letter Title
            let currentY = 172;
            doc.font('Times-Bold').fontSize(12).text('ON-DUTY (OD) LETTER', leftX, currentY, { width: contentWidth, align: 'center' });
            currentY += 18;
            doc.font('Times-Bold').fontSize(10).text('TO WHOMSOEVER IT MAY CONCERN', leftX, currentY, { width: contentWidth, align: 'center' });

            // 4. Body Paragraphs (exact wording from XploitX_2_0_CTF_OD_Letter_2027.pdf)
            currentY += 22;
            doc.font('Times-Roman').fontSize(10).fillColor('#000000');
            doc.text('This is to certify that the following students are permitted to participate in ', leftX, currentY, { width: contentWidth, continued: true, lineGap: 2 });
            doc.font('Times-Bold').text('\u201cXPLOITX 3rd Edition CTF\u201d', { continued: true });
            doc.font('Times-Roman').text(', organized by the ', { continued: true });
            doc.font('Times-Bold').text('Department of Cybersecurity', { continued: true });
            doc.font('Times-Roman').text(', Prathyusha Engineering College, Tiruvallur.');
            currentY += 32;

            doc.font('Times-Roman').text('The event is scheduled to be conducted from ', leftX, currentY, { width: contentWidth, continued: true, lineGap: 2 });
            doc.font('Times-Bold').text('10th February 2027, 8:00 AM to 11th February 2027, 4:00 PM', { continued: true });
            doc.font('Times-Roman').text(' at Prathyusha Engineering College, Tiruvallur.');
            currentY += 32;

            const sortedMembers = [...members].sort((a, b) => {
                const aLead = String(a.role || '').toUpperCase() === 'LEADER' ? 0 : 1;
                const bLead = String(b.role || '').toUpperCase() === 'LEADER' ? 0 : 1;
                return aLead - bLead;
            });

            const numWords = ['one', 'two', 'three', 'four'];
            const countWord = numWords[sortedMembers.length - 1] || `${sortedMembers.length || 'four'}`;
            doc.font('Times-Roman').text(`The following ${countWord}-member team, including the Team Leader, may be granted `, leftX, currentY, { width: contentWidth, continued: true, lineGap: 2 });
            doc.font('Times-Bold').text('On-Duty (OD) permission', { continued: true });
            doc.font('Times-Roman').text(' for the duration of the event to enable them to attend and participate in the competition.');
            currentY += 34;

            // 5. TEAM DETAILS
            doc.font('Times-Bold').fontSize(10.5).text('TEAM DETAILS', leftX, currentY, { width: contentWidth, align: 'center' });
            currentY += 18;
            const teamLabel = teamObj.name
                ? `${teamObj.team_id || teamObj.id}  (${teamObj.name})`
                : `${teamObj.team_id || teamObj.id}`;
            doc.font('Times-Bold').fontSize(10).text('Team ID: ', leftX, currentY, { continued: true });
            doc.font('Times-Roman').text(teamLabel);
            currentY += 18;

            const colWidths = [32, 66, 100, 75, 105, 67, 60]; // Sum = 505
            const headers = ['S. No.', 'Role', 'Name of the Participant', 'Register / ID No.', 'College / Institution', 'Department', 'Year / Course'];
            const headerHeight = 28;
            const rowHeight = 28;

            // Header fill matching template (#eef2f6)
            doc.save();
            doc.rect(leftX, currentY, contentWidth, headerHeight).fillAndStroke('#eef2f6', '#333333');
            doc.restore();

            let curX = leftX;
            doc.font('Times-Bold').fontSize(8).fillColor('#000000');
            headers.forEach((h, idx) => {
                const w = colWidths[idx];
                const textHeight = doc.heightOfString(h, { width: w - 6, align: 'center' });
                const yOffset = Math.max(4, (headerHeight - textHeight) / 2);
                doc.text(h, curX + 3, currentY + yOffset, { width: w - 6, align: 'center' });
                curX += w;
                if (idx < headers.length - 1) {
                    doc.moveTo(curX, currentY).lineTo(curX, currentY + headerHeight).lineWidth(0.6).strokeColor('#333333').stroke();
                }
            });

            currentY += headerHeight;
            doc.font('Times-Roman').fontSize(8);

            const totalRows = Math.max(1, sortedMembers.length);
            for (let idx = 0; idx < totalRows; idx++) {
                const m = sortedMembers[idx] || null;
                doc.rect(leftX, currentY, contentWidth, rowHeight).lineWidth(0.6).strokeColor('#333333').stroke();
                let xPos = leftX;
                const roleLabel = idx === 0 ? 'Team Leader' : 'Team Member';
                const rowData = m ? [
                    String(idx + 1),
                    roleLabel,
                    m.name || '-',
                    '',
                    m.college || teamObj.college || (sortedMembers[0] && sortedMembers[0].college) || '-',
                    '',
                    m.year || '-'
                ] : [
                    String(idx + 1),
                    roleLabel,
                    '',
                    '',
                    '',
                    '',
                    ''
                ];

                rowData.forEach((val, cIdx) => {
                    const w = colWidths[cIdx];
                    const align = cIdx === 2 || cIdx === 4 ? 'left' : 'center';
                    const padSide = align === 'left' ? 4 : 2;
                    const str = String(val);
                    const textH = str ? doc.heightOfString(str, { width: w - padSide * 2, align }) : 8;
                    const yOff = Math.max(3, (rowHeight - Math.min(textH, rowHeight - 4)) / 2);
                    doc.text(str, xPos + padSide, currentY + yOff, { width: w - padSide * 2, height: rowHeight - 4, align, ellipsis: true });
                    xPos += w;
                    if (cIdx < rowData.length - 1) {
                        doc.moveTo(xPos, currentY).lineTo(xPos, currentY + rowHeight).lineWidth(0.6).strokeColor('#333333').stroke();
                    }
                });
                currentY += rowHeight;
            }

            // 6. EVENT DETAILS
            currentY += 16;
            doc.font('Times-Bold').fontSize(10.5).text('EVENT DETAILS', leftX, currentY, { width: contentWidth, align: 'center' });
            currentY += 16;

            const evtDetails = [
                { label: 'Event Name', val: 'XPLOITX 3rd Edition CTF' },
                { label: 'Organized By', val: 'Department of Cybersecurity, Prathyusha Engineering College' },
                { label: 'Date & Time', val: '10th February 2027, 8:00 AM to 11th February 2027, 4:00 PM' },
                { label: 'Venue', val: 'Prathyusha Engineering College, Tiruvallur' },
                { label: 'Purpose', val: 'Participation in XPLOITX 3rd Edition CTF' }
            ];

            for (const item of evtDetails) {
                doc.font('Times-Bold').fontSize(9.5).text(item.label, leftX, currentY, { width: 95 });
                doc.text(':', leftX + 95, currentY);
                if (item.label === 'Organized By') {
                    doc.font('Times-Bold').text('Department of Cybersecurity', leftX + 108, currentY, { width: 395, continued: true });
                    doc.font('Times-Roman').text(', Prathyusha Engineering College');
                } else {
                    doc.font('Times-Roman').text(item.val, leftX + 108, currentY, { width: 395 });
                }
                currentY += 15;
            }

            currentY += 12;
            doc.font('Times-Roman').fontSize(10).text(
                'This letter is issued for the purpose of granting ',
                leftX, currentY, { width: contentWidth, continued: true, lineGap: 2 }
            );
            doc.font('Times-Bold').text('On-Duty (OD) permission', { continued: true });
            doc.font('Times-Roman').text(' to the above-mentioned participants for attending and participating in the ', { continued: true });
            doc.font('Times-Bold').text('XPLOITX 3rd Edition CTF', { continued: true });
            doc.font('Times-Roman').text('.');

            // 7. Signatures (matching XploitX_2_0_CTF_OD_Letter_2027.pdf)
            const sigY = 746;
            doc.moveTo(48, sigY).lineTo(173, sigY).lineWidth(0.8).strokeColor('#000000').stroke();
            doc.moveTo(235, sigY).lineTo(360, sigY).stroke();
            doc.moveTo(422, sigY).lineTo(547, sigY).stroke();

            doc.font('Times-Bold').fontSize(9).fillColor('#000000');
            doc.text('Signature of Student /\nTeam Leader', 48, sigY + 6, { width: 125, align: 'center' });
            doc.text('Signature of Mentor', 235, sigY + 6, { width: 125, align: 'center' });
            doc.text('Signature of HOD', 422, sigY + 6, { width: 125, align: 'center' });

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

async function generateRulesPdfInternal() {
    return await new Promise((resolve, reject) => {
        try {
            const doc = new PDFDocument({ size: 'A4', margin: 45 });
            const chunks = [];
            doc.on('data', (c) => chunks.push(c));
            doc.on('end', () => resolve(Buffer.concat(chunks)));

            const leftX = 45;
            const rightX = 550;
            const contentWidth = rightX - leftX; // 505

            // Top Header with PEC Logo (left) and XploitX Logo (right)
            const pecLogoPath = resolveLogoAsset('PEC Logo.png');
            const xploitxLogoPath = resolveLogoAsset('xploitx_logo.png');
            const headerY = 26;

            if (pecLogoPath) {
                try {
                    doc.image(pecLogoPath, leftX, headerY, { width: 60, height: 60 });
                } catch {}
            }
            if (xploitxLogoPath) {
                try {
                    doc.image(xploitxLogoPath, rightX - 108, headerY + 5, { fit: [108, 50], align: 'right', valign: 'center' });
                } catch {}
            }

            const centerBoxX = leftX + 64;
            const centerBoxW = contentWidth - 176; // 329px centered between logos
            doc.font('Helvetica-Bold').fontSize(14.5).fillColor('#0b1f3a')
                .text('PRATHYUSHA ENGINEERING COLLEGE', centerBoxX, headerY + 4, { width: centerBoxW, align: 'center' });
            doc.font('Helvetica-Bold').fontSize(10).fillColor('#1e293b')
                .text('AN AUTONOMOUS INSTITUTION', centerBoxX, headerY + 24, { width: centerBoxW, align: 'center' });
            doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#02779e')
                .text('Department of Cybersecurity', centerBoxX, headerY + 40, { width: centerBoxW, align: 'center' });

            doc.moveTo(leftX, 98).lineTo(rightX, 98).lineWidth(1).strokeColor('#cbd5e1').stroke();

            // Title & Subtitle (Centered)
            let y = 112;
            doc.font('Helvetica-Bold').fontSize(20).fillColor('#0b1f3a')
                .text('XPLOITX 3rd Edition \u2014 CTF Rules', leftX, y, { width: contentWidth, align: 'center' });
            y += 28;
            doc.font('Helvetica-Bold').fontSize(11.5).fillColor('#334155')
                .text('24 hours  |  Solo or team of up to 4', leftX, y, { width: contentWidth, align: 'center' });
            y += 26;

            const sections = [
                {
                    title: 'DO',
                    color: '#02779e',
                    items: [
                        [['Play only on the ', false], ['official platform', true], [' and the targets given.', false]],
                        [['Work only with your ', false], ['own team (max 4 people)', true], ['.', false]],
                        [['Submit flags ', false], ['only on the platform', true], ['.', false]],
                        [['Report bugs and problems to the ', false], ['organizers', true], ['.', false]],
                        [['Be ', false], ['respectful', true], [' to everyone.', false]]
                    ]
                },
                {
                    title: "DON'T",
                    color: '#b91c1c',
                    items: [
                        [["Don't share ", false], ['flags or solutions', true], [' with other teams.', false]],
                        [["Don't attack the ", false], ["platform, website or other people's devices", true], ['.', false]],
                        [["Don't use ", false], ['DoS, flooding or heavy brute force', true], ['.', false]],
                        [["Don't use ", false], ["another team's account", true], ['.', false]],
                        [["Don't cheat. ", false], ['It means disqualification.', true]]
                    ]
                },
                {
                    title: 'ADDITIONAL RULES',
                    color: '#0b2545',
                    items: [
                        [["Judges' decision are ", false], ['final', true], ['.', false]],
                        [['Usage of ', false], ['AI is allowed', true], [', but usage of ', false], ['MCP servers is not allowed', true], ['.', false]],
                        [['If participants leave halfway in the event, ', false], ['the certificates will not be provided', true], ['.', false]],
                        [['If you face any issues raise the complaints to the coordinators ', false], ['immediately', true], [', complaints raised ', false], ['after the event concludes will not be considered', true], ['.', false]]
                    ]
                }
            ];

            for (const sec of sections) {
                doc.save();
                doc.rect(leftX, y, contentWidth, 24).fill(sec.color);
                doc.restore();
                doc.font('Helvetica-Bold').fontSize(12).fillColor('#ffffff')
                    .text(sec.title, leftX + 10, y + 6, { width: contentWidth - 20 });
                y += 32;

                for (const parts of sec.items) {
                    const plainText = parts.map(([t]) => t).join('');
                    doc.circle(leftX + 10, y + 5.5, 2.2).fill('#0f172a');
                    doc.font('Helvetica').fontSize(10.5);
                    const h = doc.heightOfString(plainText, { width: contentWidth - 24, lineGap: 2 });

                    parts.forEach(([txt, isBold], idx) => {
                        const isFirst = idx === 0;
                        const isLast = idx === parts.length - 1;
                        doc.font(isBold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10.5).fillColor('#0f172a');
                        if (isFirst) {
                            doc.text(txt, leftX + 20, y, { width: contentWidth - 24, lineGap: 2, continued: !isLast });
                        } else {
                            doc.text(txt, { continued: !isLast });
                        }
                    });
                    y += h + 8;
                }
                y += 10;
            }

            // Bottom Callout Box
            y += 8;
            doc.save();
            doc.rect(leftX, y, contentWidth, 34).fillAndStroke('#fde8e8', '#dc2626');
            doc.restore();
            doc.font('Helvetica-Bold').fontSize(12).fillColor('#b91c1c')
                .text('Not sure? STOP and ASK the organizers.', leftX, y + 10, { width: contentWidth, align: 'center' });

            doc.end();
        } catch (err) {
            reject(err);
        }
    });
}

module.exports = {
    generateQrWithLogo,
    generateODPdfInternal,
    generateRulesPdfInternal,
    revokeApprovedOdLetters,
    buildSnapshotFromMembers,
    verifyOdRecordIntegrity
};
