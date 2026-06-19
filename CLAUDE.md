# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A bot that monitors ferry-ticket availability on **praamid.ee** (Estonian ferry booking site) and auto-books the moment a seat opens. There is no real "build" — it's two independent automation front-ends plus a proxy that serves one of them to mobile users.

## The three components

1. **`monitor.user.js`** — the primary, full-featured client (Tampermonkey userscript, also injected by the proxy). Runs *inside* the praamid.ee departure page, renders a full-screen overlay UI on top of the real Angular SPA, polls the API, and drives the page's own DOM to book. ~1200 lines; this is where almost all logic lives.
2. **`proxy/`** — a Node/Express reverse proxy (deployed at `itumi.duckdns.org`) that fronts praamid.ee so phone users get the bot without installing Tampermonkey. It strips CSP/`X-Frame-Options`/HSTS headers, rewrites `praamid.ee` URLs to the proxy origin, and injects `<script src="/__monitor.js">` into every HTML page except checkout. `/__monitor.js` is `monitor.user.js` with the `// ==UserScript==` header stripped.
3. **`monitor.py`** — a standalone Python alternative (the "CDP edition") that drives a *local* Chrome over the DevTools Protocol (`--remote-debugging-port=9222`). Polls the same API, then injects a one-shot JS booking sequence via `Runtime.evaluate`. Largely superseded by the userscript but kept as a desktop option.

`monitor.user.js` and the `/__monitor.js` served by the proxy are the **same file** — edit `monitor.user.js` and the proxy picks it up on the next request (no rebuild). Bump the `@version` in the UserScript header when changing it so Tampermonkey users get the update.

## Running

```bash
# Proxy (local dev)
cd proxy && npm install && npm start          # serves on http://localhost:3000
PROXY_ORIGIN=https://itumi.duckdns.org npm start   # set public origin for URL rewriting

# Proxy (production, Ubuntu) — installs Node 20, pm2, Caddy, registers on boot
bash proxy/deploy.sh

# Python CDP edition — start Chrome with debugging first, then:
chrome.exe --remote-debugging-port=9222
pip install requests websockets
python monitor.py --direction KV --date 2026-04-05 --time 16:25 --interval 30
```

There are no tests, linters, or a build step. `proxy/patch.js` runs as a `postinstall` hook to replace the deprecated `util._extend` in the `http-proxy` dependency.

## Shared domain model (constants that recur across all three files)

- **Directions:** `KV` Kuivastu→Virtsu · `VK` Virtsu→Kuivastu · `RH` Rohuküla→Heltermaa · `HR` Heltermaa→Rohuküla
- **Ticket types:** `sv` car (default) · `pcs` pedestrian · `bv` freight
- **Public API:** `GET https://www.praamid.ee/online/events?direction=<DIR>&departure-date=<YYYY-MM-DD>&time-shift=0` — no auth. Returns `items[]`, each with `dtstart` (ISO) and `capacities: {sv, pcs, bv}`.
- **Booking page:** `/portal/ticket/departure?direction=<DIR>` (Angular SPA). Success = navigation away to `/portal/ticket/checkout`.

## How booking works (the fragile part)

The bot does not call a booking API — it scripts the real Angular UI, so selectors are tied to praamid.ee's current DOM and Estonian `aria-label`/`alt` text. The sequence:

1. Set the date via the page's **flatpickr** instance (`document.querySelector('.flatpickr-input')._flatpickr.setDate(...)`).
2. Click the **Vali** button for the target departure — matched by `aria-label` containing `kell HH:MM`.
3. In the booking modal, select "Reisin sõidukiga", set passenger-type counters (the four rows Täispilet/Sooduspilet/Tasuta/Püsielanik, driven by `img[alt="Suurenda/Vähenda kogust"]` +/- buttons), and fill `#vehicleNr`, `#email`, `#mobile`, `#resident-0-id`.
4. Click **Jätka**; confirm the URL left the departure page.

Because Angular owns the DOM, the userscript fights state drift continuously: `ensurePageState()` re-asserts direction+date every tick, the widget rebuilds itself if Angular removes it, and `setNativeValue()` uses the native value setter + input/change/blur events so Angular's change detection registers programmatic input. If booking breaks, suspect that praamid.ee changed its markup or Estonian labels.

## userscript notes worth knowing before editing

- **Single IIFE, no modules.** Config persists in `localStorage` (`praamid_monitor_cfg`, per-direction time ranges, `praamid_lang`).
- **i18n** is Estonian (`et`, default) + English (`en`) via the `i18n` map; use `tl(key)` / `tf(key, ...args)`.
- **Audio on iOS:** beeps play through a primed muted `<video>` element (not Web Audio) to bypass the iOS hardware mute switch — see the comment block around `unlockAudio()`. Audio must be unlocked during a user gesture (the Start click).
- **Mobile resilience:** acquires a screen wake lock and re-fires the poll on `visibilitychange` because mobile browsers throttle `setInterval` in backgrounded tabs.
- The proxy injects a dark cover `<style>` to hide the flash of the underlying page before the overlay mounts; checkout pages are excluded from injection so payment works normally.
