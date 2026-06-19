#!/usr/bin/env node
'use strict';

/**
 * Server-side praamid booker (proof of concept).
 *
 * Books a ferry ticket purely over HTTP — no browser, no login. Discovered via
 * reverse-engineering the Angular app's network calls:
 *   - POST /online/bookings  (anonymous; body carries the chosen departure +
 *     customer email + vehicle) → 201, returns { response: <bookingUid> }
 *   - The booking is then retrievable/payable from ANY device via
 *     GET /online/bookings/<uid> with header  X-Customer-Contact: <email>
 *     (no cookies, no session). The email IS the access key.
 *
 * So: this script books, gets the uid, and the user's phone can open
 *   /portal/ticket/checkout  (with bookingUid + customerContact=email set)
 * and pay — the tab never had to stay open.
 *
 * Usage:
 *   node book.js --date 2026-07-05 --email you@example.com \
 *                [--direction KV] [--time 07:20] [--phone +372...] [--reg 123ABC]
 *
 * If --time is omitted, books the first departure of the day with a car spot.
 */

const fs = require('fs');
const path = require('path');

const TARGET = 'https://www.praamid.ee';
const TEMPLATE = JSON.parse(fs.readFileSync(path.join(__dirname, 'booking-template.json'), 'utf8'));

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : def;
}

// The booking `event` is the /online/events item with datetimes normalised to
// UTC "Z" form and two extra flags the app adds.
function toBookingEvent(item) {
  return {
    dtstart: new Date(item.dtstart).toISOString(),
    dtend: new Date(item.dtend).toISOString(),
    uid: item.uid,
    pricelist: item.pricelist,
    transportationType: item.transportationType,
    ship: item.ship,
    isNextDay: false,
    capacities: item.capacities,
    status: item.status,
    highPrice: item.highPrice || false,
  };
}

async function main() {
  const direction = arg('direction', 'KV');
  const date = arg('date');
  const time = arg('time');              // optional HH:MM (local Estonian time)
  const email = arg('email');
  const phone = arg('phone', '+37200000000');
  const reg = arg('reg', '000XXX');

  if (!date || !email) {
    console.error('Usage: node book.js --date YYYY-MM-DD --email you@x.com [--direction KV] [--time HH:MM] [--phone +372..] [--reg 123ABC]');
    process.exit(1);
  }

  // 1. Find the target departure in the public events feed.
  const evUrl = `${TARGET}/online/events?direction=${direction}&departure-date=${date}&time-shift=0`;
  console.log(`→ events: ${evUrl}`);
  const evRes = await fetch(evUrl);
  if (!evRes.ok) { console.error(`events fetch failed: HTTP ${evRes.status}`); process.exit(1); }
  const items = (await evRes.json()).items || [];

  const hhmm = (it) => String(it.dtstart).slice(11, 16);   // local time-of-day
  let item;
  if (time) {
    item = items.find((it) => hhmm(it) === time);
    if (!item) { console.error(`no departure at ${time}. Available: ${items.map(hhmm).join(', ')}`); process.exit(1); }
  } else {
    item = items.find((it) => (it.capacities && it.capacities.sv > 0));
    if (!item) { console.error('no departure with a car spot today'); process.exit(1); }
  }
  const carFree = item.capacities && item.capacities.sv;
  console.log(`→ chosen departure ${hhmm(item)} (uid ${item.uid}) — car spots: ${carFree}`);
  if (!carFree || carFree <= 0) { console.error('chosen departure has no car capacity'); process.exit(1); }

  // 2. Build the booking body from the template.
  const body = JSON.parse(JSON.stringify(TEMPLATE));
  body.customer.email = email;
  const tk = body.tickets[0];
  tk.event = toBookingEvent(item);
  tk.customer.email = email;
  tk.phoneNumber = phone;
  tk.directionCode = direction;
  tk.boardingPasses[1].vehicleRegNr = reg;

  // 3. POST the booking (anonymous).
  console.log('→ POST /online/bookings ...');
  const res = await fetch(`${TARGET}/online/bookings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'et',
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status !== 201) {
    console.error(`✗ booking failed: HTTP ${res.status}\n${text.slice(0, 500)}`);
    process.exit(1);
  }
  let uid;
  try { uid = JSON.parse(text).response; } catch (_) {}
  uid = uid || (res.headers.get('location') || '').split('/').pop();
  console.log(`✓ booked! bookingUid = ${uid}`);

  // 4. Verify it's retrievable with just the email as X-Customer-Contact.
  const check = await fetch(`${TARGET}/online/bookings/${uid}`, {
    headers: { 'X-Customer-Contact': email, 'Accept': 'application/json' },
  });
  console.log(`→ verify GET /online/bookings/${uid} (X-Customer-Contact: email) → HTTP ${check.status}`);
  if (!check.ok) {
    console.error('✗ booking created but not retrievable with email — handoff key differs.');
    process.exit(1);
  }
  console.log('✓ booking is retrievable with the email as the access key.');

  // Apple Pay / Google Pay path: pay on the REAL praamid.ee domain (the only
  // domain where Apple Pay's merchant validation passes). The booking rides in
  // the URL hash; the one-time bookmarklet (see server-booker/APPLE-PAY.md)
  // reads it, writes praamid.ee's localStorage, and opens checkout.
  const applePayLink = `https://www.praamid.ee/portal/ticket/departure#${uid}|${email}`;

  // 5. Register the pay handoff with the proxy so it can be paid on a phone.
  const proxyBase = arg('proxy', 'http://localhost:3000').replace(/\/$/, '');
  try {
    const reg = await fetch(`${proxyBase}/__register-pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid, email }),
    });
    if (reg.ok) {
      const { payUrl, applePayUrl } = await reg.json();
      console.log('\n  PAY (within ~14 min):');
      console.log(`   • Apple Pay / Google Pay — open on phone, then tap "Pay praamid" bookmarklet:`);
      console.log(`       ${applePayUrl || applePayLink}`);
      console.log(`   • Bank link / card (one tap, no setup):`);
      console.log(`       ${payUrl}`);
    } else {
      console.log(`\n(proxy at ${proxyBase} rejected the handoff: HTTP ${reg.status})`);
      console.log(`Apple Pay link (open on phone, tap bookmarklet): ${applePayLink}`);
    }
  } catch (_) {
    console.log(`\n✓ booked. Proxy not reachable at ${proxyBase} for the short pay links.`);
    console.log(`  Apple Pay: open this on your phone, then tap the "Pay praamid" bookmarklet:`);
    console.log(`     ${applePayLink}`);
  }
}

main().catch((e) => { console.error('error:', e); process.exit(1); });
