'use strict';

/**
 * praamid.ee API client: plain HTTP, no browser.
 *
 *   events     GET  /online/events?direction=KV&departure-date=YYYY-MM-DD   (public)
 *   book       POST /online/bookings                     → bookingUid
 *   payment    POST /online/bookings/<uid>/payments  {type:{code:"IB"}}   → paymentId (Location)
 *              GET  /online/bookings/<uid>/payments/<paymentId>           → paymentNr
 *   bank link  POST /online/payment-gateway/transactions {paymentNr,bankName,...} → bank URL (Location)
 *
 * These are the same calls praamid's own Angular checkout makes (see the
 * "app-bank-payment" component in its bundle). The booking is held unpaid for
 * ~14 minutes; the bank URL lets you pay it from any phone without ever opening
 * praamid.ee.
 */

const fs = require('fs');
const path = require('path');

const BASE = 'https://www.praamid.ee';
const TEMPLATE = JSON.parse(fs.readFileSync(path.join(__dirname, 'booking-template.json'), 'utf8'));

const DIRECTIONS = {
  KV: 'Kuivastu → Virtsu',
  VK: 'Virtsu → Kuivastu',
  RH: 'Rohuküla → Heltermaa',
  HR: 'Heltermaa → Rohuküla',
};

// Driver ticket types. praamid lists the plain R02/R04 codes as DEPRECATED_ITEM_CODES: a discount or
// free ticket must name its reason (R02-n / R04-n, from GET /online/prices). Names and prices here are
// only a fallback: book() takes them from the live price list of the departure (SL Saaremaa, HL Hiiumaa).
// R03 (resident) needs a registered isikukood in `personCodes`; the other reasons are checked at boarding.
const PAX = {
  taispilet:      { code: 'R01',   et: 'Reisija täispilet',              en: 'Full-fare ticket for passenger',                   price: 4.3, priceCategory: 'REGULAR' },
  pusielanik:     { code: 'R03',   et: 'Püsielaniku sooduspilet',        en: 'Discount ticket for permanent resident',           price: 1.5, priceCategory: 'RESIDENT', needsPersonCode: true },
  opilane:        { code: 'R02-1', et: 'Õpilane',                        en: 'Pupil',                                            price: 1.5, priceCategory: 'DISCOUNT' },
  uliopilane:     { code: 'R02-2', et: 'Üliõpilane vanuses kuni 26 aastat', en: 'Student up to and including 26 years of age',   price: 1.5, priceCategory: 'DISCOUNT' },
  eakas:          { code: 'R02-3', et: 'Üle 65-aastane isik',            en: 'Person over 65 years of age',                      price: 1.5, priceCategory: 'DISCOUNT' },
  saatja:         { code: 'R02-4', et: 'Sügava puudega isiku saatja',    en: 'Accompanying a person with severe disability',     price: 1.5, priceCategory: 'DISCOUNT' },
  ettevotte_juht: { code: 'R02-7', et: 'Saare ettevõtte sõiduki juht',   en: 'Local company driver',                             price: 1.5, priceCategory: 'DISCOUNT' },
  sugav_puue:     { code: 'R04-3', et: 'Sügava puudega isik',            en: 'Person with a profound disability',                price: 0.0, priceCategory: 'FREE' },
};

// Live prices per price list + date: Map item code → {amount, item}.
const priceCache = new Map();
async function getPrices(pricelist, date) {
  const key = pricelist + ' ' + date;
  if (!priceCache.has(key)) {
    const res = await http('GET', `/online/prices?pricelist=${encodeURIComponent(pricelist)}&date=${date}`);
    if (res.status !== 200 || !res.json || !Array.isArray(res.json.items)) throw fail('prices', res);
    priceCache.set(key, new Map(res.json.items.map((p) => [p.item.code, p])));
  }
  return priceCache.get(key);
}

const HEADERS = {
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'et',
  'User-Agent': 'Mozilla/5.0 (praamid-watcher; personal use)',
};

