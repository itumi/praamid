#!/usr/bin/env node
'use strict';

/**
 * Watch one direction/date/time window and book the first car spot that opens,
 * then push a bank-payment link to your phone via ntfy.
 *
 * Runs in GitHub Actions (see .github/workflows/watch.yml) or locally:
 *
 *   node watcher/watch.js --direction KV --date 2026-12-20 --from 16:00 --to 18:00 --dry-run
 *
 * Settings come from CLI flags or environment variables (flags win):
 *   --direction  DIRECTION   KV | VK | RH | HR
 *   --date       DATE        YYYY-MM-DD
 *   --from       TIME_FROM   HH:MM (optional, inclusive)
 *   --to         TIME_TO     HH:MM (optional, inclusive)
 *   --times      TIMES       exact departures, e.g. 07:20,09:40 (instead of --from/--to)
 *   --passenger  PASSENGER   taispilet | pusielanik | opilane | uliopilane | eakas | saatja | ettevotte_juht | sugav_puue
 *   --mode       MODE        watch (default) | dry-run (find, don't book) | test-notify
 *   --round      ROUND       0 for a fresh watch; >0 when Actions restarted it
 *   --holds      HOLDS       bookings already made and not paid by this watch (kept across restarts)
 *   --profile    PROFILE     encrypted per-person details from the page (needs PROFILE_PRIVATE_KEY)
 *   PRAAMID_EMAIL, PRAAMID_PHONE, PRAAMID_REG, PRAAMID_ISIKUKOOD   (owner details when no profile)
 *   VAPID_PRIVATE_KEY                                              (to send Safari/Android push)
 *   NTFY_TOPIC, NTFY_SERVER, NTFY_TOKEN                            (notifications)
 *   PAY_BANKS  up to 3 of swedbank, seb, lhv, luminor, krediidipank (Coop), citadele, comma-separated;
 *              the first opens when you tap the alert, each gets a button (old PAY_BANK still works)
 *   RETURN_URL
 *   POLL_SECONDS (default 20), MAX_MINUTES (default 325: a booking in the last minute still has
 *              ~20 min to be paid before the 6 h Actions limit)
 *
 * Outcome is written to $GITHUB_OUTPUT as result=paid|missed|unknown|timeout|expired|found|notified.
 * "timeout" means the time budget ran out and the workflow should restart the watch.
 */

const fs = require('fs');
const praamid = require('./praamid');
const { notify, setTargets, hasChannel } = require('./notify');
const { decryptProfile } = require('./profile');

// ── config ───────────────────────────────────────────────────────────────────
function flag(name) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? 'true' : v;
}
const pick = (f, env, def = '') => (flag(f) ?? process.env[env] ?? def).toString().trim();

const cfg = {
  direction: pick('direction', 'DIRECTION', 'KV').toUpperCase(),
  date: pick('date', 'DATE'),
  from: pick('from', 'TIME_FROM'),
  to: pick('to', 'TIME_TO'),
  times: pick('times', 'TIMES').split(',').map((x) => x.trim()).filter(Boolean),
  passenger: pick('passenger', 'PASSENGER', 'taispilet'),
  mode: flag('dry-run') ? 'dry-run' : pick('mode', 'MODE', 'watch'),
  round: Number(pick('round', 'ROUND', '0')) || 0,
  holds: Number(pick('holds', 'HOLDS', '0')) || 0,
  email: pick('email', 'PRAAMID_EMAIL'),
  phone: pick('phone', 'PRAAMID_PHONE'),
  reg: pick('reg', 'PRAAMID_REG'),
  personCode: pick('isikukood', 'PRAAMID_ISIKUKOOD'),
  banks: (flag('banks') ?? process.env.PAY_BANKS ?? process.env.PAY_BANK ?? 'swedbank')
    .split(',').map((b) => b.trim().toLowerCase()).filter(Boolean).slice(0, 3),
  returnUrl: pick('return-url', 'RETURN_URL', praamid.BASE),
  pollMs: Math.max(10, Number(pick('poll', 'POLL_SECONDS', '20')) || 20) * 1000,
  budgetMs: (Number(pick('max-minutes', 'MAX_MINUTES', '325')) || 325) * 60 * 1000,
  who: '',
};

