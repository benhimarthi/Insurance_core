'use strict';

const crypto = require('crypto');

/**
 * AES-256-GCM for the provider keys stored in Firestore. The master key (32 bytes, base64) lives in
 * Secret Manager (WHATSAPP_SECRETS_KEY). The insurer id is authenticated data: a blob copied to
 * another insurer does not decrypt.
 */
function createCipher(masterKeyBase64) {
  const key = Buffer.from(String(masterKeyBase64 || ''), 'base64');
  if (key.length !== 32) throw new Error('WHATSAPP_SECRETS_KEY must be 32 random bytes, base64 encoded (openssl rand -base64 32).');
  return {
    encrypt(obj, aad) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      c.setAAD(Buffer.from(String(aad)));
      const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
      return { v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') };
    },
    decrypt(blob, aad) {
      if (!blob || blob.v !== 1) throw new Error('unknown key format');
      const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'base64'));
      d.setAAD(Buffer.from(String(aad)));
      d.setAuthTag(Buffer.from(blob.tag, 'base64'));
      return JSON.parse(Buffer.concat([d.update(Buffer.from(blob.data, 'base64')), d.final()]).toString('utf8'));
    },
  };
}

module.exports = { createCipher };
