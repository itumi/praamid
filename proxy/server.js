'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs');
const { createProxyMiddleware, responseInterceptor } = require('http-proxy-middleware');
const booker = require('../server-booker/booker');

const TARGET = 'https://www.praamid.ee';
const PORT = process.env.PORT || 3000;
const PROXY_ORIGIN = (process.env.PROXY_ORIGIN || `http://localhost:${PORT}`).replace(/\/$/, '');

const SCRIPT_PATH = path.join(__dirname, '..', 'monitor.user.js');
const CHECKOUT_PATH = '/portal/ticket/checkout';

// ── Static asset cache ───────────────────────────────────────────────────────
// One shared in-memory cache for all users. CSS/JS/fonts/images are identical
// for every visitor, so we fetch once from praamid.ee and serve from memory
// after that. No user data stored — just static files.
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const assetCache = new Map(); // path → { body: Buffer, contentType: string, expiresAt: number }
const CACHEABLE = /\.(css|js|woff2?|ttf|eot|otf|svg|png|jpe?g|gif|ico|webp)(\?.*)?$/i;

const app = express();

// ── Root redirect ────────────────────────────────────────────────────────────
app.get('/', (req, res) => {
  res.redirect('/portal/ticket/departure?direction=KV');
});

// ── Serve monitoring script ──────────────────────────────────────────────────
app.get('/__monitor.js', (req, res) => {
  const raw = fs.readFileSync(SCRIPT_PATH, 'utf8');
  const script = raw.replace(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\s*/m, '');
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.send(script);
});

// ── Pay handoff ──────────────────────────────────────────────────────────────
// Lets a booking made server-side (by server-booker/book.js) be paid on any
// device. The booker POSTs the just-made booking here; opening /__pay on a phone
// writes the localStorage the checkout page needs (bookingUid + the email as
// customerContact) and redirects to checkout. Email is kept out of the URL — it
// is registered server-side and inlined only into the page served to the user.
let payHandoff = null; // { uid, email, expiresAt }

app.post('/__register-pay', express.json(), (req, res) => {
  const { uid, email } = req.body || {};
  if (!uid || !email) return res.status(400).json({ ok: false, error: 'need uid and email' });
  payHandoff = { uid, email, expiresAt: Date.now() + 14 * 60 * 1000 };
  res.json({ ok: true, payUrl: `${PROXY_ORIGIN}/__pay` });
});

