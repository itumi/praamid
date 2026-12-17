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
 *   --passenger  PASSENGER   taispilet | sooduspilet | tasuta | pusielanik
 *   --mode       MODE        watch (default) | dry-run (find, don't book) | test-notify
 *   --round      ROUND       0 for a fresh watch; >0 when Actions restarted it
 *   PRAAMID_EMAIL, PRAAMID_PHONE, PRAAMID_REG, PRAAMID_ISIKUKOOD   (booking details)
 *   NTFY_TOPIC, NTFY_SERVER, NTFY_TOKEN                            (notifications)
 *   PAY_BANKS  up to 3 of swedbank, seb, lhv, luminor, krediidipank (Coop), citadele, comma-separated;
 *              the first opens when you tap the alert, each gets a button (old PAY_BANK still works)
 *   RETURN_URL
 *   POLL_SECONDS (default 20), MAX_MINUTES (default 340: just under the 6 h Actions limit)
 *
 * Outcome is written to $GITHUB_OUTPUT as result=booked|timeout|expired|found|notified.
 * "timeout" means the time budget ran out and the workflow should restart the watch.
 */

const fs = require('fs');
const praamid = require('./praamid');
const { notify } = require('./notify');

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
  passenger: pick('passenger', 'PASSENGER', 'taispilet'),
  mode: flag('dry-run') ? 'dry-run' : pick('mode', 'MODE', 'watch'),
  round: Number(pick('round', 'ROUND', '0')) || 0,
  email: pick('email', 'PRAAMID_EMAIL'),
  phone: pick('phone', 'PRAAMID_PHONE'),
  reg: pick('reg', 'PRAAMID_REG'),
  personCode: pick('isikukood', 'PRAAMID_ISIKUKOOD'),
  banks: (flag('banks') ?? process.env.PAY_BANKS ?? process.env.PAY_BANK ?? 'swedbank')
    .split(',').map((b) => b.trim().toLowerCase()).filter(Boolean).slice(0, 3),
  returnUrl: pick('return-url', 'RETURN_URL', praamid.BASE),
  pollMs: Math.max(10, Number(pick('poll', 'POLL_SECONDS', '20')) || 20) * 1000,
  budgetMs: (Number(pick('max-minutes', 'MAX_MINUTES', '340')) || 340) * 60 * 1000,
};

function validate() {
  const errs = [];
  if (!praamid.DIRECTIONS[cfg.direction]) errs.push(`direction must be one of ${Object.keys(praamid.DIRECTIONS).join(', ')}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cfg.date)) errs.push('date must be YYYY-MM-DD');
  for (const k of ['from', 'to']) if (cfg[k] && !/^\d{2}:\d{2}$/.test(cfg[k])) errs.push(`${k} must be HH:MM`);
  if (!praamid.PAX[cfg.passenger]) errs.push(`passenger must be one of ${Object.keys(praamid.PAX).join(', ')}`);
  if (cfg.mode === 'watch') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cfg.email)) errs.push('PRAAMID_EMAIL secret is missing or invalid');
    if (!cfg.reg) errs.push('PRAAMID_REG secret (car plate) is missing');
    if (cfg.passenger === 'pusielanik' && !/^\d{11}$/.test(cfg.personCode)) errs.push('resident ticket needs PRAAMID_ISIKUKOOD (11 digits)');
  }
  return errs;
}

// ── helpers ──────────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tallinnDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Tallinn' }).format(d);
const tallinnTime = (d = new Date()) => new Intl.DateTimeFormat('et-EE', { timeZone: 'Europe/Tallinn', hour: '2-digit', minute: '2-digit' }).format(d);
const niceDate = (iso) => { const [y, m, d] = iso.split('-'); return `${d}.${m}.${y}`; };
const windowText = () => (cfg.from || cfg.to) ? `${cfg.from || 'first'}–${cfg.to || 'last'}` : 'any time';
const label = () => `${cfg.direction} ${niceDate(cfg.date)} ${windowText()}`;

function output(result) {
  console.log(`result=${result}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `result=${result}\n`);
}
function summary(md) {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
}

// ── booking ──────────────────────────────────────────────────────────────────
async function bookAndNotify(item) {
  const time = praamid.hhmm(item);
  const uid = await praamid.book({
    item, direction: cfg.direction, email: cfg.email, phone: cfg.phone,
    reg: cfg.reg, passenger: cfg.passenger, personCode: cfg.personCode,
  });
  // Never print the uid or pay link: run logs of a public repo are public.
  console.log(`✓ booked ${cfg.direction} ${cfg.date} ${time}`);

  const expiry = await praamid.getExpiry(uid, cfg.email).catch(() => null);
  const payBy = expiry ? ` Pay by ${tallinnTime(expiry)}` : ' Pay within ~14 min';
  const title = `🎫 Booked ${praamid.DIRECTIONS[cfg.direction]} ${time}`;

  try {
    const { links, amount: sum } = await praamid.createBankLinks({ uid, email: cfg.email, banks: cfg.banks, returnUrl: cfg.returnUrl });
    const amount = sum != null ? ` (${Number(sum).toFixed(2)} €)` : '';
    await notify({
      title, priority: 5, tags: ['ferry', 'white_check_mark'], click: links[0].url,
      message: `${niceDate(cfg.date)} at ${time}: car spot reserved${amount}.${payBy} or it is released. Tap to pay in ${links[0].label}.`,
      actions: links.map((l) => ({ label: `Pay in ${l.label}`, url: l.url })),
    });
  } catch (e) {
    console.log(`! could not create the bank link: ${e.message}`);
    await notify({
      title, priority: 5, tags: ['ferry', 'warning'],
      message: `${niceDate(cfg.date)} at ${time}: car spot reserved, but the payment link failed (${e.message.slice(0, 120)}).${payBy}. Booking id: ${uid}`,
    });
  }
  summary(`### ✅ Booked ${cfg.direction} ${cfg.date} ${time}\nPayment link sent by notification.`);
}

