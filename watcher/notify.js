'use strict';

/**
 * Push notifications through ntfy (https://ntfy.sh): install the ntfy app,
 * subscribe to your secret topic name, and set it as the NTFY_TOPIC secret.
 * Uses JSON publishing so Estonian characters in titles survive.
 */

async function notify({ title, message, priority = 3, tags = [], click, actions = [] }) {
  const topic = process.env.NTFY_TOPIC;
  if (!topic) {
    console.log(`[notify skipped: no NTFY_TOPIC] ${title}`);
    return false;
  }
  const server = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/$/, '');
  const body = { topic, title, message, priority, tags };
  if (click) body.click = click;
  if (actions.length) body.actions = actions.map((a) => ({ action: 'view', clear: true, ...a }));
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.NTFY_TOKEN) headers.Authorization = `Bearer ${process.env.NTFY_TOKEN}`;
    const r = await fetch(server, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    if (!r.ok) console.log(`[notify failed: HTTP ${r.status}] ${title}`);
    return r.ok;
  } catch (e) {
    console.log(`[notify failed: ${e.message}] ${title}`);
    return false;
  }
}

module.exports = { notify };