app.get('/__pay', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const wrap = (inner) =>
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Praamid — pay</title></head>` +
    `<body style="margin:0;font:16px/1.5 system-ui,sans-serif;background:#0a1f45;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center">` +
    `<div style="text-align:center;padding:24px;max-width:360px;width:100%;box-sizing:border-box">${inner}</div></body></html>`;

  // Resolve the booking from a watch job (?job=ID) or the CLI handoff.
  let booking = null;
  const job = req.query.job && jobs.get(req.query.job);
  if (job && job.uid) booking = { uid: job.uid, email: job.email };
  else if (payHandoff && Date.now() <= payHandoff.expiresAt) booking = payHandoff;

  if (!booking) {
    return res.send(wrap('<h2>No booking waiting</h2><p style="opacity:.7">No reservation is ready to pay (or it expired).</p>'));
  }
  const { uid, email } = booking;
  res.send(wrap(
    `<div style="font-size:42px">🎫</div>` +
    `<h2 style="margin:.3em 0">Ticket reserved</h2>` +
    `<p id="info" style="opacity:.75;min-height:1.4em">Loading booking…</p>` +
    `<button id="go" style="width:100%;padding:16px;font-size:18px;font-weight:700;background:#2ecc71;border:none;border-radius:10px;color:#fff;cursor:pointer">Go to payment →</button>` +
    `<p style="opacity:.5;font-size:13px;margin-top:16px">The seat is held for a few minutes — pay now.</p>` +
    `<script>
      var uid=${JSON.stringify(uid)}, email=${JSON.stringify(email)};
      document.getElementById('go').addEventListener('click', function(){
        try{
          localStorage.setItem('bookingUid', uid);
          localStorage.setItem('customerContact', email);
          localStorage.setItem('customerContactExpiration', String(Date.now()+14*60*1000));
          localStorage.setItem('cookie-usage-agreed','true');
        }catch(e){}
        location.href='/portal/ticket/checkout';
      });
      fetch('/online/bookings/'+uid,{headers:{'X-Customer-Contact':email,'Accept':'application/json'}})
        .then(function(r){return r.ok?r.json():null;})
        .then(function(b){ try{ var ev=b&&b.tickets&&b.tickets[0]&&b.tickets[0].event;
          document.getElementById('info').textContent = ev ? new Date(ev.dtstart).toLocaleString() : ('Booking '+uid.slice(0,8)); }catch(e){} })
        .catch(function(){ document.getElementById('info').textContent='Booking '+uid.slice(0,8); });
    </script>`
  ));
});

// ── Server-side watch jobs ────────────────────────────────────────────────────
// A user arms a search from the page; the server polls /online/events and books
// the first car spot that opens, then the status page shows a pay link. The
// browser tab does not need to stay open. In-memory (lost on restart).
// Scope: car + full-price (booker.js). Verified for KV.
const jobs = new Map(); // jobId → { state, direction, date, timeFrom, timeTo, email, phone, reg, checks, uid, time, error, timer, createdAt }
const POLL_MS = 25 * 1000;
const JOB_TTL_MS = 6 * 60 * 60 * 1000; // stop searching after 6h

function stopJob(job) { if (job.timer) { clearInterval(job.timer); job.timer = null; } }

async function pollJob(job) {
  if (job.state !== 'searching') return;
  // Give up if the departure date has passed or the job is too old.
  const today = new Date().toISOString().slice(0, 10);
  if (job.date < today || Date.now() - job.createdAt > JOB_TTL_MS) {
    job.state = 'expired'; stopJob(job); return;
  }
  job.checks++;
  try {
    const items = await booker.fetchEvents(job.direction, job.date);
    const found = booker.findAvailable(items, job.timeFrom, job.timeTo);
    if (!found) { job.error = null; return; }
    // Book it.
    job.state = 'booking'; stopJob(job);
    const { uid } = await booker.bookItem({ item: found.item, direction: job.direction, email: job.email, phone: job.phone, reg: job.reg, passengerType: job.passengerType, personCode: job.personCode });
    job.uid = uid; job.time = found.time; job.state = 'booked';
    payHandoff = { uid, email: job.email, expiresAt: Date.now() + 14 * 60 * 1000 }; // also serve plain /__pay
  } catch (e) {
    job.error = String(e.message || e);
    if (job.state === 'booking') { job.state = 'searching'; job.timer = setInterval(() => pollJob(job), POLL_MS); } // booking failed → keep looking
  }
}

app.post('/__arm', express.json(), async (req, res) => {
  const b = req.body || {};
  const direction = String(b.direction || 'KV').toUpperCase();
  const date = String(b.date || '');
  const email = String(b.email || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ ok: false, error: 'need valid date (YYYY-MM-DD) and email' });
  }
  if (String(b.passengerType || '') === 'pusielanik' && !/^\d{11}$/.test(String(b.isikukood || ''))) {
    return res.status(400).json({ ok: false, error: 'resident discount needs a valid 11-digit isikukood' });
  }
  const jobId = Math.random().toString(36).slice(2, 10);
  const job = {
    id: jobId, state: 'searching', direction, date,
    timeFrom: String(b.timeFrom || ''), timeTo: String(b.timeTo || ''),
    email, phone: String(b.phone || ''), reg: String(b.reg || ''),
    passengerType: String(b.passengerType || 'taispilet'), personCode: String(b.isikukood || ''),
    checks: 0, uid: null, time: null, error: null, timer: null, createdAt: Date.now(),
  };
  jobs.set(jobId, job);
  job.timer = setInterval(() => pollJob(job), POLL_MS);
  pollJob(job); // check immediately
  res.json({ ok: true, jobId, watchUrl: `${PROXY_ORIGIN}/__watch/${jobId}` });
});

app.get('/__status/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ ok: false, error: 'unknown job' });
  res.json({
    ok: true, state: job.state, checks: job.checks, time: job.time,
    direction: job.direction, date: job.date, error: job.error,
    payUrl: job.uid ? `${PROXY_ORIGIN}/__pay?job=${job.id}` : null,
  });
});

app.get('/__watch/:id', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const id = req.params.id;
  if (!jobs.has(id)) {
    return res.send('<!doctype html><meta charset="utf-8"><body style="font:16px system-ui;background:#0a1f45;color:#fff;padding:2rem">Unknown or expired search.</body>');
  }
  res.send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Praamid watch</title></head>
<body style="margin:0;font:16px/1.5 system-ui,sans-serif;background:#0a1f45;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center">
<div style="text-align:center;padding:24px;max-width:380px;width:100%;box-sizing:border-box">
  <div id="icon" style="font-size:44px">🔎</div>
  <h2 id="title" style="margin:.3em 0">Searching for a spot…</h2>
  <p id="sub" style="opacity:.7;min-height:1.4em">Starting…</p>
  <a id="pay" href="#" style="display:none;width:100%;box-sizing:border-box;padding:16px;font-size:18px;font-weight:700;background:#2ecc71;border:none;border-radius:10px;color:#fff;text-decoration:none">Booking reserved — pay now →</a>
  <p style="opacity:.45;font-size:13px;margin-top:18px">You can close this and reopen the same link; the search keeps running on the server.</p>
</div>
<script>
  var id=${JSON.stringify(id)};
  async function tick(){
    try{
      var r=await fetch('/__status/'+id); var s=await r.json();
      if(!s.ok){ document.getElementById('sub').textContent='Search not found.'; return; }
      if(s.state==='booked'){
        document.getElementById('icon').textContent='🎫';
        document.getElementById('title').textContent='Booking reserved!';
        document.getElementById('sub').textContent=(s.direction||'')+' '+(s.date||'')+(s.time?(' · '+s.time):'');
        var a=document.getElementById('pay'); a.href=s.payUrl; a.style.display='inline-block';
        return; // stop polling
      }
      if(s.state==='expired'){ document.getElementById('icon').textContent='⌛'; document.getElementById('title').textContent='Search ended'; document.getElementById('sub').textContent='No spot opened in time.'; return; }
      document.getElementById('sub').textContent='Checked '+s.checks+'×'+(s.error?(' · last error: '+s.error):'')+' — '+(s.direction||'')+' '+(s.date||'');
      setTimeout(tick, 4000);
    }catch(e){ setTimeout(tick, 5000); }
  }
  tick();
</script>
</body></html>`);
});

