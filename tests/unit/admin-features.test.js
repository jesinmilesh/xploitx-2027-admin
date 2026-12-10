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
