'use strict';

const dns = require('dns');
const fs = require('fs');
const https = require('https');
const nodemailer = require('nodemailer');
const { getAppUrl } = require('../config/env');

if (typeof dns.setDefaultResultOrder === 'function') {
    dns.setDefaultResultOrder('ipv4first');
}

function getEmailHeaderHtml(subtitle = 'DEPARTMENT OF CYBER SECURITY', appUrl = null) {
    const baseUrl = (appUrl || getAppUrl()).replace(/\/+$/, '');
    const deptText = subtitle && !subtitle.includes('PRATHYUSHA') ? subtitle : 'DEPARTMENT OF CYBER SECURITY';
    return `
        <table role="presentation" class="email-header-table" border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse: collapse; width: 100%; margin-bottom: 16px;">
            <tr>
                <td class="hdr-logo-left" align="left" valign="middle" style="width: 68px; padding-right: 8px;">
                    <img src="${baseUrl}/assets/brand/PEC%20Logo.png" alt="Prathyusha Engineering College Logo" width="64" style="width: 64px; max-width: 64px; height: auto; display: block; border: 0; outline: none;" />
                </td>
                <td class="hdr-center" align="center" valign="middle" style="padding: 0 6px; text-align: center;">
                    <div class="hdr-title" style="color: #0f172a; font-size: 14.5px; font-weight: 800; letter-spacing: 0.6px; line-height: 1.3; text-transform: uppercase; margin: 0;">PRATHYUSHA ENGINEERING COLLEGE</div>
                    <div class="hdr-sub" style="color: #475569; font-size: 9.5px; letter-spacing: 0.4px; text-transform: uppercase; margin: 2px 0 3px 0;">(AN AUTONOMOUS INSTITUTION)</div>
                    <div class="hdr-dept" style="color: #0f172a; font-size: 11px; font-weight: 700; letter-spacing: 0.8px; text-transform: uppercase; margin: 0 0 8px 0;">${deptText}</div>
                    <div class="hdr-event" style="display: inline-block; padding: 5px 18px; border-radius: 999px; background-color: #ecfdf5; border: 1px solid #86efac; color: #065f46; font-size: 14px; font-weight: 800; letter-spacing: 1.4px; text-transform: uppercase; margin: 2px 0 0 0;">XPLOITX 3rd Edition CTF</div>
                </td>
                <td class="hdr-logo-right" align="right" valign="middle" style="width: 124px; padding-left: 8px;">
                    <img src="${baseUrl}/assets/brand/xploitx_logo.png" alt="XPLOITX 2.0 Logo" width="120" style="width: 120px; max-width: 120px; height: auto; display: block; margin-left: auto; border: 0; outline: none;" />
                </td>
            </tr>
        </table>
        <div style="height: 1px; background: linear-gradient(90deg, transparent, #00D979, transparent); margin-bottom: 18px;"></div>
    `;
}

function getEmailFooterHtml() {
    return `
        <div style="margin-top: 20px; text-align: center; padding-top: 15px;">
            <p style="font-weight: bold; font-size: 12px; margin-bottom: 12px; color: #8b9bb4; letter-spacing: 1px;">CONNECT WITH US & FIND VENUE LOCATION</p>
            <div style="text-align: center;">
                <a href="https://www.instagram.com/xploitxctf" target="_blank" style="text-decoration: none; margin: 0 12px; display: inline-block;">
                    <img src="https://img.icons8.com/color/96/instagram-new.png" alt="Instagram" width="32" height="32" style="vertical-align: middle; border: 0;">
                </a>
                <a href="https://discord.gg/cjFWBnP78" target="_blank" style="text-decoration: none; margin: 0 12px; display: inline-block;">
                    <img src="https://img.icons8.com/color/96/discord-logo.png" alt="Discord" width="32" height="32" style="vertical-align: middle; border: 0;">
                </a>
                <a href="https://maps.app.goo.gl/fEMAzGYaPhuvDfi86" target="_blank" style="text-decoration: none; margin: 0 12px; display: inline-block;">
                    <img src="https://img.icons8.com/color/96/google-maps.png" alt="Location Map" width="32" height="32" style="vertical-align: middle; border: 0;">
                </a>
            </div>
        </div>
    `;
}