// ── Serve cached static assets (before proxy) ────────────────────────────────
app.use((req, res, next) => {
  if (req.method !== 'GET') return next();
  const cached = assetCache.get(req.path);
  if (!cached) return next();
  if (Date.now() > cached.expiresAt) {
    assetCache.delete(req.path); // expired — let proxy re-fetch
    return next();
  }
  res.setHeader('Content-Type', cached.contentType);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(cached.body);
});

// ── URL rewriter ─────────────────────────────────────────────────────────────
const rewrite = (text) =>
  text
    .replace(/https:\/\/www\.praamid\.ee/g, PROXY_ORIGIN)
    .replace(/https:\/\/praamid\.ee/g, PROXY_ORIGIN);

// ── Auth neutralizer ─────────────────────────────────────────────────────────
// praamid's Angular app calls keycloak.init({onLoad:"check-sso", ...}) during
// bootstrap. check-sso validates the page origin and the silent-SSO redirect_uri
// against praamid's Keycloak allowlist (www.praamid.ee only). Served from this
// proxy's origin, keycloak.init() rejects, the bootstrapModule() promise rejects,
// and the whole app fails to render (blank app-root) — which is why no flatpickr
// or departure list ever appears behind the monitor overlay. Removing onLoad makes
// init resolve immediately as "not authenticated"; that's fine because booking up
// to the checkout page needs no login.
const neutralizeAuth = (text) =>
  text.replace(/onLoad:"check-sso"/g, 'onLoad:void 0');

