# ⛴️ praamid_bot

Watches [praamid.ee](https://www.praamid.ee) for a free **car spot** on a Saaremaa/Muhu
(Kuivastu ⇄ Virtsu) or Hiiumaa (Heltermaa ⇄ Rohuküla) ferry, **books it the moment one opens**,
and pushes a **"Pay now" bank link** to your phone. You have ~14 minutes to pay before the seat is released.

No browser automation, no server, no VM: the watcher talks to praamid.ee's own JSON API and runs
on **GitHub Actions**; the control page runs on **GitHub Pages**.

```
 phone ──► GitHub Pages page ──"Start watching"──► GitHub Actions run
                (live seat counts)                   polls praamid.ee every ~20 s
                                                     books car + driver over HTTP
                                                     creates a bank payment link
 phone ◄──────────── ntfy push "🎫 Booked 16:25 · Pay in Swedbank" ◄──┘
```

## One-time setup (about 5 minutes)

### 1. Notifications: ntfy
1. Install **ntfy** ([iOS](https://apps.apple.com/app/ntfy/id1625396347) · [Android](https://play.google.com/store/apps/details?id=io.heckel.ntfy)).
2. Subscribe to a topic with a **long, random name**, e.g. `praamid-7f3k29xq1m`.
   Anyone who knows the name can read the messages, so don't use something guessable.

### 2. Your booking details: repository secrets
In the repo: **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Example | Needed |
|---|---|---|
| `PRAAMID_EMAIL` | `you@example.com` | yes: praamid sends the ticket here |
| `PRAAMID_REG` | `123ABC` | yes: car plate |
| `PRAAMID_PHONE` | `+37255555555` | recommended |
| `PRAAMID_ISIKUKOOD` | `3xxxxxxxxxx` | only for the resident (püsielanik) ticket |
| `NTFY_TOPIC` | `praamid-7f3k29xq1m` | yes |

Or from a terminal: `gh secret set PRAAMID_EMAIL -R itumi/praamid_bot` (it asks for the value).

Optional **variables** (same page, *Variables* tab):
- `PAY_BANKS`: up to 3 banks, comma-separated, e.g. `luminor` or `luminor,revolut`. Each gets a
  "Pay in …" button on the alert; tapping the alert itself opens the first. Choices: `swedbank`, `seb`,
  `lhv`, `luminor`, `krediidipank` (Coop), `citadele`, `bigbank`, `revolut`, `paysera`, `wise`, `n26`.
  Default `swedbank,seb,lhv`. All buttons pay the same booking, so use whichever bank you have.
- `POLL_SECONDS` (default `20`).

Secrets are encrypted and never appear in the code or the (public) run logs.

### 3. A token so the page can start watches
1. Go to **[github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new)** (fine-grained token).
2. *Repository access* → **Only select repositories** → `praamid_bot`.
3. *Permissions* → *Repository permissions* → **Actions: Read and write**. Nothing else.
4. Open **https://itumi.github.io/praamid_bot/** on your phone → ⚙︎ → paste the token → Save.
   It is stored only in that browser. Tap **🔔 Test notification** to check everything is wired up.
5. Safari → Share → **Add to Home Screen** for an app-like icon.

## Using it

1. Pick a direction and date. The grid shows free car spots per departure, live.
2. Tap a departure to select it; tap a second one to select everything in between.
3. Pick the driver's ticket type and tap **Start watching**.
4. You get a quiet "👀 Watching…" push. When a spot opens the bot books it and sends a
   loud "🎫 Booked…" push: tap it and pay in your bank app.

Running watches are listed at the bottom of the page, with a **Cancel** button and a link to the log.
A watch stops by itself once all departures in the window have left.

Without the page: GitHub app → *Actions* → *watch* → *Run workflow*, or
`gh workflow run watch.yml -R itumi/praamid_bot -f date=2026-12-20 -f from=16:00 -f to=18:00`.

## Good to know

- **What gets booked:** one car (M1, under 6 m) + the driver, with the ticket type you picked.
  Extra passengers, trailers and vans are not supported yet.
- **Long watches:** a GitHub job may run at most 6 h, so every ~5h40m the watch starts a fresh copy of
  itself (`round 1`, `round 2`, …) until it books or the window has passed.
- **Public logs:** the repo is public so Pages and Actions are free. Run titles and logs show the route,
  date and times, never your personal details, the booking id or the pay link.
- **GitHub's terms** discourage using Actions as a general always-on server. Light personal use like
  this is generally tolerated, but if GitHub ever objects, `watcher/` runs unchanged on any machine:
  `node watcher/watch.js --date 2026-12-20 --from 16:00 --to 18:00` (with the secrets as env vars).
- If praamid.ee changes its API, bookings fail with a "⚠️ Booking keeps failing" push.

## Layout

| Path | What |
|---|---|
| `watcher/` | the bot: `praamid.js` (API client), `watch.js` (poll + book), `notify.js` (ntfy). Node 20+, no dependencies |
| `.github/workflows/watch.yml` | the Actions workflow that runs a watch |
| `docs/index.html` | the GitHub Pages control page (single file) |
| `legacy/` | the old browser-driving versions (Tampermonkey userscript, reverse proxy, Python CDP) |

Test locally without booking anything:

```bash
node watcher/watch.js --direction KV --date 2026-12-20 --from 16:00 --to 18:00 --dry-run
```
