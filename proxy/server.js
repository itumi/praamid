'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs');
const { createProxyMiddleware, responseInterceptor } = require('http-proxy-middleware');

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
  res.json({ ok: true, payUrl: `${PROXY_ORIGIN}/__pay`, applePayUrl: `${PROXY_ORIGIN}/__applepay` });
});

// Apple Pay convenience: a fixed URL that redirects to the real praamid.ee with
// the latest booking in the hash, so you don't have to copy the long link to your
// phone. Open it, then tap the "Pay praamid" bookmarklet. (See APPLE-PAY.md.)
app.get('/__applepay', (req, res) => {
  if (!payHandoff || Date.now() > payHandoff.expiresAt) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send('<!doctype html><meta charset="utf-8"><body style="font:16px system-ui;background:#0a1f45;color:#fff;padding:2rem">No booking waiting (or it expired). Run the booker again.</body>');
  }
  const { uid, email } = payHandoff;
  res.redirect(`https://www.praamid.ee/portal/ticket/departure#${uid}|${email}`);
});

app.get('/__pay', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const wrap = (inner) =>
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Praamid — pay</title></head>` +
    `<body style="margin:0;font:16px/1.5 system-ui,sans-serif;background:#0a1f45;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center">` +
    `<div style="text-align:center;padding:24px;max-width:360px;width:100%;box-sizing:border-box">${inner}</div></body></html>`;

  if (!payHandoff || Date.now() > payHandoff.expiresAt) {
    return res.send(wrap('<h2>No booking waiting</h2><p style="opacity:.7">No reservation is ready to pay (or it expired). Run the booker again, then reopen this page.</p>'));
  }
  const { uid, email } = payHandoff;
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
