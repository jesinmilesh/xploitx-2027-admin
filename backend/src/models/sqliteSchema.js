'use strict';

async function safeAlter(db, sql) {
    try {
        await db.run(sql);
    } catch {
        // Column already exists
    }
}

async function initSqliteSchema(db) {
    if (!db) return;

    await db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA busy_timeout = 5000;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;
    `);

    await db.run(`CREATE TABLE IF NOT EXISTS teams (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team_id TEXT UNIQUE,
        name TEXT UNIQUE,
        email TEXT UNIQUE,
        event TEXT,
        transaction_id TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        payment_proof TEXT,
        payment_proof_data TEXT,
        payment_verified INTEGER DEFAULT 0,
        rejection_reason TEXT,
        verified_by TEXT,
        verified_at DATETIME,
        amount_inr INTEGER DEFAULT 150,
        day TEXT,
        participation_type TEXT DEFAULT 'offline',
        terms_version TEXT DEFAULT 'v2027.1',
        terms_accepted_at DATETIME
    )`);

    await safeAlter(db, `ALTER TABLE teams ADD COLUMN payment_proof TEXT`);
    await safeAlter(db, `ALTER TABLE teams ADD COLUMN payment_proof_data TEXT`);
    await safeAlter(db, `ALTER TABLE teams ADD COLUMN payment_verified INTEGER DEFAULT 0`);
    await safeAlter(db, `ALTER TABLE teams ADD COLUMN rejection_reason TEXT`);
    await safeAlter(db, `ALTER TABLE teams ADD COLUMN verified_by TEXT`);
    await safeAlter(db, `ALTER TABLE teams ADD COLUMN verified_at DATETIME`);
    await safeAlter(db, `ALTER TABLE teams ADD COLUMN amount_inr INTEGER DEFAULT 150`);
    await safeAlter(db, `ALTER TABLE teams ADD COLUMN day TEXT`);
    await safeAlter(db, `ALTER TABLE teams ADD COLUMN participation_type TEXT DEFAULT 'offline'`);
    await safeAlter(db, `ALTER TABLE teams ADD COLUMN terms_version TEXT`);
    await safeAlter(db, `ALTER TABLE teams ADD COLUMN terms_accepted_at DATETIME`);

    await db.run(`CREATE TABLE IF NOT EXISTS members (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team_db_id INTEGER,
        name TEXT,
        age INTEGER,
        email TEXT,
        phone TEXT,
        whatsapp TEXT,
        college TEXT,
        district TEXT,
        state TEXT,
        department TEXT,
        year TEXT,
        register_no TEXT,
        country TEXT DEFAULT 'India',
        role TEXT,
        attendance_status TEXT DEFAULT 'ABSENT',
        entry_time DATETIME,
        laptop_ack INTEGER DEFAULT 0,
        internet_ack INTEGER DEFAULT 0,
        tech_ack_timestamp TEXT,
        tech_ack_policy_version TEXT,
        FOREIGN KEY(team_db_id) REFERENCES teams(id) ON DELETE CASCADE
    )`);

    await safeAlter(db, `ALTER TABLE members ADD COLUMN state TEXT`);
    await safeAlter(db, `ALTER TABLE members ADD COLUMN department TEXT`);
    await safeAlter(db, `ALTER TABLE members ADD COLUMN year TEXT`);
    await safeAlter(db, `ALTER TABLE members ADD COLUMN register_no TEXT`);
    await safeAlter(db, `ALTER TABLE members ADD COLUMN country TEXT`);
    await safeAlter(db, `ALTER TABLE members ADD COLUMN attendance_status TEXT DEFAULT 'ABSENT'`);
    await safeAlter(db, `ALTER TABLE members ADD COLUMN entry_time DATETIME`);
    await safeAlter(db, `ALTER TABLE members ADD COLUMN laptop_ack INTEGER DEFAULT 0`);
    await safeAlter(db, `ALTER TABLE members ADD COLUMN internet_ack INTEGER DEFAULT 0`);
    await safeAlter(db, `ALTER TABLE members ADD COLUMN tech_ack_timestamp TEXT`);
    await safeAlter(db, `ALTER TABLE members ADD COLUMN tech_ack_policy_version TEXT`);

    await db.run(`CREATE TABLE IF NOT EXISTS technical_acknowledgements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        participant_id INTEGER,
        team_id TEXT NOT NULL,
        member_email TEXT,
        member_role TEXT,
        laptop_acknowledged INTEGER NOT NULL DEFAULT 0,
        internet_acknowledged INTEGER NOT NULL DEFAULT 0,
        accepted_at DATETIME NOT NULL,
        policy_version TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS attendance (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team_id TEXT UNIQUE,
        team_name TEXT UNIQUE,
        team_leader_name TEXT,
        team_leader_phone TEXT,
        status TEXT DEFAULT 'ABSENT',
        entry_time DATETIME DEFAULT CURRENT_TIMESTAMP,
        marked_by TEXT
    )`);
    await safeAlter(db, `ALTER TABLE attendance ADD COLUMN marked_by TEXT`);

    await db.run(`CREATE TABLE IF NOT EXISTS otps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'registration',
        otp TEXT NOT NULL,
        expires_at DATETIME NOT NULL,
        attempts INTEGER DEFAULT 0,
        last_sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(email, purpose)
    )`);
    await safeAlter(db, `ALTER TABLE otps ADD COLUMN purpose TEXT DEFAULT 'registration'`);
    await safeAlter(db, `ALTER TABLE otps ADD COLUMN last_sent_at DATETIME`);

    await db.run(`CREATE TABLE IF NOT EXISTS phone_otps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        phone TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'registration',
        otp TEXT NOT NULL,
        expires_at DATETIME NOT NULL,
        attempts INTEGER DEFAULT 0,
        last_sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(phone, purpose)
    )`);
    await safeAlter(db, `ALTER TABLE phone_otps ADD COLUMN purpose TEXT DEFAULT 'registration'`);
    await safeAlter(db, `ALTER TABLE phone_otps ADD COLUMN last_sent_at DATETIME`);

    await db.run(`CREATE TABLE IF NOT EXISTS activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT,
        actor TEXT DEFAULT 'SYSTEM',
        actor_role TEXT DEFAULT 'system',
        ip TEXT DEFAULT '',
        action TEXT,
        details TEXT,
        formatted TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    await safeAlter(db, `ALTER TABLE activity_logs ADD COLUMN actor TEXT DEFAULT 'SYSTEM'`);
    await safeAlter(db, `ALTER TABLE activity_logs ADD COLUMN actor_role TEXT DEFAULT 'system'`);
    await safeAlter(db, `ALTER TABLE activity_logs ADD COLUMN ip TEXT DEFAULT ''`);

    await db.run(`CREATE TABLE IF NOT EXISTS team_change_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team_id TEXT NOT NULL,
        team_db_id INTEGER NOT NULL,
        requester_member_id INTEGER NOT NULL,
        requester_name TEXT NOT NULL,
        requester_email TEXT NOT NULL,
        requester_role TEXT NOT NULL,
        request_type TEXT NOT NULL,
        target_member_id INTEGER,
        target_member_name TEXT,
        requested_data TEXT NOT NULL,
        current_data TEXT,
        status TEXT DEFAULT 'PENDING',
        admin_notes TEXT,
        reviewed_by TEXT,
        reviewed_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS team_notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team_id TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        type TEXT DEFAULT 'INFO',
        is_read INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS team_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team_id TEXT NOT NULL,
        sender_type TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        sender_email TEXT,
        sender_role TEXT,
        message_text TEXT NOT NULL,
        category TEXT DEFAULT 'General',
        is_read INTEGER DEFAULT 0,
        idempotency_key TEXT UNIQUE,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS announcements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'General',
        target_audience TEXT DEFAULT 'ALL',
        author_name TEXT NOT NULL,
        is_urgent INTEGER DEFAULT 0,
        idempotency_key TEXT UNIQUE,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS announcement_reads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        announcement_id INTEGER NOT NULL,
        team_id TEXT NOT NULL,
        read_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(announcement_id, team_id)
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS revoked_tokens (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_hash TEXT UNIQUE NOT NULL,
        expires_at DATETIME NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS od_letters (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team_id TEXT NOT NULL,
        team_db_id INTEGER NOT NULL,
        reference_id TEXT UNIQUE NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        requested_by_member_id INTEGER,
        requested_by_name TEXT,
        requested_by_email TEXT,
        requested_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        reviewed_by TEXT,
        reviewed_at DATETIME,
        admin_notes TEXT,
        rejection_reason TEXT,
        revocation_reason TEXT,
        revoked_at DATETIME,
        roster_snapshot TEXT,
        verification_hash TEXT,
        download_count INTEGER DEFAULT 0,
        last_downloaded_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS registration_drafts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        draft_token TEXT UNIQUE NOT NULL,
        participation_type TEXT NOT NULL DEFAULT 'offline',
        step INTEGER DEFAULT 1,
        team_name TEXT,
        leader_email TEXT,
        leader_phone TEXT,
        email_verified INTEGER DEFAULT 0,
        phone_verified INTEGER DEFAULT 0,
        terms_version TEXT,
        terms_accepted_at DATETIME,
        team_size INTEGER DEFAULT 1,
        draft_data TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        expires_at DATETIME NOT NULL
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS counters (
        name TEXT PRIMARY KEY,
        seq INTEGER NOT NULL DEFAULT 0
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS admin_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL,
        username_lower TEXT UNIQUE NOT NULL,
        email TEXT,
        role TEXT NOT NULL DEFAULT 'admin',
        password_hash TEXT NOT NULL,
        mfa_enabled INTEGER DEFAULT 0,
        mfa_secret TEXT,
        is_active INTEGER DEFAULT 1,
        failed_attempts INTEGER DEFAULT 0,
        locked_until DATETIME,
        last_login_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS payment_proof_blobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT UNIQUE NOT NULL,
        team_id TEXT,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        data_base64 TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS used_captchas (
        nonce TEXT UNIQUE NOT NULL,
        expires_at DATETIME NOT NULL
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS international_interests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        country TEXT NOT NULL,
        organization TEXT,
        role_type TEXT DEFAULT 'Student',
        track_interest TEXT DEFAULT 'International Online',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    await db.run(`CREATE TABLE IF NOT EXISTS sponsor_inquiries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT,
        company TEXT,
        organization TEXT,
        email TEXT,
        phone TEXT,
        tier TEXT,
        amount TEXT,
        message TEXT,
        status TEXT DEFAULT 'NEW',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    await db.exec(`
        CREATE INDEX IF NOT EXISTS idx_members_team_db ON members(team_db_id);
        CREATE INDEX IF NOT EXISTS idx_members_email ON members(LOWER(email));
        CREATE INDEX IF NOT EXISTS idx_team_messages_team_created ON team_messages(team_id, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_team_notifications_team ON team_notifications(team_id, is_read, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_od_letters_team ON od_letters(team_id, status);
    `);
}

module.exports = {
    initSqliteSchema
};
