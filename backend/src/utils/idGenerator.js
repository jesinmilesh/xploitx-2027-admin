'use strict';

const crypto = require('crypto');
const { isDbMongo, getSqliteDb } = require('../config/database');
const { Team, Counter, OdLetter } = require('../models/mongooseModels');

const { escapeRegex } = require('../security/sanitize');

function extractTeamSequence(teamId, expectedPrefix = null) {
    if (!teamId || typeof teamId !== 'string') return 0;
    const rx = expectedPrefix
        ? new RegExp(`^${escapeRegex(expectedPrefix)}-(\\d+)$`, 'i')
        : /^XCTF-(?:26|27)-(\d+)$/i;
    const match = teamId.match(rx);
    return match ? parseInt(match[1], 10) : 0;
}

/**
 * Generates an atomic monotonically increasing Team ID (XCTF-27-XXXX) across MongoDB and SQLite,
 * immune to concurrent registration race conditions.
 */
async function getNextTeamId() {
    const prefix = (process.env.TEAM_ID_PREFIX || 'XCTF-27').trim();
    const counterKey = `team_id_seq_${prefix.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;

    if (isDbMongo()) {
        let counterDoc = await Counter.findById(counterKey).lean();
        if (!counterDoc) {
            const teams = await Team.find({}, { team_id: 1 }).lean();
            let maxSeq = 0;
            for (const t of teams) {
                const n = extractTeamSequence(t.team_id, prefix);
                if (n > maxSeq) maxSeq = n;
            }
            try {
                await Counter.create({ _id: counterKey, seq: maxSeq });
            } catch {
                // Concurrent init ignored
            }
        }

        const updated = await Counter.findOneAndUpdate(
            { _id: counterKey },
            { $inc: { seq: 1 } },
            { upsert: true, returnDocument: 'after' }
        );
        let candidateSeq = updated.seq;

        // Extra defensive collision loop against out-of-band records
        while (await Team.exists({ team_id: `${prefix}-${String(candidateSeq).padStart(4, '0')}` })) {
            const bumped = await Counter.findOneAndUpdate(
                { _id: counterKey },
                { $inc: { seq: 1 } },
                { returnDocument: 'after' }
            );
            candidateSeq = bumped.seq;
        }
        return `${prefix}-${String(candidateSeq).padStart(4, '0')}`;
    }

    const db = getSqliteDb();
    if (db) {
        const existingCounter = await db.get('SELECT seq FROM counters WHERE name = ?', [counterKey]);
        if (!existingCounter) {
            const rows = await db.all('SELECT team_id FROM teams');
            let maxSeq = 0;
            for (const r of rows) {
                const n = extractTeamSequence(r.team_id, prefix);
                if (n > maxSeq) maxSeq = n;
            }
            await db.run('INSERT OR IGNORE INTO counters (name, seq) VALUES (?, ?)', [counterKey, maxSeq]);
        }

        await db.run('UPDATE counters SET seq = seq + 1 WHERE name = ?', [counterKey]);
        const row = await db.get('SELECT seq FROM counters WHERE name = ?', [counterKey]);
        let candidateSeq = row ? row.seq : 1;

        while (await db.get('SELECT 1 FROM teams WHERE team_id = ?', [`${prefix}-${String(candidateSeq).padStart(4, '0')}`])) {
            await db.run('UPDATE counters SET seq = seq + 1 WHERE name = ?', [counterKey]);
            const nextRow = await db.get('SELECT seq FROM counters WHERE name = ?', [counterKey]);
            candidateSeq = nextRow.seq;
        }
        return `${prefix}-${String(candidateSeq).padStart(4, '0')}`;
    }

    return `${prefix}-${String(crypto.randomInt(1000, 9999))}`;
}

async function generateUniqueOdReferenceId(teamId) {
    const cleanNumeric = String(teamId || '0000').replace(/^XCTF-(?:26|27)-/i, '').replace(/[^A-Za-z0-9]/g, '');
    const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    const candidate = `XCTF-27-OD-${cleanNumeric}-${suffix}`;

    if (isDbMongo()) {
        const exists = await OdLetter.exists({ reference_id: candidate });
        if (!exists) return candidate;
        return `XCTF-27-OD-${cleanNumeric}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    }
    const db = getSqliteDb();
    if (db) {
        const exists = await db.get('SELECT 1 FROM od_letters WHERE reference_id = ?', [candidate]);
        if (!exists) return candidate;
        return `XCTF-27-OD-${cleanNumeric}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    }
    return candidate;
}

module.exports = {
    extractTeamSequence,
    getNextTeamId,
    generateUniqueOdReferenceId
};