// ── main loop ────────────────────────────────────────────────────────────────
async function main() {
  const errs = validate();
  if (errs.length) {
    errs.forEach((e) => console.error('✗ ' + e));
    await notify({ title: '⚠️ praamid watch not started', message: `${label()}\n${errs.join('\n')}`, priority: 4, tags: ['warning'] });
    process.exit(2);
  }

  if (cfg.mode === 'test-notify') {
    const ok = await notify({
      title: '🔔 praamid bot test', priority: 4, tags: ['ferry'],
      message: `Notifications work. Booking details set: email ${cfg.email ? '✓' : '✗'}, plate ${cfg.reg ? '✓' : '✗'}, phone ${cfg.phone ? '✓' : '✗'}, isikukood ${cfg.personCode ? '✓' : '–'}. Banks: ${cfg.banks.join(', ')}.`,
    });
    output('notified');
    if (!ok) process.exit(1);
    return;
  }

  console.log(`Watching ${label()} · ${cfg.passenger} · every ${cfg.pollMs / 1000}s · mode ${cfg.mode} · round ${cfg.round}`);
  if (cfg.mode === 'watch' && cfg.round === 0) {
    await notify({ title: `👀 Watching ${praamid.DIRECTIONS[cfg.direction]}`, message: `${niceDate(cfg.date)}, ${windowText()}. You'll get a loud alert with a pay link when a car spot is booked.`, priority: 2, tags: ['ferry'] });
  }

  const started = Date.now();
  const failures = new Map(); // event uid → failed booking attempts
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
      if (errorStreak === 15) await notify({ title: '⚠️ praamid.ee not answering', message: `${label()}: ${e.message.slice(0, 200)}. Still retrying.`, priority: 3, tags: ['warning'] });
      await sleep(cfg.pollMs * 2);
      continue;
    }
    checks++;

    const now = Date.now();
    const upcoming = items.filter((it) => praamid.inWindow(it, cfg.from, cfg.to) && new Date(it.dtstart).getTime() > now + 5 * 60 * 1000);
    if (items.length && !upcoming.length) return finish('expired', 'no more departures in the time window');

    const seats = upcoming.map((it) => `${praamid.hhmm(it)}:${it.capacities?.sv ?? '?'}`).join(' ');
    console.log(`${tallinnTime()} #${checks} car spots ${seats || '(no departures listed yet)'}`);

    const candidate = upcoming.find((it) => it.capacities && it.capacities.sv > 0 && (failures.get(it.uid) || 0) < 3);
    if (candidate) {
      if (cfg.mode === 'dry-run') {
        console.log(`dry-run: would book ${praamid.hhmm(candidate)} (${candidate.capacities.sv} car spots)`);
        return output('found');
      }
      try {
        await bookAndNotify(candidate);
        return output('booked');
      } catch (e) {
        const n = (failures.get(candidate.uid) || 0) + 1;
        failures.set(candidate.uid, n);
        console.log(`! booking ${praamid.hhmm(candidate)} failed (${n}/3): ${e.message}`);
        if (n === 3) await notify({ title: '⚠️ Booking keeps failing', message: `${label()} ${praamid.hhmm(candidate)}: ${e.message.slice(0, 200)}`, priority: 4, tags: ['warning'] });
        await sleep(3000);
        continue;
      }
    }

    if (Date.now() - started > cfg.budgetMs) return output('timeout');
    await sleep(cfg.pollMs + Math.floor(Math.random() * 4000));
  }
}

async function finish(result, why) {
  console.log(`Stopping: ${why}.`);
  if (cfg.mode === 'watch') await notify({ title: `⌛ Stopped watching ${cfg.direction}`, message: `${label()}: ${why}, no car spot was found.`, priority: 3, tags: ['ferry'] });
  summary(`### ⌛ ${label()}\nStopped: ${why}.`);
  output(result);
}

main().catch(async (e) => {
  console.error(e);
  await notify({ title: '⚠️ praamid watcher crashed', message: `${label()}: ${String(e.message || e).slice(0, 200)}`, priority: 4, tags: ['warning'] });
  process.exit(1);
});
