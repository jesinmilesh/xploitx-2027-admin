'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { isServerless } = require('../config/env');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { ActivityLog, TeamNotification } = require('../models/mongooseModels');
const { getKolkataTimestamp } = require('./time');

if (!global.__xploitxMemoryLogs) {
    global.__xploitxMemoryLogs = [];
}

function redactSensitive(text) {
    return String(text || '')
        .replace(/(\b(?:otp|code|password|token|secret|pass)\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]')
        .replace(/mongodb\+srv:\/\/[^@\s]+@/gi, 'mongodb+srv://[REDACTED]@');
}

async function logActivity(action, details = '', meta = {}) {
    const timestamp = getKolkataTimestamp();
    const safeAction = String(action || 'EVENT').trim().substring(0, 100);
    const safeDetails = redactSensitive(details);
    const actor = meta.actor ? String(meta.actor).trim().substring(0, 80) : 'SYSTEM';
    const actorRole = meta.actorRole ? String(meta.actorRole).trim().substring(0, 40) : 'system';
    const ip = meta.ip ? String(meta.ip).trim().substring(0, 64) : '';

    const formattedLine = `[${timestamp}] [${safeAction}] [${actor}] ${safeDetails}`;

    global.__xploitxMemoryLogs.unshift({
        timestamp,
        actor,
        actor_role: actorRole,
        ip,
        action: safeAction,
        details: safeDetails,
        formatted: formattedLine,
        created_at: new Date().toISOString()
    });
    if (global.__xploitxMemoryLogs.length > 500) {
        global.__xploitxMemoryLogs.length = 500;
    }

    if (isDbMongo()) {
        try {
            await ActivityLog.create({
                timestamp,
                actor,
                actor_role: actorRole,
                ip,
                action: safeAction,
                details: safeDetails,
                formatted: formattedLine,
                created_at: new Date()
            });
        } catch (err) {
            console.warn('[Audit Mongo Warning]:', err.message);
        }
    }

    const db = getSqliteDb();
    if (db) {
        try {
            await db.run(
                `INSERT INTO activity_logs (timestamp, actor, actor_role, ip, action, details, formatted)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [timestamp, actor, actorRole, ip, safeAction, safeDetails, formattedLine]
            );
        } catch (err) {
            console.warn('[Audit SQLite Warning]:', err.message);
        }
    }

    try {
        const logDir = isServerless()
            ? os.tmpdir()
            : path.resolve(__dirname, '../../data');
        if (!isServerless() && !fs.existsSync(logDir)) {
            fs.mkdirSync(logDir, { recursive: true });
        }
        const adminLogFile = path.join(logDir, 'admin_activity.log');
        fs.appendFileSync(adminLogFile, `${formattedLine}\n`, 'utf8');
    } catch {
        // Non-fatal in read-only runtimes
    }
}

async function sendTeamNotification(teamId, title, message, type = 'INFO') {
    if (!teamId) return;
    if (isDbMongo()) {
        try {
            await TeamNotification.create({
                team_id: teamId,
                title,
                message,
                type,
                created_at: new Date()
            });
        } catch (err) {
            console.error('[Notification Mongo Error]:', err.message);
        }
    }
    const db = getSqliteDb();
    if (db) {
        try {
            await db.run(
                `INSERT INTO team_notifications (team_id, title, message, type) VALUES (?, ?, ?, ?)`,
                [teamId, title, message, type]
            );
        } catch (err) {
            console.error('[Notification SQLite Error]:', err.message);
        }
    }
}

module.exports = {
    redactSensitive,
    logActivity,
    sendTeamNotification
};
