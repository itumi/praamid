'use strict';

/**
 * Minimal Web Push sender (RFC 8291 aes128gcm payload encryption + RFC 8292 VAPID),
 * built on node:crypto so the workflow needs no npm install. Works with the push
 * services of Safari/iOS (web.push.apple.com), Chrome/Android (FCM) and Firefox.
 *
 * subscription: the browser's PushSubscription JSON { endpoint, keys: { p256dh, auth } }
 */

const crypto = require('crypto');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

function encrypt(payload, p256dh, authSecret) {
  const uaPublic = Buffer.from(p256dh, 'base64url');
  const auth = Buffer.from(authSecret, 'base64url');
  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);

  // IKM = HKDF(auth, shared, "WebPush: info\0" || ua_public || as_public, 32)
  const prkKey = hmac(auth, shared);
  const ikm = hmac(prkKey, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic, Buffer.from([1])]));
  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload, 'utf8'), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

function vapidAuth(endpoint, { privateKeyPem, publicKey, subject }) {
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), { key: privateKeyPem, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${header}.${claims}.${b64u(sig)}, k=${publicKey}`;
}

/**
 * Send one push. Returns { ok, status, gone } — gone=true means the subscription
 * was removed (user turned alerts off / reinstalled) and must be renewed on the page.
 */
async function sendPush(subscription, data, vapid, { ttl = 900, urgency = 'high' } = {}) {
  const sub = typeof subscription === 'string' ? JSON.parse(subscription) : subscription;
  if (!sub || !sub.endpoint || !sub.keys) throw new Error('push: invalid subscription');
  const body = encrypt(JSON.stringify(data), sub.keys.p256dh, sub.keys.auth);
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: vapidAuth(sub.endpoint, vapid),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: urgency,
    },
    body,
    signal: AbortSignal.timeout(15000),
  });
  return { ok: r.status >= 200 && r.status < 300, status: r.status, gone: r.status === 404 || r.status === 410, text: r.ok ? '' : (await r.text()).slice(0, 200) };
}

module.exports = { sendPush, encrypt };
