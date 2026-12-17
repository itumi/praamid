#!/usr/bin/env node
'use strict';

/**
 * CLI praamid booker (proof of concept) — thin wrapper over booker.js.
 *
 * Books a car + full-price ticket over HTTP (no browser). The booking is payable
 * from any device via GET /online/bookings/<uid> with X-Customer-Contact:<email>.
 *
 * Usage:
 *   node book.js --date 2026-07-05 --email you@example.com \
 *                [--direction KV] [--time 07:20] [--phone +372...] [--reg 123ABC]
 *   If --time is omitted, books the first departure of the day with a car spot.
 */

const { fetchEvents, findAvailable, bookItem, verify, hhmm } = require('./booker');

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : def;
}

async function main() {
  const direction = arg('direction', 'KV');
  const date = arg('date');
  const time = arg('time');
  const email = arg('email');
  const phone = arg('phone', '+37200000000');
  const reg = arg('reg', '000XXX');

  if (!date || !email) {
    console.error('Usage: node book.js --date YYYY-MM-DD --email you@x.com [--direction KV] [--time HH:MM] [--phone +372..] [--reg 123ABC]');
    process.exit(1);
  }

  console.log(`→ events: ${direction} ${date}`);
  const items = await fetchEvents(direction, date);

  let item;
  if (time) {
    item = items.find((it) => hhmm(it) === time);
    if (!item) { console.error(`no departure at ${time}. Available: ${items.map(hhmm).join(', ')}`); process.exit(1); }
    if (!(item.capacities && item.capacities.sv > 0)) { console.error(`departure ${time} has no car spot`); process.exit(1); }
  } else {
    const found = findAvailable(items, '', '');
    if (!found) { console.error('no departure with a car spot today'); process.exit(1); }
    item = found.item;
  }
  console.log(`→ chosen departure ${hhmm(item)} (uid ${item.uid}) — car spots: ${item.capacities.sv}`);

  console.log('→ POST /online/bookings ...');
  const { uid } = await bookItem({ item, direction, email, phone, reg });
  console.log(`✓ booked! bookingUid = ${uid}`);

  const ok = await verify(uid, email);
  console.log(`→ verify GET /online/bookings/${uid} (X-Customer-Contact: email) → ${ok ? 'OK' : 'FAILED'}`);
  if (!ok) { console.error('✗ booking created but not retrievable with email.'); process.exit(1); }
  console.log('✓ booking is retrievable with the email as the access key.');

  // Register the pay handoff with the proxy so it can be paid on a phone.
  const proxyBase = arg('proxy', 'http://localhost:3000').replace(/\/$/, '');
  try {
    const reg2 = await fetch(`${proxyBase}/__register-pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid, email }),
    });
    if (reg2.ok) {
      const { payUrl } = await reg2.json();
      console.log('\n✓✓ DONE — open this on your phone to pay (within ~14 min):');
      console.log(`     ${payUrl}`);
    } else {
      console.log(`\n(proxy at ${proxyBase} rejected the handoff: HTTP ${reg2.status})`);
    }
  } catch (_) {
    console.log(`\n✓ booked. Proxy not reachable at ${proxyBase} to set up the pay link.`);
  }
}

main().catch((e) => { console.error('error:', e); process.exit(1); });
