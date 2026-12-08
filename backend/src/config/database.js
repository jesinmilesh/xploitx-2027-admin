'use strict';

const dns = require('dns');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const { getBootstrapOperators, getMongoUri, getSqlitePath, isProduction } = require('./env');
const { AdminUser } = require('../models/mongooseModels');
const { initSqliteSchema } = require('../models/sqliteSchema');
const { normalizeRole } = require('../security/rbac');

let sqliteOpen = null;
let sqliteDriver = null;
try {
    sqliteOpen = require('sqlite').open;
    sqliteDriver = require('sqlite3').verbose();
} catch (err) {
    console.warn('[DB Notice] SQLite native driver unavailable:', err.message);
}

if (!global.__xploitxDbState) {
    global.__xploitxDbState = {
        sqliteDb: null,
        sqlitePath: null,
        initPromise: null,
        seededForUri: null
    };
}

function isDbMongo() {
    return Boolean(mongoose.connection && mongoose.connection.readyState === 1);
}

function getSqliteDb() {
    return global.__xploitxDbState.sqliteDb;
}

async function seedBootstrapOperators() {
    const operators = getBootstrapOperators();
    if (!operators.length) return;

    for (const op of operators) {
        const usernameLower = op.username.toLowerCase();
        const role = normalizeRole(op.role) || 'admin';
        const passwordHash = op.passwordHash || (op.password ? await bcrypt.hash(op.password, 12) : null);
        if (!passwordHash) continue;

        if (isDbMongo()) {
            const existing = await AdminUser.findOne({ username_lower: usernameLower }).lean();
            if (!existing) {
                await AdminUser.create({
                    username: op.username,
                    username_lower: usernameLower,
                    email: op.email || null,
                    role,
                    password_hash: passwordHash,
                    mfa_enabled: Boolean(op.mfaEnabled),
                    mfa_secret: op.mfaSecret || null,
                    is_active: true
                });
            }
        }

        const db = getSqliteDb();
        if (db) {
            const existing = await db.get('SELECT id FROM admin_users WHERE username_lower = ?', [usernameLower]);
            if (!existing) {
                await db.run(
                    `INSERT INTO admin_users (username, username_lower, email, role, password_hash, mfa_enabled, mfa_secret, is_active)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
                    [op.username, usernameLower, op.email || null, role, passwordHash, op.mfaEnabled ? 1 : 0, op.mfaSecret || null]
                );
            }
        }
    }
}

async function initialiseDatabase({ force = false } = {}) {
    const mongoUri = getMongoUri();
    const prod = isProduction();

    if (!force && (isDbMongo() || (!mongoUri && !prod && getSqliteDb()))) {
        return {
            mongo: isDbMongo(),
            sqlite: Boolean(getSqliteDb())
        };
    }

    if (global.__xploitxDbState.initPromise && !force) {
        return global.__xploitxDbState.initPromise;
    }

    const runner = (async () => {
        if (prod && !mongoUri && process.env.ALLOW_SQLITE_IN_TEST !== 'true') {
            console.error('[DB Error] MONGODB_URI is not configured in production environment.');
            throw new Error('Production database unavailable: MONGODB_URI is not configured.');
        }

        if (mongoUri && !isDbMongo()) {
            const connectOpts = {
                maxPoolSize: 10,
                serverSelectionTimeoutMS: 4500,
                connectTimeoutMS: 4500,
                socketTimeoutMS: 45000
            };

            if (!global.__xploitxMongoListenersAttached) {
                global.__xploitxMongoConnectedOnce = false;
                mongoose.connection.on('connected', () => {
                    global.__xploitxMongoConnectedOnce = true;
                });
                mongoose.connection.on('error', (connErr) => {
                    if (global.__xploitxMongoConnectedOnce) {
                        console.error('[DB Connection Error]:', connErr && connErr.message ? connErr.message : connErr);
                    }
                });
                mongoose.connection.on('disconnected', () => {
                    if (global.__xploitxMongoConnectedOnce) {
                        console.warn('[DB Notice]: MongoDB connection closed.');
                    }
                });
                global.__xploitxMongoListenersAttached = true;
            }

            try {
                if (mongoose.connection.readyState === 3) {
                    try { await mongoose.disconnect(); } catch {}
                }
                await mongoose.connect(mongoUri, connectOpts);
            } catch (err) {
                const isSrvDnsError = mongoUri.startsWith('mongodb+srv://') &&
                    /querySrv|queryTxt|ECONNREFUSED|ESERVFAIL|ETIMEOUT|ENOTFOUND/i.test(String(err && err.message || ''));

                if (isSrvDnsError && process.env.NODE_ENV !== 'test') {
                    console.warn('[DB Notice] Default DNS could not resolve Atlas SRV record; retrying with 1.1.1.1 / 8.8.8.8...');
                    try {
                        dns.setServers(['1.1.1.1', '8.8.8.8']);
                        await mongoose.connect(mongoUri, connectOpts);
                    } catch (retryErr) {
                        console.error('[DB Error] MongoDB connection failed:', retryErr.message);
                        if (prod) {
                            throw new Error('Production database unavailable: MongoDB connection failed.');
                        }
                    }
                } else {
                    console.error('[DB Error] MongoDB connection failed:', err.message);
                    if (prod) {
                        throw new Error('Production database unavailable: MongoDB connection failed.');
                    }
                }
            }
        }

        const allowSqlite = !isDbMongo() && (!prod || process.env.ALLOW_SQLITE_IN_TEST === 'true');
        if (allowSqlite && sqliteOpen && sqliteDriver) {
            const targetSqlite = getSqlitePath();
            if (!global.__xploitxDbState.sqliteDb || global.__xploitxDbState.sqlitePath !== targetSqlite) {
                if (global.__xploitxDbState.sqliteDb) {
                    try { await global.__xploitxDbState.sqliteDb.close(); } catch {}
                }
                const dir = path.dirname(targetSqlite);
                if (targetSqlite !== ':memory:' && !fs.existsSync(dir)) {
                    fs.mkdirSync(dir, { recursive: true });
                }
                const db = await sqliteOpen({
                    filename: targetSqlite,
                    driver: sqliteDriver.Database
                });
                await initSqliteSchema(db);
                global.__xploitxDbState.sqliteDb = db;
                global.__xploitxDbState.sqlitePath = targetSqlite;
            }
        }

        if (!isDbMongo() && !getSqliteDb()) {
            throw new Error('Database service unavailable: neither MongoDB nor SQLite initialized.');
        }

        await seedBootstrapOperators();
        return {
            mongo: isDbMongo(),
            sqlite: Boolean(global.__xploitxDbState.sqliteDb)
        };
    })();

    global.__xploitxDbState.initPromise = runner;
    try {
        return await runner;
    } finally {
        if (global.__xploitxDbState.initPromise === runner) {
            global.__xploitxDbState.initPromise = null;
        }
    }
}

async function closeDatabases() {
    global.__xploitxDbState.initPromise = null;
    if (global.__xploitxDbState.sqliteDb) {
        try { await global.__xploitxDbState.sqliteDb.close(); } catch {}
        global.__xploitxDbState.sqliteDb = null;
        global.__xploitxDbState.sqlitePath = null;
    }
    if (mongoose.connection && mongoose.connection.readyState !== 0) {
        try { await mongoose.disconnect(); } catch {}
    }
}

module.exports = {
    isDbMongo,
    getSqliteDb,
    initialiseDatabase,
    seedBootstrapOperators,
    closeDatabases
};
