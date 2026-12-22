# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A bot that watches ferry-ticket availability on **praamid.ee** (Estonian ferries) and books a car spot the
moment one opens, then alerts the person with bank-payment links. It runs entirely on GitHub: the watcher
in **GitHub Actions**, the control page (an installable web app) on **GitHub Pages** at
https://itumi.github.io/praamid/ (repo `itumi/praamid`, renamed from `praamid_bot`). Several people
(family) use it, each with their own details. The repo is public, so nothing personal may be committed
or logged.

## Components

1. **`watcher/`**: Node 20+, zero dependencies.
   - `praamid.js`: HTTP client for praamid's JSON API (events, booking, bank-link payment).
   - `watch.js`: the poll → book → notify → wait-for-payment loop; config from CLI flags or env vars; writes
     `result=paid|missed|unknown|timeout|expired|found|notified` and `holds=<n>` to `$GITHUB_OUTPUT`. After booking it
     reminds 5 min before the hold ends; unpaid → watches on, at most 3 bookings per watch (`holds`). A departure whose
     booking fails 3 times is retried after 5, 10, 20, then every 30 min.
   - `profile.js`: decrypts the per-person profile the page sends (`v1.<RSA-OAEP key>.<iv>.<AES-GCM>`).
   - `notify.js`: alerts to the person's channels: Web Push (`webpush.js`, RFC 8291/8292 on node:crypto)
     and/or ntfy (legacy owner fallback via `NTFY_TOPIC`). Pay links go as `#pay=<b64url JSON>` to the page.
   - `booking-template.json`: the POST /online/bookings body (car M1 + one passenger), filled per booking.
2. **`.github/workflows/watch.yml`**: `workflow_dispatch` with inputs direction/date/from/to/times/passenger/mode/who/profile/round/holds (`times` = exact departures `07:20,09:40`, used by the page instead of from/to).
   `profile` is read from `$GITHUB_EVENT_PATH` inside the script, never via `env:` (step env is printed in logs).
   Secrets: `PROFILE_PRIVATE_KEY`, `VAPID_PRIVATE_KEY` (+ optional owner fallback `PRAAMID_*`, `NTFY_TOPIC`).
   On `result=timeout` (time budget of 325 min; leaves room for a last hold under the 6 h job limit) it re-dispatches itself with `round+1` and `holds`.
   Concurrency group per mode+who+direction+date+window/times, no cancel-in-progress.
3. **`docs/`**: the Pages app. `index.html` reads `/online/events` directly (praamid sends
   `Access-Control-Allow-Origin: *` on GET), keeps the person's details + push subscription in localStorage,
   encrypts them with `keys.json`'s `profilePublicKey` (WebCrypto) and dispatches/lists/cancels runs via the
   GitHub REST API with a fine-grained PAT. The PAT is in `docs/vault.json`, AES-GCM-locked with the key
   `FAMILY` built into the page (the owner chose zero setup for family over secrecy; the lock only stops
   GitHub's leak scanner). `set-password.yml` commits a new vault the page sends and adds `exp`, the token's expiry
   (browsers can't read that header); the page warns 14 days ahead. Run it with an empty vault to re-check `exp`. Older vaults locked with
   a real password still unlock via the password field.
   `sw.js` shows pushes; `manifest.webmanifest` makes it installable. iOS push only works from the
   Home Screen app, whose storage is separate from Safari's (which is why access must need no typing).
4. **`legacy/`**: the old browser-driving versions (Tampermonkey userscript, reverse proxy, Python CDP). Not used.

## Running

```bash
node watcher/watch.js --direction KV --date 2026-12-20 --from 16:00 --to 18:00 --dry-run   # no booking
node watcher/watch.js --mode test-notify --date 2026-12-20                                  # needs an alert channel
python -m http.server 8765 --directory docs                                                 # preview the page
```

There are no tests, linters, or build step.

## praamid.ee API (what the bot relies on)

- **Directions:** `KV` Kuivastu→Virtsu · `VK` Virtsu→Kuivastu · `RH` Rohuküla→Heltermaa · `HR` Heltermaa→Rohuküla
- `GET /online/events?direction=KV&departure-date=YYYY-MM-DD&time-shift=0` → `items[]` with `uid`, `dtstart`
  (local time with offset, e.g. `…T07:20:00.000+0200`) and `capacities.sv` (free car spots). Public.
- `POST /online/bookings` (body from the template) → 201, `{response: bookingUid}`. Unpaid hold ≈14 min.
- `GET /online/bookings/<uid>` and `/expiration` need header `X-Customer-Contact: <email>`. Paid = a ticket's
  `status.code` is `ACTIVE` (unpaid: `DRAFT`); that is how praamid's own success page decides.
- Bank link: `POST /online/bookings/<uid>/payments {type:{code:"IB"}}` → `Location` = paymentId;
  `GET /online/bookings/<uid>/payments/<id>` → `paymentNr`;
  `POST /online/payment-gateway/transactions {paymentNr, bankName, countryCode:"ee", appLink:false, returnUrl}`
  → `Location` = bank URL `…open-banking.html?method=EE_LUMINOR_PIS&trx=<id>`. The same `trx` works with any
  bank's `url` from `GET /online/payment-gateway/methods` (one payment, several bank buttons).
- Passenger ticket codes: R01 full, R03 resident (needs `personCodes` = isikukood). Plain R02 (discount) and
  R04 (free) are `DEPRECATED_ITEM_CODES` in praamid's bundle and get rejected: use the reason codes R02-1 pupil,
  R02-2 student ≤26, R02-3 over 65, R02-4 companion of a severely disabled person, R02-7 local company driver,
  R04-3 profoundly disabled person, etc.
- Prices differ per route: `GET /online/prices?pricelist=SL|HL&date=YYYY-MM-DD` → `items[]` of `{amount, item}`;
  each event names its `pricelist`. `book()` takes item names and prices (car S06 too) from there.
- POST endpoints have no CORS preflight support (OPTIONS → 405), so booking can't run in the browser.
- Card / Apple Pay / Google Pay can't be offered off praamid.ee (tried 2026-12): praamid uses the maksekeskus
  Checkout widget, whose card iframe (`cc.maksekeskus.ee`) sends `frame-ancestors payment.maksekeskus.ee
  praamid.ee www.praamid.ee`, and the widget only returns a `paymentToken` that praamid's page must POST to
  `/online/payment-gateway/payments` before the card is charged. The praamid checkout reads the booking
  only from its own localStorage (`bookingUid`, `customerContact`), so there is no deep link either.
  Bank links are the only off-site payment path.

These were found by reading praamid's Angular bundle (`/portal/chunk-*.js`). If booking breaks, re-check
the bundle for changed endpoints or body shape.

## Rules

- Never log the booking uid, pay link or personal details: Actions logs are public.
- Keep `watcher/` dependency-free so the workflow needs no `npm install`.
- Never write a real person's name or details into the page or docs: the site is public.
- Scripted login to praamid accounts isn't possible (tried 2026-12): Keycloak `praamid-online`/`praamid-portal`
  refuses direct-access (password) and device-code grants, so saved-card auto-pay (`/online/token/pay`) is out.
