# ⛴️ praamid

Watches [praamid.ee](https://www.praamid.ee) for a free **car spot** on a Saaremaa/Muhu
(Kuivastu ⇄ Virtsu) or Hiiumaa (Heltermaa ⇄ Rohuküla) ferry, **books it the moment one opens**,
and sends an alert to your phone. Tap it and you're in your bank paying for the ticket.
You have ~14 minutes to pay before the seat is released.

**Open it here: https://itumi.github.io/praamid/**

No app to install, no server: the page runs on **GitHub Pages**, the watcher on **GitHub Actions**,
and alerts come straight to Safari (iPhone) or Chrome (Android) as normal notifications.

```
 phone (Home Screen app) ──"Start watching"──► GitHub Actions run
   live free car spots                           polls praamid.ee every ~20 s
   your details (kept on the phone,              books car + driver over HTTP
   sent encrypted)                               makes a bank payment link
 phone ◄─────────── "🎫 Booked 16:25 · tap to pay in Luminor" ◄──┘
```

## Getting started (each person, on their own phone)

1. **iPhone:** open the page in Safari, then Share (□↑) → **Add to Home Screen**, and open **Praamid** from
   the Home Screen (alerts only work there). **Android:** just open the page in Chrome.
   Nothing to unlock: once the owner has tapped **Let family in** (below), the app opens by itself.
3. **👤 Your details:** nickname, email (the ticket goes there), car plate, phone, your bank, and an
   isikukood only if you use the resident ticket. They stay on your phone.
4. **🔔 Turn on alerts**, then **Test**: an alert should arrive within ~30 s.

The "Before you start" box on the page shows what's still missing.

## Using it

1. Pick a direction and date. The grid shows free car spots per departure, live.
2. Tap a departure to select it; tap a second one to select everything in between.
3. Pick the driver's ticket type and tap **Start watching**.
4. When a spot opens the bot books it and alerts you. Tap the alert to go to your bank and pay.

Running watches (everyone's, with their nickname) are listed at the bottom with **Cancel**.
A watch stops by itself once all departures in the window have left.

## Privacy

- Your details live only on your phone. When you start a watch, the page encrypts them with the bot's
  public key ([docs/keys.json](docs/keys.json)); only the GitHub workflow holds the private key.
- The repo is public, so anyone can see run titles and logs: route, date, times and your **nickname**.
  Never your email, plate, phone, the booking or the pay link.
- The page needs a GitHub token to start watches. It's in [docs/vault.json](docs/vault.json), scrambled with a
  key built into the page: that only stops GitHub's leak scanner from revoking it. Anyone who reads the page's
  code could use it to start or cancel watches on this repo (nothing else: no details, no bookings).
  Revoke or replace it on GitHub any time.

## Good to know

- **What gets booked:** one car (M1, under 6 m) + the driver, with the ticket type picked.
  Extra passengers, trailers and vans are not supported yet.
- **Paying:** bank links only (Luminor, Swedbank, SEB, LHV, Coop, Citadele, Revolut, Wise, N26, …).
  Card and Apple Pay can't work outside praamid.ee: see `CLAUDE.md` for why.
- **Long watches:** a GitHub job may run at most 6 h, so every ~5h40m the watch starts a fresh copy of
  itself (`round 1`, `round 2`, …) until it books or the window has passed.
- **GitHub's terms** discourage using Actions as a general always-on server. Light personal use like
  this is generally tolerated; if GitHub ever objects, `watcher/` runs unchanged on any machine.

## Owner setup (once)

The repo needs these Actions secrets (Settings → Secrets and variables → Actions):

| Secret | What |
|---|---|
| `PROFILE_PRIVATE_KEY` | decrypts the details sent by the page (pair of `profilePublicKey` in `docs/keys.json`) |
| `VAPID_PRIVATE_KEY` | signs push alerts (pair of `vapidPublicKey` in `docs/keys.json`) |
| `PRAAMID_EMAIL`, `PRAAMID_REG`, `PRAAMID_PHONE`, `PRAAMID_ISIKUKOOD`, `NTFY_TOPIC` | optional: details + ntfy alerts for runs started without a profile (`gh workflow run`) |

**Family access:** make a fine-grained token at [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new?name=praamid%20page&target_name=itumi&expires_in=365&actions=write)
→ only the `praamid` repo → **Actions: Read and write**. Then on the page: 🔑 → **Replace the GitHub token**,
paste it and save (or, on a phone that already has it, tap **Let family in**). The `set-password.yml`
workflow commits the scrambled token as `docs/vault.json`.

If you ever regenerate the keys: a new `profilePublicKey` just works on the next watch; a new
`vapidPublicKey` means everyone must tap **Turn on alerts** again.

## Layout

| Path | What |
|---|---|
| `watcher/` | the bot: `praamid.js` (API client), `watch.js` (poll + book), `notify.js` (alerts), `webpush.js` (Web Push without dependencies), `profile.js` (decrypts details). Node 20+, no npm install |
| `.github/workflows/watch.yml` | the Actions workflow that runs a watch |
| `.github/workflows/set-password.yml` | saves the scrambled family token as `docs/vault.json` |
| `docs/` | the GitHub Pages app: `index.html`, `sw.js` (shows alerts), `manifest.webmanifest`, `keys.json` (public keys), `vault.json` (scrambled token) |
| `legacy/` | the old browser-driving versions (Tampermonkey userscript, reverse proxy, Python CDP) |

Test locally without booking anything:

```bash
node watcher/watch.js --direction KV --date 2026-12-20 --from 16:00 --to 18:00 --dry-run
```