async function http(method, url, { body, headers } = {}) {
  const r = await fetch(BASE + url, {
    method,
    headers: { ...HEADERS, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) {}
  return { status: r.status, headers: r.headers, text, json };
}

function fail(what, res) {
  return new Error(`${what}: HTTP ${res.status} ${res.text.slice(0, 300)}`);
}

let directionsCache = null;
async function getDirection(code) {
  if (!directionsCache) {
    const res = await http('GET', '/online/directions');
    if (res.status !== 200) throw fail('directions', res);
    directionsCache = Array.isArray(res.json) ? res.json : (res.json.items || []);
  }
  const dir = directionsCache.find((d) => d.code === code);
  if (!dir) throw new Error(`unknown direction ${code}`);
  return dir;
}

async function fetchEvents(direction, date) {
  const res = await http('GET', `/online/events?direction=${direction}&departure-date=${date}&time-shift=0`);
  if (res.status !== 200) throw fail('events', res);
  return (res.json && res.json.items) || [];
}

// Local (Estonian) time of day of a departure: the API gives "...T07:20:00.000+0200".
const hhmm = (item) => String(item.dtstart).slice(11, 16);

function inWindow(item, from, to) {
  const t = hhmm(item);
  return (!from || t >= from) && (!to || t <= to);
}

// The booking's `event` is the events item with datetimes in UTC plus two flags the app adds.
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

/** Reserve car + one passenger on `item`. Returns the bookingUid. */
async function book({ item, direction, email, phone, reg, passenger, personCode }) {
  const body = JSON.parse(JSON.stringify(TEMPLATE));
  const tk = body.tickets[0];
  body.customer.email = email;
  tk.customer.email = email;
  tk.event = toBookingEvent(item);
  tk.phoneNumber = phone || '';
  tk.direction = await getDirection(direction);
  tk.directionCode = direction;
  tk.boardingPasses[1].vehicleRegNr = (reg || '').toUpperCase().replace(/\s+/g, '');

  const pricelist = (item.pricelist && item.pricelist.code) || 'SL';
  tk.pricelist = { code: pricelist };
  let prices = null;
  try { prices = await getPrices(pricelist, String(item.dtstart).slice(0, 10)); }
  catch (e) { console.log(`! live prices unavailable, using built-in ones: ${e.message.slice(0, 120)}`); }

  const pax = PAX[passenger];
  if (!pax) throw new Error(`unknown ticket type "${passenger}"`);
  const live = prices && prices.get(pax.code);
  if (prices && !live) throw new Error(`ticket type ${pax.code} is not sold on price list ${pricelist}`);
  const pp = tk.boardingPasses[0];
  pp.item = live ? live.item : { code: pax.code, name: pax.et, names: { en: pax.en, et: pax.et, default: pax.et } };
  pp.priceCategory = { code: pax.priceCategory };
  pp.itemPrice = live ? live.amount : pax.price;
  pp.amount = pp.itemPrice;

  const car = tk.boardingPasses[1];
  const carLive = prices && prices.get(car.item.code);
  if (carLive) { car.item = carLive.item; car.itemPrice = carLive.amount; }
  if (pax.needsPersonCode) pp.personCodes = String(personCode || '');
  else delete pp.personCodes;

  const res = await http('POST', '/online/bookings', { body });
  if (res.status !== 201) throw fail('booking', res);
  const uid = (res.json && res.json.response) || (res.headers.get('location') || '').split('/').pop();
  if (!uid) throw new Error('booking: no bookingUid in response');
  return uid;
}

async function getBooking(uid, email) {
  const res = await http('GET', `/online/bookings/${uid}`, { headers: { 'X-Customer-Contact': email } });
  if (res.status !== 200) throw fail('get booking', res);
  return res.json;
}

/**
 * 'paid' | 'unpaid' | 'gone'. praamid's own success page counts a booking as paid once a
 * ticket is ACTIVE; until then it is DRAFT. Errors name only the HTTP status: they get logged.
 */
const PAID = ['ACTIVE', 'CHECKED_IN', 'USED', 'BEING_EDITED', 'RETURNED', 'SENT_FOR_REFUND'];
const DEAD = ['EXPIRED', 'CANCELLED', 'INTERRUPTED'];
async function getBookingState(uid, email) {
  const res = await http('GET', `/online/bookings/${uid}`, { headers: { 'X-Customer-Contact': email } });
  if (res.status === 404 || res.status === 410) return 'gone';
  if (res.status !== 200 || !res.json) throw new Error(`booking status: HTTP ${res.status}`);
  const codes = (res.json.tickets || []).map((x) => (x.status && x.status.code) || x.status);
  if (codes.some((c) => PAID.includes(c))) return 'paid';
  return codes.every((c) => DEAD.includes(c)) ? 'gone' : 'unpaid';
}

/** When the unpaid hold runs out (Date), or null if unknown. */
async function getExpiry(uid, email) {
  const res = await http('GET', `/online/bookings/${uid}/expiration`, { headers: { 'X-Customer-Contact': email } });
  if (res.status !== 200 || !res.json || typeof res.json.expiresIn !== 'number') return null;
  return new Date(Date.now() + res.json.expiresIn);
}

/** Banks praamid offers: [{ name: "luminor", display_name: "Luminor", url: "…?method=EE_LUMINOR_PIS&trx=" }]. */
async function getBanks(country = 'ee') {
  const res = await http('GET', `/online/payment-gateway/methods?country=${country}`);
  if (res.status !== 200 || !res.json) throw fail('payment methods', res);
  return res.json.banklinks || [];
}

/**
 * Pay links for the booking, one per bank in `banks` (e.g. ["luminor", "swedbank"]).
 * One payment transaction is created; each bank's link opens that same
 * transaction in a different bank, so any of them settles the booking.
 */
async function createBankLinks({ uid, email, banks = ['swedbank'], country = 'ee', returnUrl }) {
  const first = await createBankLink({ uid, email, bank: banks[0], country, returnUrl });
  const all = await getBanks(country).catch(() => []);
  const label = (name) => (all.find((b) => b.name === name) || {}).display_name || name;
  const links = [{ bank: banks[0], label: label(banks[0]), url: first.url }];
  const trx = new URL(first.url).searchParams.get('trx');
  for (const name of trx ? banks.slice(1) : []) {
    const m = all.find((b) => b.name === name);
    if (m && m.url) links.push({ bank: name, label: m.display_name || name, url: m.url + encodeURIComponent(trx) });
  }
  return { amount: first.amount, links };
}

/** Bank-link payment URL for the booking (e.g. bank = "swedbank", "seb", "lhv", "luminor"). */
async function createBankLink({ uid, email, bank = 'swedbank', country = 'ee', returnUrl }) {
  const hdr = { 'X-Customer-Contact': email };
  const p = await http('POST', `/online/bookings/${uid}/payments`, { body: { type: { code: 'IB' } }, headers: hdr });
  if (p.status !== 201 && p.status !== 200) throw fail('create payment', p);
  const paymentId = (p.headers.get('location') || '').split('/').filter(Boolean).pop();
  if (!paymentId) throw new Error('create payment: no Location header');

  const g = await http('GET', `/online/bookings/${uid}/payments/${paymentId}`, { headers: hdr });
  if (g.status !== 200 || !g.json || !g.json.paymentNr) throw fail('get payment', g);

  const t = await http('POST', '/online/payment-gateway/transactions', {
    body: { paymentNr: g.json.paymentNr, bankName: bank, countryCode: country, appLink: false, returnUrl: returnUrl || BASE },
    headers: hdr,
  });
  const url = t.headers.get('location');
  if (!url) throw fail('bank transaction', t);
  return { url, amount: g.json.currencySum ?? g.json.sum ?? null, paymentNr: g.json.paymentNr };
}

module.exports = { BASE, DIRECTIONS, PAX, getPrices, fetchEvents, hhmm, inWindow, book, getBooking, getBookingState, getExpiry, getBanks, createBankLink, createBankLinks };
