'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { generateODPdfInternal, generateRulesPdfInternal, generateQrWithLogo } = require('../../backend/src/services/odService');

test('generateODPdfInternal generates a valid PDF buffer for 3 members', async () => {
    const buf = await generateODPdfInternal(
        {
            team_id: 'XCTF-27-0042',
            name: 'CyberSentinels',
            college: 'Prathyusha Engineering College',
            members: [
                { name: 'Jesin Milesh', role: 'LEADER', college: 'Prathyusha Engineering College', year: '3rd Year' },
                { name: 'Ashish Kumar', role: 'MEMBER', college: 'Prathyusha Engineering College', year: '3rd Year' },
                { name: 'Jeshwanth R', role: 'MEMBER', college: 'Prathyusha Engineering College', year: '3rd Year' }
            ]
        },
        { referenceId: 'XCTF-27-OD-0042', issueDate: new Date('2027-02-08') }
    );

    assert.ok(Buffer.isBuffer(buf));
    assert.ok(buf.length > 1000);
    assert.equal(buf.subarray(0, 5).toString('utf8'), '%PDF-');
});

test('generateQrWithLogo returns a PNG data URI', async () => {
    const uri = await generateQrWithLogo('XCTF-27-0042');
    assert.ok(typeof uri === 'string');
    assert.ok(uri.startsWith('data:image/png;base64,'));
    const raw = Buffer.from(uri.replace(/^data:image\/png;base64,/, ''), 'base64');
    assert.ok(raw.length > 100);
});

test('generateRulesPdfInternal generates a valid Rules PDF buffer', async () => {
    const buf = await generateRulesPdfInternal();
    assert.ok(Buffer.isBuffer(buf));
    assert.ok(buf.length > 1000);
    assert.equal(buf.subarray(0, 5).toString('utf8'), '%PDF-');
});

test('decryptAtRest decrypts v2:, v1:, and passes plaintext through unchanged', () => {
    const crypto = require('crypto');
    const { decryptAtRest } = require('../../backend/src/utils/decryptField');

    const prevMaster = process.env.ENCRYPTION_MASTER_KEY;
    const prevEnv = process.env.NODE_ENV;
    process.env.ENCRYPTION_MASTER_KEY = 'test-master-secret-key';
    process.env.NODE_ENV = 'production';

    try {
        // Plaintext passthrough
        assert.equal(decryptAtRest('UTR1234567890'), 'UTR1234567890');
        assert.equal(decryptAtRest(''), '');

        // v2: HKDF AES-256-GCM
        const keyId = 'k1';
        const salt = Buffer.from(`xploitx-2027:production:${keyId}`, 'utf8');
        const info = Buffer.from(`xploitx:aes-256-gcm:${keyId}`, 'utf8');
        const v2Key = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(process.env.ENCRYPTION_MASTER_KEY, 'utf8'), salt, info, 32));
        const iv2 = crypto.randomBytes(12);
        const cipher2 = crypto.createCipheriv('aes-256-gcm', v2Key, iv2, { authTagLength: 16 });
        const enc2 = cipher2.update('412345678901', 'utf8', 'hex') + cipher2.final('hex');
        const tag2 = cipher2.getAuthTag().toString('hex');
        const v2Payload = `v2:${keyId}:${iv2.toString('hex')}:${tag2}:${enc2}`;
        assert.equal(decryptAtRest(v2Payload), '412345678901');

        // v1: legacy SHA-256 AES-256-GCM
        const v1Key = crypto.createHash('sha256').update(process.env.ENCRYPTION_MASTER_KEY).digest();
        const iv1 = crypto.randomBytes(12);
        const cipher1 = crypto.createCipheriv('aes-256-gcm', v1Key, iv1, { authTagLength: 16 });
        const enc1 = cipher1.update('LEGACY_UTR_999', 'utf8', 'hex') + cipher1.final('hex');
        const tag1 = cipher1.getAuthTag().toString('hex');
        const v1Payload = `v1:${iv1.toString('hex')}:${tag1}:${enc1}`;
        assert.equal(decryptAtRest(v1Payload), 'LEGACY_UTR_999');
    } finally {
        if (prevMaster === undefined) delete process.env.ENCRYPTION_MASTER_KEY;
        else process.env.ENCRYPTION_MASTER_KEY = prevMaster;
        if (prevEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevEnv;
    }
});
