'use strict';

/**
 * Reusable praamid booking core (no browser). Used by the CLI (book.js) and the
 * proxy's server-side poller.
 *
 * Flow: GET /online/events → pick a departure with a car spot → POST
 * /online/bookings (body built from booking-template.json + the live event +
 * the direction object from /online/directions) → returns the bookingUid.
 * The booking is then payable from any device via X-Customer-Contact: <email>.
 *
 * Scope: car + one full-price passenger (the template). Prices are templated and
 * verified for KV; other routes/seasons may differ and would surface as a 400.
 */

const fs = require('fs');
const path = require('path');

const TARGET = 'https://www.praamid.ee';
const TEMPLATE = JSON.parse(fs.readFileSync(path.join(__dirname, 'booking-template.json'), 'utf8'));

let _directions = null;
async function getDirection(code) {
  if (!_directions) {
    const r = await fetch(`${TARGET}/online/directions`);
    if (!r.ok) throw new Error(`directions HTTP ${r.status}`);
    const d = await r.json();
    _directions = Array.isArray(d) ? d : (d.items || []);
  }
  const dir = _directions.find((x) => x.code === code);
  if (!dir) throw new Error(`unknown direction ${code}`);
  return dir;
}

async function fetchEvents(direction, date) {
  const url = `${TARGET}/online/events?direction=${direction}&departure-date=${date}&time-shift=0`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`events HTTP ${r.status}`);
  return (await r.json()).items || [];
}

// Local time-of-day of a departure (the API gives e.g. ...T07:20:00.000+0300).
const hhmm = (it) => String(it.dtstart).slice(11, 16);

// First departure within [timeFrom, timeTo] (inclusive, either may be empty)
// that has a free car spot. Returns { item, time } or null.
function findAvailable(items, timeFrom, timeTo) {
  for (const it of items) {
    const t = hhmm(it);
    if ((!timeFrom || t >= timeFrom) && (!timeTo || t <= timeTo)) {
      if (it.capacities && it.capacities.sv > 0) return { item: it, time: t };
    }
  }
  return null;
}

// The booking `event` is the events item with datetimes normalised to UTC "Z"
// and two flags the app adds.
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

async function bookItem({ item, direction, email, phone, reg }) {
  const dirObj = await getDirection(direction);
  const body = JSON.parse(JSON.stringify(TEMPLATE));
  body.customer.email = email;
  const tk = body.tickets[0];
  tk.event = toBookingEvent(item);
  tk.customer.email = email;
  tk.phoneNumber = phone || '';
  tk.direction = dirObj;
  tk.directionCode = direction;
  tk.boardingPasses[1].vehicleRegNr = reg || '';

  const r = await fetch(`${TARGET}/online/bookings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'et',
    },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  if (r.status !== 201) throw new Error(`booking HTTP ${r.status}: ${text.slice(0, 200)}`);
  let uid;
  try { uid = JSON.parse(text).response; } catch (_) {}
  uid = uid || (r.headers.get('location') || '').split('/').pop();
  if (!uid) throw new Error('no bookingUid in response');
  return { uid };
}

// Verify a booking is retrievable with the email as the access key.
async function verify(uid, email) {
  const r = await fetch(`${TARGET}/online/bookings/${uid}`, {
    headers: { 'X-Customer-Contact': email, 'Accept': 'application/json' },
  });
  return r.ok;
}

module.exports = { TARGET, getDirection, fetchEvents, findAvailable, bookItem, verify, hhmm };
