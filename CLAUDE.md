# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A bot that watches ferry-ticket availability on **praamid.ee** (Estonian ferries) and books a car spot the
moment one opens, then pushes a bank-payment link to the user's phone via **ntfy**. It runs entirely on
GitHub: the watcher in **GitHub Actions**, the control page on **GitHub Pages**. The repo is public, so
nothing personal may be committed: personal details live in Actions secrets.

## Components

1. **`watcher/`**: Node 20+, zero dependencies.
   - `praamid.js`: HTTP client for praamid's JSON API (events, booking, bank-link payment).
   - `watch.js`: the poll → book → notify loop; config from CLI flags or env vars; writes
     `result=booked|timeout|expired|found|notified` to `$GITHUB_OUTPUT`.
   - `notify.js`: ntfy JSON publishing.
   - `booking-template.json`: the POST /online/bookings body (car M1 + one passenger), filled per booking.
2. **`.github/workflows/watch.yml`**: `workflow_dispatch` with inputs direction/date/from/to/passenger/mode/round.
   On `result=timeout` (time budget of ~340 min, under the 6 h job limit) it re-dispatches itself with `round+1`.
   Concurrency group per mode+direction+date+window, no cancel-in-progress.
3. **`docs/index.html`**: single-file Pages app. Reads `/online/events` directly (praamid sends
   `Access-Control-Allow-Origin: *` on GET), and starts/lists/cancels workflow runs via the GitHub REST API
   using a fine-grained PAT kept in the browser's localStorage.
4. **`legacy/`**: the old browser-driving versions (Tampermonkey userscript, reverse proxy, Python CDP). Not used.

## Running

```bash
node watcher/watch.js --direction KV --date 2026-12-20 --from 16:00 --to 18:00 --dry-run   # no booking
node watcher/watch.js --mode test-notify --date 2026-12-20                                  # needs NTFY_TOPIC
python -m http.server 8765 --directory docs                                                 # preview the page
```

There are no tests, linters, or build step.

## praamid.ee API (what the bot relies on)

- **Directions:** `KV` Kuivastu→Virtsu · `VK` Virtsu→Kuivastu · `RH` Rohuküla→Heltermaa · `HR` Heltermaa→Rohuküla
- `GET /online/events?direction=KV&departure-date=YYYY-MM-DD&time-shift=0` → `items[]` with `uid`, `dtstart`
  (local time with offset, e.g. `…T07:20:00.000+0200`) and `capacities.sv` (free car spots). Public.
- `POST /online/bookings` (body from the template) → 201, `{response: bookingUid}`. Unpaid hold ≈14 min.
- `GET /online/bookings/<uid>` and `/expiration` need header `X-Customer-Contact: <email>`.
- Bank link: `POST /online/bookings/<uid>/payments {type:{code:"IB"}}` → `Location` = paymentId;
  `GET /online/bookings/<uid>/payments/<id>` → `paymentNr`;
  `POST /online/payment-gateway/transactions {paymentNr, bankName, countryCode:"ee", appLink:false, returnUrl}`
  → `Location` = bank URL `…open-banking.html?method=EE_LUMINOR_PIS&trx=<id>`. The same `trx` works with any
  bank's `url` from `GET /online/payment-gateway/methods` (one payment, several bank buttons).
- Passenger ticket codes: R01 full, R02 discount, R04 free, R03 resident (needs `personCodes` = isikukood).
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