// ── per-person profile ───────────────────────────────────────────────────────
// Watches started from the page carry the person's details encrypted (see
// profile.js). Without one, the repo secrets above are used (owner setup).
function eventInputs() {
  try { return process.env.GITHUB_EVENT_PATH ? JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).inputs || {} : {}; }
  catch (_) { return {}; }
}
let profileError = null;
const profileBlob = flag('profile') ?? eventInputs().profile ?? process.env.PROFILE ?? '';
if (profileBlob) {
  try {
    const p = decryptProfile(profileBlob, process.env.PROFILE_PRIVATE_KEY);
    Object.assign(cfg, { who: p.name || '', email: p.email || '', phone: p.phone || '', reg: p.reg || '', personCode: p.isikukood || '' });
    if (Array.isArray(p.banks) && p.banks.length) cfg.banks = p.banks.slice(0, 3);
    setTargets({ push: p.push || null, ntfyTopic: p.ntfy || '' });
    if (process.env.GITHUB_ACTIONS) {
      for (const v of [p.email, p.phone, p.reg, p.isikukood, p.push && p.push.endpoint]) if (v) console.log(`::add-mask::${v}`);
    }
  } catch (e) {
    profileError = `could not read your details (${e.message}); save them again on the page`;
    setTargets({ ntfyTopic: '' });
  }
}

function validate() {
  const errs = profileError ? [profileError] : [];
  if (!praamid.DIRECTIONS[cfg.direction]) errs.push(`direction must be one of ${Object.keys(praamid.DIRECTIONS).join(', ')}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cfg.date)) errs.push('date must be YYYY-MM-DD');
  for (const k of ['from', 'to']) if (cfg[k] && !/^\d{2}:\d{2}$/.test(cfg[k])) errs.push(`${k} must be HH:MM`);
  if (cfg.times.some((x) => !/^\d{2}:\d{2}$/.test(x))) errs.push('times must be HH:MM separated by commas');
  if (!praamid.PAX[cfg.passenger]) errs.push(`passenger must be one of ${Object.keys(praamid.PAX).join(', ')}`);
  if (cfg.mode === 'watch') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cfg.email)) errs.push('email is missing or invalid');
    if (!cfg.reg) errs.push('car plate is missing');
    if (cfg.passenger === 'pusielanik' && !/^\d{11}$/.test(cfg.personCode)) errs.push('resident ticket needs an isikukood (11 digits)');
    if (!hasChannel()) errs.push('alerts are not turned on, so you would never hear about a booking');
  }
  return errs;
}

// ── helpers ──────────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tallinnDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Tallinn' }).format(d);
const tallinnTime = (d = new Date()) => new Intl.DateTimeFormat('et-EE', { timeZone: 'Europe/Tallinn', hour: '2-digit', minute: '2-digit' }).format(d);
const niceDate = (iso) => { const [y, m, d] = iso.split('-'); return `${d}.${m}.${y}`; };
const windowText = () => cfg.times.length ? cfg.times.join(', ') : (cfg.from || cfg.to) ? `${cfg.from || 'first'}–${cfg.to || 'last'}` : 'any time';
const wanted = (it) => cfg.times.length ? cfg.times.includes(praamid.hhmm(it)) : praamid.inWindow(it, cfg.from, cfg.to);
const label = () => `${cfg.direction} ${niceDate(cfg.date)} ${windowText()}`;

function output(result) {
  console.log(`result=${result}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `result=${result}\nholds=${cfg.holds}\n`);
}
function summary(md) {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
}

// ── booking ──────────────────────────────────────────────────────────────────
const MIN = 60 * 1000;
const MAX_HOLDS = 3; // unpaid bookings per watch, so nobody's spot is blocked over and over

