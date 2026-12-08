'use strict';

const { isDbMongo, getSqliteDb } = require('../config/database');
const { Counter } = require('../models/mongooseModels');
const { isEmailConfigured, isSmsConfigured } = require('../config/env');
const { EVENT_INFO } = require('../../../shared/constants');

const VISITOR_COUNTER_KEY = 'site_visitors';

async function readVisitorCount() {
    if (isDbMongo()) {
        const doc = await Counter.findById(VISITOR_COUNTER_KEY).lean();
        return doc ? Number(doc.seq || 0) : 0;
    }
    const db = getSqliteDb();
    if (db) {
        const row = await db.get('SELECT seq FROM counters WHERE name = ?', [VISITOR_COUNTER_KEY]);
        return row ? Number(row.seq || 0) : 0;
    }
    return 0;
}

async function incrementVisitorCount() {
    if (isDbMongo()) {
        const doc = await Counter.findByIdAndUpdate(
            VISITOR_COUNTER_KEY,
            { $inc: { seq: 1 } },
            { upsert: true, new: true, setDefaultsOnInsert: true }
        ).lean();
        return doc ? Number(doc.seq || 1) : 1;
    }
    const db = getSqliteDb();
    if (db) {
        await db.run(
            `INSERT INTO counters (name, seq) VALUES (?, 1)
             ON CONFLICT(name) DO UPDATE SET seq = seq + 1`,
            [VISITOR_COUNTER_KEY]
        );
        const row = await db.get('SELECT seq FROM counters WHERE name = ?', [VISITOR_COUNTER_KEY]);
        return row ? Number(row.seq || 1) : 1;
    }
    return 0;
}

async function getVisitorCount(req, res, next) {
    try {
        const visitors = await readVisitorCount();
        return res.json({ ok: true, visitors });
    } catch (err) {
        return next(err);
    }
}

async function recordVisitorHit(req, res, next) {
    try {
        const visitors = await incrementVisitorCount();
        return res.json({ ok: true, visitors });
    } catch (err) {
        return next(err);
    }
}

async function getHealth(req, res) {
    const mongo = isDbMongo();
    const sqlite = Boolean(getSqliteDb());
    const dbConnected = mongo || sqlite;

    return res.status(dbConnected ? 200 : 503).json({
        ok: dbConnected,
        status: dbConnected ? 'operational' : 'degraded',
        event: EVENT_INFO.SHORT_NAME,
        database: mongo ? 'mongodb' : (sqlite ? 'sqlite' : 'unavailable'),
        capabilities: {
            emailOtpEnabled: isEmailConfigured(),
            phoneOtpEnabled: isSmsConfigured(),
            captchaRequired: true
        },
        timestamp: new Date().toISOString()
    });
}

module.exports = {
    getHealth,
    getVisitorCount,
    recordVisitorHit
};