// ── Proxy ────────────────────────────────────────────────────────────────────
app.use(
  createProxyMiddleware({
    target: TARGET,
    changeOrigin: true,
    selfHandleResponse: true,
    on: {
      proxyReq: (proxyReq, req) => {
        proxyReq.setHeader('Host', 'www.praamid.ee');
        proxyReq.setHeader('Accept-Encoding', 'gzip, deflate');
        proxyReq.removeHeader('x-forwarded-for');
        proxyReq.removeHeader('x-real-ip');
      },

      proxyRes: responseInterceptor(async (buffer, proxyRes, req, res) => {
        res.removeHeader('content-security-policy');
        res.removeHeader('content-security-policy-report-only');
        res.removeHeader('x-frame-options');
        res.removeHeader('strict-transport-security');

        const loc = res.getHeader('location');
        if (loc) res.setHeader('location', rewrite(loc));

        const rawCookies = res.getHeader('set-cookie');
        if (rawCookies) {
          const cookies = (Array.isArray(rawCookies) ? rawCookies : [rawCookies]).map(c =>
            c
              .replace(/;\s*domain=[^;]*/gi, '')
              .replace(/;\s*secure(?=\s*(?:;|$))/gi, '')
              .replace(/;\s*samesite=[^;]*/gi, '')
          );
          res.setHeader('set-cookie', cookies);
        }

        const ct = proxyRes.headers['content-type'] || '';

        if (ct.includes('text/html')) {
          let html = buffer.toString('utf8');
          html = rewrite(html);

          if (!req.path.startsWith(CHECKOUT_PATH)) {
            const cover = '<style id="pm-flash-cover">body{background:#0a1f45!important;overflow:hidden!important}</style>';
            html = html.includes('<head>')
              ? html.replace('<head>', `<head>${cover}`)
              : cover + html;
            const tag = '<script src="/__monitor.js"></script>';
            html = html.includes('</body>')
              ? html.replace('</body>', `${tag}\n</body>`)
              : html + `\n${tag}`;
          }

          return html;
        }

        const ok = proxyRes.statusCode === 200;
        const cacheable = ok && req.method === 'GET' && CACHEABLE.test(req.path) && !assetCache.has(req.path);

        if (ct.includes('javascript') || ct.includes('text/css') || ct.includes('image/svg')) {
          let text = rewrite(buffer.toString('utf8'));
          if (ct.includes('javascript')) text = neutralizeAuth(text);
          if (cacheable) assetCache.set(req.path, { body: Buffer.from(text), contentType: ct, expiresAt: Date.now() + CACHE_TTL_MS });
          return text;
        }

        // Cache binary assets (fonts, images) as-is
        if (cacheable) {
          assetCache.set(req.path, { body: buffer, contentType: ct || 'application/octet-stream', expiresAt: Date.now() + CACHE_TTL_MS });
        }

        return buffer;
      }),

      error: (err, req, res) => {
        console.error('[proxy error]', err.message);
        if (!res.headersSent) res.status(502).send('Proxy error — check server logs.');
      },
    },
  })
);

// ── Start ────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\nPraamid proxy running`);
  console.log(`Landing: http://localhost:${PORT}/`);
  if (PROXY_ORIGIN !== `http://localhost:${PORT}`) {
    console.log(`Public:  ${PROXY_ORIGIN}/`);
  }
  console.log();
});
