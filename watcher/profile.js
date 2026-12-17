'use strict';

/**
 * Per-person profiles. The page (docs/index.html) keeps each person's details on
 * their own phone and, when they start a watch, encrypts them for the bot:
 *
 *   "v1." + b64(RSA-OAEP-SHA256(aesKey)) + "." + b64(iv) + "." + b64(AES-256-GCM(json))
 *
 * using profilePublicKey from docs/keys.json. Only the workflow holds the private
 * key (secret PROFILE_PRIVATE_KEY), so the public run logs only ever show the
 * scrambled string.
 *
 * Profile JSON: { name, email, phone, reg, isikukood, banks: ["luminor"], push: <PushSubscription JSON> }
 */

const crypto = require('crypto');

function decryptProfile(blob, privateKeyPem) {
  const [v, wrapped, iv, data] = String(blob).trim().split('.');
  if (v !== 'v1' || !wrapped || !iv || !data) throw new Error('profile: unknown format');
  const key = crypto.privateDecrypt(
    { key: privateKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(wrapped, 'base64'),
  );
  const buf = Buffer.from(data, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(buf.subarray(buf.length - 16));
  const json = Buffer.concat([decipher.update(buf.subarray(0, buf.length - 16)), decipher.final()]);
  return JSON.parse(json.toString('utf8'));
}

/** Same format as the page produces (used for tests and the CLI). */
function encryptProfile(profile, publicKeyB64) {
  const pub = crypto.createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(profile), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  const wrapped = crypto.publicEncrypt({ key: pub, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key);
  return ['v1', wrapped.toString('base64'), iv.toString('base64'), ct.toString('base64')].join('.');
}

module.exports = { decryptProfile, encryptProfile };
