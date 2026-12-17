'use strict';

/**
 * Notifications for one person, sent to every channel they have:
 *  - Web Push to their phone (the page added to the Home Screen; Safari on iOS 16.4+,
 *    Chrome on Android), when their profile carries a push subscription;
 *  - ntfy (https://ntfy.sh) when an ntfy topic is configured (legacy, owner only).
 *
 * Call setTargets() once, then notify({ title, message, priority, links }).
 * `links` ([{ label, url }], e.g. bank payment links) is what tapping opens: with
 * one link the page forwards straight to it, with several it shows a button each.
 */

const fs = require('fs');
const path = require('path');
const { sendPush } = require('./webpush');

let targets = { push: null, ntfyTopic: process.env.NTFY_TOPIC || '' };
let pushGone = false;

function setTargets(t) { targets = { ...targets, ...t }; }
const hasChannel = () => Boolean((targets.push && process.env.VAPID_PRIVATE_KEY) || targets.ntfyTopic);

function vapid() {
  const pem = process.env.VAPID_PRIVATE_KEY;
  if (!pem) return null;
  const keys = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'keys.json'), 'utf8'));
  return { privateKeyPem: pem, publicKey: keys.vapidPublicKey, subject: keys.vapidSubject };
}

const PAGE = (process.env.PAGES_URL || 'https://itumi.github.io/praamid/').replace(/\/?$/, '/');

async function viaPush({ title, message, priority, links, tag }) {
  const v = vapid();
  if (!targets.push || !v || pushGone) return false;
  // Tapping opens the page; with pay links it forwards to them (see #pay in docs/index.html).
  const open = links && links.length ? `${PAGE}#pay=${Buffer.from(JSON.stringify(links)).toString('base64url')}` : PAGE;
  try {
    const r = await sendPush(targets.push, { title, body: message, url: open, tag: tag || undefined },
      v, { urgency: priority >= 4 ? 'high' : 'normal', ttl: priority >= 4 ? 900 : 3600 });
    if (r.gone) { pushGone = true; console.log('[push] subscription expired: turn alerts on again on the page'); }
    else if (!r.ok) console.log(`[push failed: HTTP ${r.status}] ${r.text}`);
    return r.ok;
  } catch (e) {
    console.log(`[push failed: ${e.message}]`);
    return false;
  }
}

async function viaNtfy({ title, message, priority, links }) {
  if (!targets.ntfyTopic) return false;
  const server = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, '');
  const body = { topic: targets.ntfyTopic, title, message, priority };
  if (links && links.length) {
    body.click = links[0].url;
    body.actions = links.slice(0, 3).map((l) => ({ action: 'view', label: l.label, url: l.url, clear: true }));
  }
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.NTFY_TOKEN) headers.Authorization = `Bearer ${process.env.NTFY_TOKEN}`;
    const r = await fetch(server, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    if (!r.ok) console.log(`[ntfy failed: HTTP ${r.status}]`);
    return r.ok;
  } catch (e) {
    console.log(`[ntfy failed: ${e.message}]`);
    return false;
  }
}

/** Returns true if at least one channel accepted the message. */
async function notify(msg) {
  const m = { priority: 3, ...msg };
  const results = await Promise.all([viaPush(m), viaNtfy(m)]);
  if (!targets.push && !targets.ntfyTopic) console.log(`[notify skipped: no alert channel] ${m.title}`);
  return results.some(Boolean);
}

module.exports = { notify, setTargets, hasChannel };