/** Books the departure, alerts the person and waits for the payment: 'paid' | 'missed' | 'unknown'. */
async function bookAndWait(item) {
  const time = praamid.hhmm(item);
  const uid = await praamid.book({
    item, direction: cfg.direction, email: cfg.email, phone: cfg.phone,
    reg: cfg.reg, passenger: cfg.passenger, personCode: cfg.personCode,
  });
  cfg.holds++;
  // Never print the uid or pay link: run logs of a public repo are public.
  console.log(`✓ booked ${cfg.direction} ${cfg.date} ${time} (${cfg.holds}/${MAX_HOLDS})`);

  const bookedAt = Date.now();
  const expiry = await praamid.getExpiry(uid, cfg.email).catch(() => null);
  const deadline = expiry ? expiry.getTime() : bookedAt + 14 * MIN;
  const route = praamid.DIRECTIONS[cfg.direction];
  const by = tallinnTime(new Date(deadline));

  let pay = null;
  const alertPay = async (title, lead) => {
    let problem = '';
    if (!pay) {
      try { pay = await praamid.createBankLinks({ uid, email: cfg.email, banks: cfg.banks, returnUrl: cfg.returnUrl }); }
      catch (e) { problem = e.message.replaceAll(uid, '…').slice(0, 120); console.log(`! could not create the bank link: ${problem}`); }
    }
    const amount = pay && pay.amount != null ? ` (${Number(pay.amount).toFixed(2)} €)` : '';
    await notify({
      title, priority: 5, tag: 'booked',
      links: pay ? pay.links.map((l) => ({ label: `Pay in ${l.label}`, url: l.url })) : undefined,
      message: `${niceDate(cfg.date)} at ${time}: ${lead}${amount}. Pay by ${by} or it is released. ` +
        (pay ? `Tap to pay in ${pay.links.map((l) => l.label).join(' / ')}.` : `The payment link failed (${problem}). Booking id: ${uid}`),
    });
  };
  await alertPay(`🎫 Booked ${route} ${time}`, 'car spot reserved');
  summary(`### 🎫 Booked ${cfg.direction} ${cfg.date} ${time}\nPayment link sent by notification.`);

  const outcome = await waitForPayment(uid, deadline, () => alertPay(`⏰ Not paid yet: ${route} ${time}`, 'your car spot is still waiting'));
  console.log(`payment: ${outcome}`);
  if (outcome === 'paid') {
    await notify({ title: `✅ Paid: ${route} ${time}`, message: `${niceDate(cfg.date)} at ${time}. praamid sends the ticket to your email.`, priority: 3, tag: 'booked' });
  } else if (outcome === 'unknown') {
    await notify({ title: `❓ Check your booking: ${route} ${time}`, message: `${niceDate(cfg.date)} at ${time}: praamid.ee did not say whether the payment went through. If no ticket came by email, start a new watch.`, priority: 5, tag: 'booked' });
  }
  return outcome;
}

async function waitForPayment(uid, deadline, remind) {
  const remindAt = deadline - 5 * MIN;
  let reminded = Date.now() > remindAt - MIN; // a hold this short needs no second alert
  let gone = 0;
  while (true) {
    await sleep(Math.min(cfg.pollMs, 20000));
    let state = null;
    try { state = await praamid.getBookingState(uid, cfg.email); }
    catch (e) { console.log(`! ${e.message.slice(0, 80)}`); }
    const now = Date.now();
    if (state === 'paid') return 'paid';
    gone = state === 'gone' ? gone + 1 : 0;
    if (gone >= 2) return 'missed';
    // A bank payment finished at the last second takes a moment to show up.
    if (state && now > deadline + 1.5 * MIN) return 'missed';
    if (now > deadline + 5 * MIN) return 'unknown';
    if (!reminded && state !== 'gone' && now >= remindAt) { reminded = true; await remind(); }
  }
}

