'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const tempDbPath = path.join(os.tmpdir(), `xploitx_test_${process.pid}_${Date.now()}.db`);
process.env.NODE_ENV = 'development';
process.env.SQLITE_DB_PATH = tempDbPath;
process.env.ALLOW_SQLITE_IN_TEST = 'true';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'ci_test_jwt_secret_2027';
process.env.ADMIN_PASS_ADMINISTRATOR = process.env.ADMIN_PASS_ADMINISTRATOR || 'Admin@XCTF27#';
process.env.ADMIN_PASS_ASHISH = process.env.ADMIN_PASS_ASHISH || 'XploitX@Ashish';

require('../../backend/src/config/env');
process.env.MONGODB_URI = '';
process.env.BREVO_API_KEY = '';
process.env.SMTP_HOST = '';

const { initialiseDatabase, getSqliteDb, closeDatabases } = require('../../backend/src/config/database');
const { createApp } = require('../../backend/src/app');

let server;
let baseUrl;

test.before(async () => {
    try { fs.unlinkSync(tempDbPath); } catch {}
    await initialiseDatabase({ force: true });
    const app = createApp();
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    if (server) {
        await new Promise((resolve) => server.close(resolve));
    }
    await closeDatabases();
    try { fs.unlinkSync(tempDbPath); } catch {}
});

test('Admin API end-to-end: auth, logs restriction, team ordering, edit, verify/OD, sponsors, delete', async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    assert.equal(health.status, 200);

    // Non-Administrator login cannot read activity logs
    const ashishLogin = await fetch(`${baseUrl}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'Ashish', password: process.env.ADMIN_PASS_ASHISH })
    });
    assert.equal(ashishLogin.status, 200);
    const ashishBody = await ashishLogin.json();
    const ashishLogs = await fetch(`${baseUrl}/api/admin/activity-log`, {
        headers: { Authorization: `Bearer ${ashishBody.token}` }
    });
    assert.equal(ashishLogs.status, 403);

    // Administrator login can read activity logs
    const adminLogin = await fetch(`${baseUrl}/api/admin/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'Administrator', password: process.env.ADMIN_PASS_ADMINISTRATOR })
    });
    assert.equal(adminLogin.status, 200);
    const adminBody = await adminLogin.json();
    const adminLogs = await fetch(`${baseUrl}/api/admin/activity-log`, {
        headers: { Authorization: `Bearer ${adminBody.token}` }
    });
    assert.equal(adminLogs.status, 200);

    // Seed two teams out of order and verify ascending team_id sort
    const db = getSqliteDb();
    const t2 = await db.run(
        `INSERT INTO teams (team_id, name, email, event, participation_type, transaction_id, payment_verified, amount_inr)
         VALUES ('XCTF-27-0002', 'BetaSquad', 'beta@example.com', 'XploitX 2.0 CTF (Offline)', 'offline', 'UTR002', 0, 150)`
    );
    await db.run(
        `INSERT INTO members (team_db_id, name, email, phone, whatsapp, college, department, year, role)
         VALUES (?, 'Beta Leader', 'beta@example.com', '9876543211', '9876543211', 'PEC', 'CSE', '3rd Year', 'LEADER')`,
        [t2.lastID]
    );
    const t1 = await db.run(
        `INSERT INTO teams (team_id, name, email, event, participation_type, transaction_id, payment_verified, amount_inr)
         VALUES ('XCTF-27-0001', 'AlphaSquad', 'alpha@example.com', 'XploitX 2.0 CTF (Offline)', 'offline', 'UTR001', 0, 150)`
    );
    await db.run(
        `INSERT INTO members (team_db_id, name, email, phone, whatsapp, college, department, year, role)
         VALUES (?, 'Alpha Leader', 'alpha@example.com', '9876543210', '9876543210', 'PEC', 'Cyber Security', '3rd Year', 'LEADER')`,
        [t1.lastID]
    );

    const dataRes = await fetch(`${baseUrl}/api/admin/data`, {
        headers: { Authorization: `Bearer ${adminBody.token}` }
    });
    assert.equal(dataRes.status, 200);
    const dataJson = await dataRes.json();
    assert.equal(dataJson.teams.length, 2);
    assert.equal(dataJson.teams[0].team_id, 'XCTF-27-0001');
    assert.equal(dataJson.teams[1].team_id, 'XCTF-27-0002');

    // Edit team
    const alpha = dataJson.teams[0];
    const updRes = await fetch(`${baseUrl}/api/admin/update_team`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminBody.token}`
        },
        body: JSON.stringify({
            teamId: 'XCTF-27-0001',
            name: 'AlphaSquadUpdated',
            event: 'XploitX 2.0 CTF (Offline)',
            members: [
                {
                    id: alpha.members[0].id,
                    name: 'Alpha Leader Updated',
                    email: 'alpha@example.com',
                    phone: '9876543210',
                    college: 'Prathyusha Engineering College',
                    department: 'Cyber Security',
                    year: '4th Year',
                    role: 'LEADER'
                }
            ]
        })
    });
    assert.equal(updRes.status, 200);

    // Verify payment & download OD letter PDF
    const verRes = await fetch(`${baseUrl}/api/admin/verify_payment`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminBody.token}`
        },
        body: JSON.stringify({ teamId: 'XCTF-27-0001' })
    });
    assert.equal(verRes.status, 200);
    const odRes = await fetch(`${baseUrl}/api/admin/od_letter/XCTF-27-0001`, {
        headers: { Authorization: `Bearer ${adminBody.token}` }
    });
    assert.equal(odRes.status, 200);
    assert.equal(odRes.headers.get('content-type'), 'application/pdf');

    // Sponsors endpoint
    await db.run(
        `INSERT INTO sponsor_inquiries (name, company, email, phone, tier, amount, message)
         VALUES ('Sponsor Rep', 'SecCorp', 'rep@seccorp.io', '9876543219', 'Gold', '50000', 'Sponsoring CTF')`
    );
    const spRes = await fetch(`${baseUrl}/api/admin/sponsors`, {
        headers: { Authorization: `Bearer ${adminBody.token}` }
    });
    assert.equal(spRes.status, 200);
    const spJson = await spRes.json();
    assert.equal(spJson.sponsors.length, 1);
    assert.equal(spJson.sponsors[0].company, 'SecCorp');

    // Delete team
    const delRes = await fetch(`${baseUrl}/api/admin/delete_team`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminBody.token}`
        },
        body: JSON.stringify({ teamId: 'XCTF-27-0001' })
    });
    assert.equal(delRes.status, 200);
    const afterDel = await fetch(`${baseUrl}/api/admin/data`, {
        headers: { Authorization: `Bearer ${adminBody.token}` }
    });
    const afterDelJson = await afterDel.json();
    assert.equal(afterDelJson.teams.length, 1);
    assert.equal(afterDelJson.teams[0].team_id, 'XCTF-27-0002');
});