function wrapEmailHtml(innerContent, subjectTitle = 'XPLOITX 3rd Edition CTF') {
    const cleanTitle = String(subjectTitle || 'XPLOITX 3rd Edition CTF').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${cleanTitle}</title>
    <style>
        @media only screen and (max-width: 520px) {
            .email-outer-card { padding: 12px !important; margin: 6px auto !important; }
            .hdr-logo-left { width: 44px !important; padding-right: 4px !important; }
            .hdr-logo-left img { width: 42px !important; max-width: 42px !important; }
            .hdr-logo-right { width: 82px !important; padding-left: 4px !important; }
            .hdr-logo-right img { width: 80px !important; max-width: 80px !important; }
            .hdr-center { padding: 0 4px !important; }
            .hdr-title { font-size: 11.5px !important; letter-spacing: 0.3px !important; }
            .hdr-sub { font-size: 8px !important; }
            .hdr-dept { font-size: 9px !important; }
            .hdr-event { font-size: 13.5px !important; letter-spacing: 1px !important; }
        }
    </style>
</head>
<body style="margin:0; padding:0; background-color:#f8fafc; font-family: Arial, Helvetica, sans-serif; color:#0f172a;">
    <div class="email-outer-card" style="max-width:650px; margin:14px auto; padding:22px; background-color:#ffffff; border:1px solid #e2e8f0; border-top:4px solid #00D979; border-radius:14px;">
        ${innerContent}
    </div>
</body>
</html>`;
}

async function sendEmail({ to, subject, text, html = null, attachments = [] }) {
    const recipientList = Array.isArray(to) ? to : [to];
    const brevoApiKey = (process.env.BREVO_API_KEY || '').trim();
    const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
    const sendgridApiKey = (process.env.SENDGRID_API_KEY || '').trim();
    const senderEmail = (process.env.BREVO_SENDER_EMAIL || process.env.SMTP_FROM_EMAIL || process.env.EMAIL_FROM || process.env.SMTP_USER || '').trim();
    const senderName = (process.env.BREVO_SENDER_NAME || 'XPLOITX 2027').trim();

    if (brevoApiKey && senderEmail) {
        try {
            const formattedAttachments = attachments
                .map((att) => {
                    let contentBase64 = '';
                    if (typeof att.content === 'string') contentBase64 = att.content;
                    else if (Buffer.isBuffer(att.content)) contentBase64 = att.content.toString('base64');
                    else if (att.path && fs.existsSync(att.path)) contentBase64 = fs.readFileSync(att.path).toString('base64');
                    return { name: att.filename || 'attachment.pdf', content: contentBase64 };
                })
                .filter((a) => a.content);

            const payload = {
                sender: { name: senderName, email: senderEmail },
                to: recipientList.map((e) => ({ email: e })),
                subject,
                htmlContent: html || `<p>${text}</p>`,
                textContent: text
            };
            if (formattedAttachments.length > 0) payload.attachment = formattedAttachments;

            const bodyStr = JSON.stringify(payload);
            const { statusCode, data } = await new Promise((resolve, reject) => {
                const req = https.request('https://api.brevo.com/v3/smtp/email', {
                    method: 'POST',
                    family: 4,
                    timeout: 30000,
                    headers: {
                        'api-key': brevoApiKey,
                        'Content-Type': 'application/json',
                        'Accept': 'application/json',
                        'Content-Length': Buffer.byteLength(bodyStr)
                    }
                }, (res) => {
                    const chunks = [];
                    res.on('data', (c) => chunks.push(c));
                    res.on('end', () => {
                        const raw = Buffer.concat(chunks).toString('utf8');
                        let parsed = {};
                        try { parsed = JSON.parse(raw); } catch {}
                        resolve({ statusCode: res.statusCode, data: parsed });
                    });
                });
                req.on('timeout', () => req.destroy(new Error('Brevo request timed out')));
                req.on('error', reject);
                req.write(bodyStr);
                req.end();
            });
            if (statusCode >= 200 && statusCode < 300) {
                return { success: true, delivered: true, provider: 'Brevo', messageId: data.messageId || data.id };
            }
            console.error('[EmailService] Brevo HTTP error:', statusCode, data.message || data.code || '');
        } catch (err) {
            console.error('[EmailService] Brevo exception:', err.message);
        }
    }

    if (resendApiKey && senderEmail) {
        try {
            const formattedAttachments = attachments.map((att) => ({
                filename: att.filename,
                content: Buffer.isBuffer(att.content) ? att.content.toString('base64') : att.content
            }));
            const response = await fetch('https://api.resend.com/emails', {
                method: 'POST',
                signal: AbortSignal.timeout(30000),
                headers: {
                    'Authorization': `Bearer ${resendApiKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    from: `${senderName} <${senderEmail}>`,
                    to: recipientList,
                    subject,
                    html: html || `<p>${text}</p>`,
                    text,
                    ...(formattedAttachments.length ? { attachments: formattedAttachments } : {})
                })
            });
            const data = await response.json().catch(() => ({}));
            if (response.ok) {
                return { success: true, delivered: true, provider: 'Resend', messageId: data.id };
            }
        } catch (err) {
            console.error('[EmailService] Resend exception:', err.message);
        }
    }

    if (sendgridApiKey && senderEmail) {
        try {
            const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
                method: 'POST',
                signal: AbortSignal.timeout(30000),
                headers: {
                    'Authorization': `Bearer ${sendgridApiKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    personalizations: [{ to: recipientList.map((e) => ({ email: e })) }],
                    from: { email: senderEmail, name: senderName },
                    subject,
                    content: [
                        { type: 'text/plain', value: text || '' },
                        ...(html ? [{ type: 'text/html', value: html }] : [])
                    ]
                })
            });
            if (response.status >= 200 && response.status < 300) {
                return { success: true, delivered: true, provider: 'SendGrid' };
            }
        } catch (err) {
            console.error('[EmailService] SendGrid exception:', err.message);
        }
    }

    const smtpHost = (process.env.SMTP_HOST || '').trim();
    const smtpUser = (process.env.SMTP_USER || process.env.EMAIL_USER || '').trim();
    const smtpPass = (process.env.SMTP_PASS || process.env.EMAIL_PASS || '').replace(/\s+/g, '');

    if (!smtpHost && (!smtpUser || !smtpPass)) {
        return {
            success: false,
            delivered: false,
            configured: false,
            error: 'No email transport provider (Brevo, Resend, SendGrid, or SMTP) is configured on the server.'
        };
    }

    const allowSelfSigned = process.env.SMTP_ALLOW_SELF_SIGNED === 'true';
    const smtpConfig = smtpHost
        ? {
            host: smtpHost,
            port: parseInt(process.env.SMTP_PORT || '587', 10),
            secure: process.env.SMTP_SECURE === 'true' || process.env.SMTP_PORT === '465',
            ...(smtpUser ? { auth: { user: smtpUser, pass: smtpPass } } : {}),
            tls: { rejectUnauthorized: !allowSelfSigned },
            family: 4,
            connectionTimeout: 20000,
            greetingTimeout: 15000,
            socketTimeout: 25000
        }
        : {
            service: 'gmail',
            auth: { user: smtpUser, pass: smtpPass },
            tls: { rejectUnauthorized: true },
            connectionTimeout: 20000,
            greetingTimeout: 15000,
            socketTimeout: 25000
        };

    const effectiveFrom = senderEmail ? `"${senderName}" <${senderEmail}>` : `"${senderName}" <no-reply@xploitx.local>`;

    try {
        const transporter = nodemailer.createTransport(smtpConfig);
        const info = await transporter.sendMail({
            from: effectiveFrom,
            to: recipientList.join(','),
            subject,
            text,
            html: html || `<p>${text}</p>`,
            ...(attachments.length ? { attachments } : {})
        });
        return { success: true, delivered: true, provider: 'SMTP', messageId: info.messageId };
    } catch (err) {
        console.error('[EmailService] SMTP error:', err.message);
        return {
            success: false,
            delivered: false,
            configured: true,
            provider: 'SMTP',
            error: 'Failed to deliver email via configured SMTP server.'
        };
    }
}

module.exports = {
    getEmailHeaderHtml,
    getEmailFooterHtml,
    wrapEmailHtml,
    sendEmail
};
