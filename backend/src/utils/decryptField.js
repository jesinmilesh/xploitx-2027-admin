'use strict';

const crypto = require('crypto');

function getMasterSecret() {
  const dedicated = String(process.env.ENCRYPTION_MASTER_KEY || '').trim();
  if (dedicated) return dedicated;
  const msgKey = String(process.env.MESSAGE_ENCRYPTION_KEY || '').trim();
  if (msgKey) return msgKey;
  const jwt = String(process.env.JWT_SECRET || '').trim();
  if (jwt) return `${jwt}:msg`;
  throw new Error('Missing ENCRYPTION_MASTER_KEY, MESSAGE_ENCRYPTION_KEY, or JWT_SECRET.');
}

function deriveV2Key(masterSecret, keyId) {
  const envName = process.env.NODE_ENV === 'production'
    ? 'production'
    : (process.env.NODE_ENV || 'development');
  const salt = Buffer.from(`xploitx-2027:${envName}:${keyId}`, 'utf8');
  const info = Buffer.from(`xploitx:aes-256-gcm:${keyId}`, 'utf8');
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(masterSecret, 'utf8'), salt, info, 32));
}

function decryptAtRest(value) {
  if (!value || typeof value !== 'string') return value || '';
  // Plaintext legacy records pass through unchanged
  if (!value.startsWith('v2:') && !value.startsWith('v1:')) {
    return value;
  }
  try {
    if (value.startsWith('v2:')) {
      const [, keyId, ivHex, tagHex, cipherHex] = value.split(':');
      const key = deriveV2Key(getMasterSecret(), keyId);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'), {
        authTagLength: 16
      });
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      return decipher.update(cipherHex, 'hex', 'utf8') + decipher.final('utf8');
    }
    // Legacy v1: support
    const [, ivHex, tagHex, cipherHex] = value.split(':');
    const v1Key = crypto.createHash('sha256').update(getMasterSecret()).digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', v1Key, Buffer.from(ivHex, 'hex'), {
      authTagLength: 16
    });
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return decipher.update(cipherHex, 'hex', 'utf8') + decipher.final('utf8');
  } catch (err) {
    console.error('[Decrypt Error]:', err.message);
    return '';
  }
}

module.exports = { decryptAtRest };