// ── main loop ────────────────────────────────────────────────────────────────
async function main() {
  const errs = validate();
  if (errs.length) {
    errs.forEach((e) => console.error('✗ ' + e));
    await notify({ title: '⚠️ praamid watch not started', message: `${label()}\n${errs.join('\n')}`, priority: 4 });
    process.exit(2);
  }

  if (cfg.mode === 'test-notify') {
    const ok = await notify({
      title: `🔔 praamid bot test${cfg.who ? ' for ' + cfg.who : ''}`, priority: 4,
      message: `Notifications work. Booking details set: email ${cfg.email ? '✓' : '✗'}, plate ${cfg.reg ? '✓' : '✗'}, phone ${cfg.phone ? '✓' : '✗'}, isikukood ${cfg.personCode ? '✓' : '–'}. Banks: ${cfg.banks.join(', ')}.`,
    });
    output('notified');
    if (!ok) process.exit(1);
    return;
  }

  console.log(`Watching ${label()} · ${cfg.passenger} · every ${cfg.pollMs / 1000}s · mode ${cfg.mode} · round ${cfg.round}`);
  if (cfg.mode === 'watch' && cfg.round === 0) {
    await notify({ title: `👀 Watching ${praamid.DIRECTIONS[cfg.direction]}`, message: `${niceDate(cfg.date)}, ${windowText()}. You'll get a loud alert with a pay link when a car spot is booked.`, priority: 2 });
  }

  const started = Date.now();
  const failures = new Map(); // event uid → { n: failed attempts, until: skip it before this time }
  let checks = 0;
  let errorStreak = 0;

  while (true) {
    if (cfg.date < tallinnDate()) return finish('expired', 'the date has passed');

    let items;
    try {
      items = await praamid.fetchEvents(cfg.direction, cfg.date);
      errorStreak = 0;
    } catch (e) {
      errorStreak++;
      console.log(`${tallinnTime()} ! ${e.message}`);
      if (errorStreak === 15) await notify({ title: '⚠️ praamid.ee not answering', message: `${label()}: ${e.message.slice(0, 200)}. Still retrying.`, priority: 3 });
      await sleep(cfg.pollMs * 2);
      continue;
    }
    checks++;

    const now = Date.now();
    const upcoming = items.filter((it) => wanted(it) && new Date(it.dtstart).getTime() > now + 5 * 60 * 1000);
    if (items.length && !upcoming.length) return finish('expired', 'no more departures in the time window');

    const seats = upcoming.map((it) => `${praamid.hhmm(it)}:${it.capacities?.sv ?? '?'}`).join(' ');
    console.log(`${tallinnTime()} #${checks} car spots ${seats || '(no departures listed yet)'}`);

    // Before booking: a hold started now must still fit in the job's time.
    if (Date.now() - started > cfg.budgetMs) return output('timeout');

    const candidate = upcoming.find((it) => it.capacities && it.capacities.sv > 0 && now >= (failures.get(it.uid)?.until || 0));
    if (candidate) {
      if (cfg.mode === 'dry-run') {
        console.log(`dry-run: would book ${praamid.hhmm(candidate)} (${candidate.capacities.sv} car spots)`);
        return output('found');
      }
      try {
        const outcome = await bookAndWait(candidate);
        if (outcome !== 'missed') return output(outcome);
        const last = cfg.holds >= MAX_HOLDS;
        await notify({
          title: `⌛ Not paid in time: ${praamid.DIRECTIONS[cfg.direction]} ${praamid.hhmm(candidate)}`, priority: 4, tag: 'booked',
          message: `${niceDate(cfg.date)}: the spot was released. ` + (last
            ? `That was ${MAX_HOLDS} unpaid bookings, so this watch has stopped. Start a new one if you still need the spot.`
            : 'Still watching: you get a new alert when a spot is booked again. Cancel the watch if you no longer need it.'),
        });
        if (last) return output('missed');
        continue;
      } catch (e) {
        // Three quick tries, then pauses of 5, 10, 20 and at most 30 minutes; other departures go on meanwhile.
        const n = (failures.get(candidate.uid)?.n || 0) + 1;
        const pause = n < 3 ? 0 : Math.min(30, 5 * 2 ** (n - 3));
        failures.set(candidate.uid, { n, until: Date.now() + pause * MIN });
        console.log(`! booking ${praamid.hhmm(candidate)} failed (try ${n}${pause ? `, next in ${pause} min` : ''}): ${e.message}`);
        if (n === 3) await notify({ title: '⚠️ Booking keeps failing', message: `${cfg.direction} ${niceDate(cfg.date)} ${praamid.hhmm(candidate)}: ${e.message.slice(0, 200)}. Trying again every 5–30 minutes.`, priority: 4 });
        await sleep(3000);
        continue;
      }
    }

    await sleep(cfg.pollMs + Math.floor(Math.random() * 4000));
  }
}

async function finish(result, why) {
  console.log(`Stopping: ${why}.`);
  if (cfg.mode === 'watch') await notify({ title: `⌛ Stopped watching ${cfg.direction}`, message: `${label()}: ${why}, no car spot was found.`, priority: 3 });
  summary(`### ⌛ ${label()}\nStopped: ${why}.`);
  output(result);
}

main().catch(async (e) => {
  console.error(e);
  await notify({ title: '⚠️ praamid watcher crashed', message: `${label()}: ${String(e.message || e).slice(0, 200)}`, priority: 4 });
  process.exit(1);
});
