// ==UserScript==
// @name         Praamid.ee Ticket Monitor
// @namespace    https://praamid.ee/
// @version      4.7
// @description  Monitors ferry ticket availability and auto-books when a spot opens
// @author       jake
// @match        https://www.praamid.ee/portal/ticket/departure*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // Immediately cover any flash of the underlying page
  if (document.body) {
    const _c = document.createElement('div');
    _c.id = 'pm-cover';
    _c.style.cssText = 'position:fixed;inset:0;z-index:99998;background:#0a1f45;';
    document.body.appendChild(_c);
  }

  const STORAGE_KEY = 'praamid_monitor_cfg';

  const DIRECTIONS = [
    { code: 'HR', from: 'Heltermaa', fromSub: 'Hiiumaa',          to: 'Rohuküla', toSub: 'Mandri-Eesti' },
    { code: 'RH', from: 'Rohuküla',  fromSub: 'Mandri-Eesti',     to: 'Heltermaa', toSub: 'Hiiumaa' },
    { code: 'KV', from: 'Kuivastu',  fromSub: 'Muhu ja Saaremaa', to: 'Virtsu',   toSub: 'Mandri-Eesti' },
    { code: 'VK', from: 'Virtsu',    fromSub: 'Mandri-Eesti',     to: 'Kuivastu', toSub: 'Muhu ja Saaremaa' },
  ];

  // ── i18n ──────────────────────────────────────────────────────────────────
  const LANG_KEY = 'praamid_lang';
  let lang = localStorage.getItem(LANG_KEY) || 'et';

  const i18n = {
    et: {
      lbl_direction: 'Suund',       lbl_date: 'Kuupäev',
      lbl_time: 'Väljumisaeg',      lbl_ticket: 'Pilet',
      lbl_idcode: 'Isikukood',      lbl_reg: 'Auto registreerimisnumber',
      lbl_email: 'E-post',          lbl_phone: 'Telefon',
      btn_start: '&#9654;&nbsp;&nbsp;Alusta otsimist',
      btn_stop:  '&#9632;&nbsp;&nbsp;Peata',
      ticket_sv: 'Sõiduauto', ticket_pcs: 'Jalakäija', ticket_bv: 'Veos',
      pass_taispilet: 'Täispilet', pass_sooduspilet: 'Sooduspilet',
      pass_tasuta: 'Tasuta pilet', pass_pusielanik: 'Püsielaniku sooduspilet',
      err_time: 'Vali kellaaeg', err_idcode: '11-kohaline isikukood',
      err_email: 'Vigane e-posti aadress', err_phone: 'Ainult numbrid',
      err_reg: 'Kohustuslik', err_required: 'Kohustuslik',
      loading: 'Laadimine…', no_departures: 'Väljumisi pole',
      log_setup:             'Ettevalmistus…',
      log_setup_fail:        e  => `❌ Seadistus ebaõnnestus: ${e}`,
      log_no_deps:           (f,t) => `⚠ Väljumisi ${f}–${t} ei leitud\nKontrolli kuupäeva ja kellaaega`,
      log_checking:          (n,t) => `#${n} [${t}] kontrollin…`,
      log_past_date:         d  => `⚠ Kuupäev ${d} on möödas\nPeata ja alusta uuesti`,
      log_no_avail:          (n,t,f,to) => `#${n} [${t}]\nVäljumisi ${f}–${to} ei leitud`,
      log_none_avail:        (n,t,c) => `#${n} [${t}]\nKontrollitud ${c} väljumist — kohti pole`,
      log_found:             (time,c) => `🔎 ${time} — ${c} koht(i) saadaval!\nUuendan lehte…`,
      log_clicking:          'Klikin Vali…',
      log_booked:            '🎉 Pilet broneeritud! Lõpeta makse…',
      log_jatka_uncertain:   '⚠ Jätka klikkis aga ei kinnitanud\nJätkan otsimist…',
      log_jatka_missing:     '⚠ Jätkat ei leitud\nProovin uuesti 5s pärast…',
      log_book_failed:       '⚠ Broneerimine ebaõnnestus — jätkan otsimist…',
      log_vali_gone:         (n,s) => `⚠ Vali puudub (${n}) — koht läks?\nJätkan ${s}s pärast…`,
      log_too_many_errors:   m  => `⚠ ${m} viga järjest\nKontrolli ühendust — peatatud`,
      log_error:             (n,c,m,e) => `#${n} viga (${c}/${m}): ${e}`,
      success_title: 'Pilet broneeritud!',
    },
    en: {
      lbl_direction: 'Direction',   lbl_date: 'Date',
      lbl_time: 'Departure time',   lbl_ticket: 'Ticket',
      lbl_idcode: 'ID code',        lbl_reg: 'Car registration number',
      lbl_email: 'Email',           lbl_phone: 'Phone',
      btn_start: '&#9654;&nbsp;&nbsp;Start monitoring',
      btn_stop:  '&#9632;&nbsp;&nbsp;Stop',
      ticket_sv: 'Car', ticket_pcs: 'Pedestrian', ticket_bv: 'Freight',
      pass_taispilet: 'Full price', pass_sooduspilet: 'Discounted',
      pass_tasuta: 'Free ticket', pass_pusielanik: 'Resident discount',
      err_time: 'Select departure time', err_idcode: '11-digit ID code',
      err_email: 'Invalid email address', err_phone: 'Numbers only',
      err_reg: 'Required', err_required: 'Required',
      loading: 'Loading…', no_departures: 'No departures',
      log_setup:             'Setting up…',
      log_setup_fail:        e  => `❌ Setup failed: ${e}`,
      log_no_deps:           (f,t) => `⚠ No departures for ${f}–${t}\nCheck date and time range`,
      log_checking:          (n,t) => `#${n} [${t}] checking…`,
      log_past_date:         d  => `⚠ Date ${d} is in the past\nStop and restart for today`,
      log_no_avail:          (n,t,f,to) => `#${n} [${t}]\nNo departures in ${f}–${to}`,
      log_none_avail:        (n,t,c) => `#${n} [${t}]\nChecked ${c} departures — none available`,
      log_found:             (time,c) => `🔎 ${time} — ${c} ticket(s) available!\nRefreshing page…`,
      log_clicking:          'Clicking select…',
      log_booked:            '🎉 Ticket booked! Complete payment…',
      log_jatka_uncertain:   '⚠ Confirmed but page did not navigate\nResuming search…',
      log_jatka_missing:     '⚠ Confirm button missing\nRetrying in 5s…',
      log_book_failed:       '⚠ Booking failed — resuming search…',
      log_vali_gone:         (n,s) => `⚠ Select missing (${n}) — ticket taken?\nResuming in ${s}s…`,
      log_too_many_errors:   m  => `⚠ ${m} consecutive errors\nCheck connection — stopped`,
      log_error:             (n,c,m,e) => `#${n} error (${c}/${m}): ${e}`,
      success_title: 'Ticket booked!',
    },
  };

  const tl = key => { const v = i18n[lang][key]; return typeof v === 'function' ? v : v; };
  const tf = (key, ...args) => { const v = i18n[lang][key]; return typeof v === 'function' ? v(...args) : v; };

  // ── ticket / passenger lookup helpers (language-aware) ─────────────────────
  const ticketOpts   = () => ({ sv: tl('ticket_sv'), pcs: tl('ticket_pcs'), bv: tl('ticket_bv') });
  const passengerOpts = () => ({
    taispilet: tl('pass_taispilet'), sooduspilet: tl('pass_sooduspilet'),
    tasuta: tl('pass_tasuta'), pusielanik: tl('pass_pusielanik'),
  });

  // Passenger types for car ticket (sv) — order matches the modal UI order
  const PASSENGER_KEYS = ['taispilet', 'sooduspilet', 'tasuta', 'pusielanik'];

  // ── helpers ────────────────────────────────────────────────────────────────

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const loadCfg = () => { try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); } catch { return {}; } };
  const saveCfg = c => localStorage.setItem(STORAGE_KEY, JSON.stringify(c));
  // Per-direction time range helpers (timeFrom/timeTo are saved per direction code)
  const loadTimes = dir => { const c = loadCfg(); return { timeFrom: (c.times||{})[dir]?.from, timeTo: (c.times||{})[dir]?.to }; };
  const saveTimes = (dir, from, to) => { const c = loadCfg(); c.times = c.times || {}; c.times[dir] = { from, to }; saveCfg(c); };

  function getDirection() {
    const btn = document.querySelector('button.departure-select-toggle');
    const lbl = btn?.getAttribute('aria-label') || '';
    const map = {
      'Kuivastu suunal Virtsu': 'KV',
      'Virtsu suunal Kuivastu': 'VK',
      'Rohuküla suunal Heltermaa': 'RH',
      'Heltermaa suunal Rohuküla': 'HR',
    };
    for (const [key, code] of Object.entries(map)) {
      if (lbl.includes(key)) return code;
    }
    return new URLSearchParams(window.location.search).get('direction') || 'KV';
  }

  function getSelectedDate() {
    const fp = document.querySelector('.flatpickr-input');
    if (fp?._flatpickr?.selectedDates?.length) {
      const d = fp._flatpickr.selectedDates[0];
      return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    }
    return new Date().toISOString().split('T')[0];
  }

  // Apply a 'YYYY-MM-DD' string to the page's flatpickr. Always pass a real Date:
  // flatpickr.setDate(string) parses against the instance's configured dateFormat,
  // which praamid sets to a non-ISO format, so an ISO string silently fails to
  // apply (the picker keeps its old date). Returns true if a flatpickr was found.
  function setFlatpickrDate(dateStr) {
    const fp = document.querySelector('.flatpickr-input')?._flatpickr;
    if (!fp || !dateStr) return false;
    const [y, m, d] = dateStr.split('-').map(Number);
    fp.setDate(new Date(y, m - 1, d), true);
    return true;
  }

  function changeDirectionOnPage(code) {
    if (getDirection() === code) return;
    history.pushState({ navigationId: Date.now() }, '', `/portal/ticket/departure?direction=${code}`);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }

  // ── Audio — <video> element trick bypasses iOS hardware mute switch ─────────
  // Safari uses AVAudioSession.Category.playback for <video> (ignores mute switch)
  // but AVAudioSession.Category.ambient for Web Audio API (silenced by mute switch).
  // Key: a single <video> element .play()ed during a user gesture stays "unlocked"
  // and can be replayed freely from async callbacks — no new gesture needed.
  let unlockedVideo = null;

  function makeBeepPatternWav() {
    // Reproduce the original Web Audio API sound exactly:
    // 880 Hz, gain 0.4 → 0.001 exponential decay over 0.4s, 5 beeps at 0/0.55/1.1/1.65/2.2s
    const freq = 880, sr = 11025;
    const beepStarts = [0, 0.55, 1.1, 1.65, 2.2];
    const beepDur = 0.45, totalDur = 2.65;
    const totalN = Math.ceil(sr * totalDur);
    const ab = new ArrayBuffer(44 + totalN);
    const dv = new DataView(ab);
    const ws = (o, x) => { for (let i = 0; i < x.length; i++) dv.setUint8(o + i, x.charCodeAt(i)); };
    ws(0, 'RIFF'); dv.setUint32(4, 36 + totalN, true);
    ws(8, 'WAVE'); ws(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, sr, true); dv.setUint32(28, sr, true);
    dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
    ws(36, 'data'); dv.setUint32(40, totalN, true);
    for (let i = 0; i < totalN; i++) dv.setUint8(44 + i, 128); // silence baseline
    beepStarts.forEach(startSec => {
      const s0 = Math.floor(sr * startSec);
      const beepN = Math.floor(sr * beepDur);
      for (let i = 0; i < beepN; i++) {
        const t = i / sr;
        // exponentialRampToValueAtTime(0.001, +0.4) from 0.4 — same curve as original
        const gain = 0.4 * Math.exp(Math.log(0.001 / 0.4) * Math.min(t, 0.4) / 0.4);
        dv.setUint8(44 + s0 + i, Math.round((Math.sin(2 * Math.PI * freq * t) * gain + 1) * 127.5));
      }
    });
    const bytes = new Uint8Array(ab);
    let str = ''; for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
    return 'data:audio/wav;base64,' + btoa(str);
  }

  function unlockAudio() {
    if (unlockedVideo) return;
    try {
      const wavUrl = makeBeepPatternWav();
      const v = document.createElement('video');
      v.src = wavUrl;
      v.setAttribute('playsinline', '');
      v.setAttribute('webkit-playsinline', '');
      v.muted = true; // guaranteed silent primer — just unlocks the element
      v.style.cssText = 'position:absolute;width:1px;height:1px;top:-9999px;left:-9999px';
      document.body.appendChild(v);
      v.play().catch(() => {});
      unlockedVideo = v;
    } catch (_) {}
  }

  let beepTimer = null;

  function playBeepPattern() {
    if (!unlockedVideo) return;
    try {
      unlockedVideo.muted = false;
      unlockedVideo.volume = 1;
      unlockedVideo.currentTime = 0;
      unlockedVideo.play().catch(() => {});
    } catch (_) {}
  }

  function beep() {
    playBeepPattern();
    beepTimer = setInterval(playBeepPattern, 4000);
    const stop = () => {
      clearInterval(beepTimer);
      beepTimer = null;
      try { unlockedVideo.pause(); } catch (_) {}
      ['click', 'touchstart', 'keydown'].forEach(e => document.removeEventListener(e, stop));
    };
    ['click', 'touchstart', 'keydown'].forEach(e => document.addEventListener(e, stop, { once: true }));
  }

  // Set value on an Angular-controlled input and trigger change detection
  function setNativeValue(el, value) {
    if (!el) return;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, String(value));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  // ── API ────────────────────────────────────────────────────────────────────

  async function fetchEvents(dir, date) {
    const url = `https://www.praamid.ee/online/events?direction=${dir}&departure-date=${date}&time-shift=0`;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return (await r.json()).items || [];
      } catch (e) {
        if (attempt === 2) throw e;
        await sleep(1500 * (attempt + 1));
      }
    }
  }

  // Returns { time, count, sv, pcs, bv, checked } when available found,
  // { time: null, count: 0, checked } when range checked but none available,
  // or null when no departures exist in range.
  async function findAvailableInRange(dir, date, fromTime, toTime, ticket) {
    const items = await fetchEvents(dir, date);
    let checked = 0;
    const departures = [];
    for (const item of items) {
      const dep = item.dtstart.split('T')[1].slice(0, 5);
      if (dep >= fromTime && dep <= toTime) {
        checked++;
        const c = item.capacities || {};
        const count = c[ticket] || 0;
        departures.push({ time: dep, tickets: count });
        if (count > 0) {
          return { time: dep, count, sv: c.sv||0, pcs: c.pcs||0, bv: c.bv||0, checked, departures };
        }
      }
    }
    return checked > 0 ? { time: null, count: 0, checked, departures } : null;
  }

  // ── booking form helpers ───────────────────────────────────────────────────

  // Set passenger type counters in the booking modal.
  // The modal has 4 rows (Täispilet, Sooduspilet, Tasuta pilet, Püsielaniku sooduspilet)
  // each with a minus and plus button (img alt="Vähenda/Suurenda kogust").
  async function setPassengerType(typeKey) {
    const targetIdx = PASSENGER_KEYS.indexOf(typeKey);
    if (targetIdx === -1) return;

    const plusBtns = [...document.querySelectorAll('button')].filter(b =>
      b.querySelector('img[alt="Suurenda kogust"]')
    );
    const minusBtns = [...document.querySelectorAll('button')].filter(b =>
      b.querySelector('img[alt="Vähenda kogust"]')
    );

    for (let i = 0; i < plusBtns.length && i < PASSENGER_KEYS.length; i++) {
      // Count is the element immediately after the minus button in the DOM
      const countEl = minusBtns[i]?.nextElementSibling;
      const count = parseInt(countEl?.textContent?.trim() || '0');

      if (i === targetIdx) {
        if (count === 0) { plusBtns[i].click(); await sleep(100); }
      } else if (count > 0) {
        for (let j = 0; j < count; j++) { minusBtns[i].click(); await sleep(100); }
      }
    }
  }

  async function fillBookingForm(cfg) {
    // Wait for counter buttons to appear (replaces fixed delay)
    const formDeadline = Date.now() + 4000;
    while (Date.now() < formDeadline) {
      if (document.querySelector('img[alt="Suurenda kogust"]')) break;
      await sleep(80);
    }

    // Select "Reisin sõidukiga" mode (car)
    const vehicleBtn = [...document.querySelectorAll('button')].find(b =>
      b.textContent.trim().includes('Reisin sõidukiga')
    );
    if (vehicleBtn) vehicleBtn.click();

    // Set passenger type counters
    if (cfg.passengerType) await setPassengerType(cfg.passengerType);

    // Fill isikukood for püsielanik — wait for Angular to auto-populate it
    if (cfg.passengerType === 'pusielanik') {
      const idDeadline = Date.now() + 3000;
      let field = null;
      while (Date.now() < idDeadline) {
        field = document.getElementById('resident-0-id');
        if (field && field.value.trim().length > 0) break;
        await sleep(80);
      }
      if (field && cfg.isikukood) setNativeValue(field, cfg.isikukood);
    }

    if (cfg.regNr) setNativeValue(document.getElementById('vehicleNr'), cfg.regNr);
    if (cfg.email) setNativeValue(document.getElementById('email'), cfg.email);
    if (cfg.phone) setNativeValue(document.getElementById('mobile'), cfg.phone);
  }

  // ── page state ────────────────────────────────────────────────────────────

  // Verifies the page is on the correct direction + date and corrects any drift.
  // Called before every booking attempt and periodically during monitoring.
  async function ensurePageState(dir, date) {
    // Navigate if off the departure page, or if the URL direction param doesn't match.
    // The URL param check catches the bare /portal/ticket/departure case where
    // getDirection() would silently fall back to 'KV' even with nothing loaded.
    const urlDir = new URLSearchParams(location.search).get('direction');
    if (!location.pathname.includes('/portal/ticket/departure') || urlDir !== dir) {
      history.pushState({ navigationId: Date.now() }, '', `/portal/ticket/departure?direction=${dir}`);
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
      await sleep(2500);
    }

    // Correct direction if Angular reset it
    if (getDirection() !== dir) {
      changeDirectionOnPage(dir);
      const dl = Date.now() + 3000;
      while (Date.now() < dl && getDirection() !== dir) await sleep(200);
    }

    // Correct date if flatpickr was reset
    if (getSelectedDate() !== date) {
      if (setFlatpickrDate(date)) await sleep(400);
    }
  }

  // ── page refresh ──────────────────────────────────────────────────────────

  // Clicks the page's own "Värskenda" button to sync Angular's departure list
  // with the live API before we click Vali — avoids the stale-state race condition.
  async function refreshDeparturePage(dir, date) {
    // Guarantee we're on the right page with the right direction + date first
    await ensurePageState(dir, date);

    const btn = document.querySelector('button.sticky-button');
    if (!btn) return;
    btn.click();
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      await sleep(100);
      if (document.querySelector('button[aria-label*="kell"]')) break;
    }
    await sleep(300);
  }

  // ── verifyBookingNavigation ────────────────────────────────────────────────

  async function verifyBookingNavigation() {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      await sleep(300);
      if (!location.pathname.includes('/portal/ticket/departure')) return true;
    }
    return false;
  }

  // ── launchConfetti ─────────────────────────────────────────────────────────

  function renderChips(departures) {
    const el = document.getElementById('pm-chips');
    if (!el) return;
    if (!departures || !departures.length) {
      el.innerHTML = `<span style="font-size:11px;opacity:.35;padding:4px">${lang === 'et' ? 'Väljumisi pole' : 'No departures'}</span>`;
      return;
    }
    el.style.opacity = '1';
    el.innerHTML = departures.map(d => {
      const has = d.tickets > 0;
      return `<span style="display:inline-flex;align-items:center;gap:5px;background:${has ? 'rgba(46,204,113,.13)' : '#132d5e'};border:1px solid ${has ? 'rgba(46,204,113,.35)' : 'transparent'};border-radius:6px;padding:5px 9px;font-size:12px;color:${has ? '#2ecc71' : 'rgba(255,255,255,.6)'}">
        <span style="width:5px;height:5px;border-radius:50%;background:${has ? '#2ecc71' : '#2a4a7a'};flex-shrink:0"></span>
        ${d.time}${has ? `<span style="font-size:10px;opacity:.7">&thinsp;(${d.tickets})</span>` : ''}
      </span>`;
    }).join('');
  }

  function openTip() {
    window.open('https://buy.stripe.com/dRm7sN1rY4OudlUg6v3Ru00', '_blank', 'noopener');
  }

  function launchConfetti() {
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:2147483647;pointer-events:none';
    document.body.appendChild(canvas);
    const W = canvas.width = window.innerWidth;
    const H = canvas.height = window.innerHeight;
    const ctx = canvas.getContext('2d');
    const COLORS = ['#f94144','#f3722c','#f8961e','#f9c74f','#90be6d','#43aa8b','#577590','#a855f7','#ec4899'];

    // Burst from bottom-left and bottom-right corners, shooting upward
    const makeParticle = (fromRight) => {
      // θ = angle above horizontal, 25°–85° → all go upward
      const theta = (Math.PI / 180) * (25 + Math.random() * 60);
      const speed = 12 + Math.random() * 14;
      return {
        x: fromRight ? W : 0,
        y: H,
        w: 7 + Math.random() * 7,
        h: 4 + Math.random() * 4,
        color: COLORS[Math.floor(Math.random() * COLORS.length)],
        vx: (fromRight ? -1 : 1) * Math.cos(theta) * speed,
        vy: -Math.sin(theta) * speed,   // negative = upward in canvas
        rot: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 0.25,
      };
    };

    const particles = [
      ...Array.from({ length: 70 }, () => makeParticle(false)),
      ...Array.from({ length: 70 }, () => makeParticle(true)),
    ];

    const start = Date.now();
    function frame() {
      const elapsed = Date.now() - start;
      ctx.clearRect(0, 0, W, H);
      const alpha = elapsed > 2400 ? Math.max(0, 1 - (elapsed - 2400) / 1400) : 1;
      ctx.globalAlpha = alpha;
      particles.forEach(p => {
        p.x += p.vx; p.y += p.vy; p.vy += 0.18; p.rot += p.spin;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      });
      if (elapsed < 3800) requestAnimationFrame(frame);
      else canvas.remove();
    }
    requestAnimationFrame(frame);
  }

  // ── book ───────────────────────────────────────────────────────────────────

  async function book(time, cfg) {
    log(`Clicking Vali for ${time}\u2026`, '#7fb3ff');
    // Poll up to 5s for the specific departure's Vali button — page may still be rendering
    const valiDeadline = Date.now() + 5000;
    let valiBtn = null;
    while (Date.now() < valiDeadline) {
      const btns = [...document.querySelectorAll('button')]
        .filter(b => (b.getAttribute('aria-label') || '').includes(`kell ${time}`));
      if (btns.length) { valiBtn = btns[btns.length - 1]; break; }
      await sleep(300);
    }
    if (!valiBtn) return { vali: false, jatka: false };

    const isJatka = b => /^J\u00e4tka$/.test(b.textContent.trim());

    // Click Vali with retry on Angular init race
    let modalOpened = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) { log(`Vali retry ${attempt}\u2026`, '#7fb3ff'); await sleep(2000); }
      valiBtn.scrollIntoView({ block: 'center' });
      valiBtn.click();
      await sleep(1000);
      if ([...document.querySelectorAll('button')].some(isJatka)) { modalOpened = true; break; }
    }
    if (!modalOpened) return { vali: true, jatka: false };

    log(`Vali \u2713 — filling form\u2026`, '#7fb3ff');
    await fillBookingForm(cfg);
    log(`Waiting for J\u00e4tka\u2026`, '#7fb3ff');

    const deadline = Date.now() + 15000;
    let jatkaBtn = null;
    while (Date.now() < deadline) {
      jatkaBtn = [...document.querySelectorAll('button')].find(b => isJatka(b) && !b.disabled);
      if (jatkaBtn) break;
      if (Date.now() > deadline - 7000) {
        jatkaBtn = [...document.querySelectorAll('button')].find(isJatka);
        if (jatkaBtn) { log('J\u00e4tka (disabled fallback)'); break; }
      }
      await sleep(300);
    }
    if (!jatkaBtn) return { vali: true, jatka: false };

    jatkaBtn.scrollIntoView({ block: 'center' });
    await sleep(150);
    jatkaBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    jatkaBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    jatkaBtn.click();

    // Verify the page actually navigated away from departure (= booking confirmed)
    const confirmed = await verifyBookingNavigation();
    return { vali: true, jatka: true, confirmed };
  }

  // Polls until the page leaves /portal/ticket/departure (checkout page loaded)
  // or until timeout. Returns true if navigation happened.
  async function verifyBookingNavigation() {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      await sleep(300);
      if (!location.pathname.includes('/portal/ticket/departure')) return true;
    }
    return false;
  }

  // ── CSS helpers ────────────────────────────────────────────────────────────

  const baseInput = 'width:100%;box-sizing:border-box;background:#1a3a6b;border:1px solid #2a5298;color:#fff;border-radius:5px;padding:5px 8px;font-size:12px;outline:none;font-family:inherit;';

  const mkLabel = (text, errId) => `<div style="font-size:10px;margin:5px 0 2px;text-transform:uppercase;letter-spacing:.5px;display:flex;gap:5px;align-items:baseline"><span style="opacity:.6">${text}</span>${errId ? `<span id="${errId}" style="color:#ff6b6b;font-size:10px;text-transform:none;letter-spacing:0;font-style:italic"></span>` : ''}</div>`;

  const fieldError = (inputId, msg) => {
    const el = document.getElementById(inputId);
    if (el) el.style.borderColor = '#e74c3c';
    const err = document.getElementById(inputId + '-err');
    if (err) err.textContent = msg;
  };
  const clearFieldError = (inputId) => {
    const el = document.getElementById(inputId);
    if (el) el.style.borderColor = '#2a5298';
    const err = document.getElementById(inputId + '-err');
    if (err) err.textContent = '';
  };

  // ── date helpers ──────────────────────────────────────────────────────────

  // On load, if the landing page saved a date in localStorage, wait for
  // flatpickr to initialise then apply it.
  async function initDateFromStorage() {
    const pmDate = localStorage.getItem('pm-date');
    if (!pmDate) return;
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (setFlatpickrDate(pmDate)) return;
      await sleep(150);
    }
  }

  // Shift the flatpickr date by delta days and refresh the departure list.
  function shiftDate(delta) {
    const fp = document.querySelector('.flatpickr-input')?._flatpickr;
    if (!fp) return;
    const base = fp.selectedDates[0] || new Date();
    const next = new Date(base);
    next.setDate(next.getDate() + delta);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    if (next < today) return; // never go before today
    fp.setDate(next, true);
    const inp = document.getElementById('pm-date-input');
    if (inp) inp.value = getSelectedDate();
  }

  // ── UI build ───────────────────────────────────────────────────────────────

  function buildUI() {
    const cfg = loadCfg();

    const contactFields = `
      ${mkLabel(tl('lbl_reg'), 'pm-reg-err')}
      <input id="pm-reg" type="text" placeholder="123ABC" value="${cfg.regNr || ''}" style="${baseInput}" />
      ${mkLabel(tl('lbl_email'), 'pm-email-err')}
      <input id="pm-email" type="email" placeholder="email@example.com" value="${cfg.email || ''}" style="${baseInput}" />
      ${mkLabel(tl('lbl_phone'), 'pm-phone-err')}
      <input id="pm-phone" type="tel" placeholder="+37255512345" value="${cfg.phone || ''}" style="${baseInput}" />
    `;

    const w = document.createElement('div');
    w.id = 'pm-widget';
    w.style.cssText = 'position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:99999;background:#0a1f45;color:#fff;font:13px/1.5 system-ui,sans-serif;overflow-y:auto;';

    w.innerHTML = `
      <style>
        #pm-date-input{position:relative}
        #pm-date-input::-webkit-calendar-picker-indicator{opacity:0;position:absolute;top:0;left:0;width:100%;height:100%;cursor:pointer}
        @keyframes pm-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-10px)}}
        @keyframes pm-wave{0%,100%{transform:scaleY(.1);opacity:.15}50%{transform:scaleY(1);opacity:1}}
      </style>
      <div style="max-width:460px;margin:0 auto;padding:8px 16px 12px;min-height:100vh;box-sizing:border-box">

        <div id="pm-cfg">

          <div style="display:flex;justify-content:space-between;align-items:baseline;margin:4px 0 2px">
            <span style="font-size:10px;text-transform:uppercase;letter-spacing:.5px;opacity:.6">${tl('lbl_direction')}</span>
            <div style="display:flex;gap:3px">
              <button id="pm-lang-et" style="background:${lang==='et'?'#2a5298':'#132d5e'};border:1px solid #2a5298;color:#fff;border-radius:4px;padding:1px 5px;cursor:pointer;font-size:9px;font-family:inherit;line-height:1.5">ET</button>
              <button id="pm-lang-en" style="background:${lang==='en'?'#2a5298':'#132d5e'};border:1px solid #2a5298;color:#fff;border-radius:4px;padding:1px 5px;cursor:pointer;font-size:9px;font-family:inherit;line-height:1.5">EN</button>
            </div>
          </div>
          <div id="pm-directions">
            ${DIRECTIONS.map(d => `
              <button data-dir="${d.code}"
                style="width:100%;display:flex;align-items:center;background:#132d5e;border:1px solid transparent;border-radius:8px;color:#fff;padding:7px 12px;cursor:pointer;margin-bottom:4px;font-family:inherit">
                <span style="flex:1;text-align:left">
                  <span style="display:block;font-size:13px;font-weight:700">${d.from}</span>
                  <span style="display:block;font-size:11px;opacity:.5">${d.fromSub}</span>
                </span>
                <span style="opacity:.3;font-size:16px;flex-shrink:0;margin:0 8px">\u2192</span>
                <span style="flex:1;text-align:right">
                  <span style="display:block;font-size:13px;font-weight:700">${d.to}</span>
                  <span style="display:block;font-size:11px;opacity:.5">${d.toSub}</span>
                </span>
              </button>`).join('')}
          </div>

          ${mkLabel(tl('lbl_date'))}
          <div style="display:flex;gap:4px;align-items:center">
            <button id="pm-prev-day"
              style="background:#132d5e;border:1px solid #2a5298;color:#7fb3ff;border-radius:6px;padding:7px 11px;cursor:pointer;font-size:13px;flex-shrink:0">&#9664;</button>
            <input type="date" id="pm-date-input"
              style="flex:1;${baseInput}padding:6px 8px;font-size:13px;cursor:pointer;text-align:center" />
            <button id="pm-next-day"
              style="background:#132d5e;border:1px solid #2a5298;color:#7fb3ff;border-radius:6px;padding:7px 11px;cursor:pointer;font-size:13px;flex-shrink:0">&#9654;</button>
          </div>

          ${mkLabel(tl('lbl_time'), 'pm-time-err')}
          <div style="display:flex;gap:4px;align-items:center">
            <select id="pm-time-from" style="${baseInput}flex:1">
              <option value="">—</option>
            </select>
            <span style="opacity:.5;font-size:11px;flex-shrink:0">–</span>
            <select id="pm-time-to" style="${baseInput}flex:1">
              <option value="">—</option>
            </select>
            <button id="pm-refresh" title="Refresh"
              style="background:#132d5e;border:1px solid #2a5298;color:#7fb3ff;border-radius:6px;padding:6px 9px;cursor:pointer;font-size:14px;flex-shrink:0">&#8635;</button>
          </div>

          ${mkLabel(tl('lbl_ticket'))}
          <select id="pm-passenger" style="${baseInput}">
            ${PASSENGER_KEYS.map(k =>
              `<option value="${k}"${k === (cfg.passengerType || 'taispilet') ? ' selected' : ''}>${passengerOpts()[k]}</option>`
            ).join('')}
          </select>

          <div id="pm-isikukood-wrap" style="display:${cfg.passengerType === 'pusielanik' ? '' : 'none'}">
            ${mkLabel(tl('lbl_idcode'), 'pm-isikukood-err')}
            <input id="pm-isikukood" type="text" placeholder="01234567890" maxlength="11"
              value="${cfg.isikukood || ''}" style="${baseInput}" />
          </div>

          ${contactFields}

          <button id="pm-start"
            style="width:100%;margin-top:10px;padding:12px;background:#2ecc71;border:none;border-radius:8px;color:#fff;font:bold 15px system-ui;cursor:pointer;letter-spacing:.3px">
            ${tl('btn_start')}
          </button>
        </div>

        <div id="pm-status" style="display:none;padding-top:12px;text-align:center">
          <div id="pm-info" style="font-size:13px;font-weight:600;margin-bottom:3px"></div>
          <div id="pm-scan" style="font-size:11px;opacity:.38;margin-bottom:18px">—</div>

          <div style="display:flex;justify-content:center;align-items:flex-end;gap:3px;height:36px;margin-bottom:20px;filter:drop-shadow(0 0 5px rgba(90,160,255,.5))">
            <span style="display:inline-block;width:4px;height:18px;background:#3a7bc8;border-radius:3px;transform-origin:50% 100%;animation:pm-wave 1.8s 0s ease-in-out infinite"></span>
            <span style="display:inline-block;width:4px;height:22px;background:#4589d4;border-radius:3px;transform-origin:50% 100%;animation:pm-wave 1.8s .18s ease-in-out infinite"></span>
            <span style="display:inline-block;width:4px;height:28px;background:#5097e0;border-radius:3px;transform-origin:50% 100%;animation:pm-wave 1.8s .36s ease-in-out infinite"></span>
            <span style="display:inline-block;width:4px;height:34px;background:#5ba5f5;border-radius:3px;transform-origin:50% 100%;animation:pm-wave 1.8s .54s ease-in-out infinite"></span>
            <span style="display:inline-block;width:5px;height:36px;background:#70b5ff;border-radius:3px;transform-origin:50% 100%;animation:pm-wave 1.8s .72s ease-in-out infinite"></span>
            <span style="display:inline-block;width:4px;height:34px;background:#5ba5f5;border-radius:3px;transform-origin:50% 100%;animation:pm-wave 1.8s .90s ease-in-out infinite"></span>
            <span style="display:inline-block;width:4px;height:28px;background:#5097e0;border-radius:3px;transform-origin:50% 100%;animation:pm-wave 1.8s 1.08s ease-in-out infinite"></span>
            <span style="display:inline-block;width:4px;height:22px;background:#4589d4;border-radius:3px;transform-origin:50% 100%;animation:pm-wave 1.8s 1.26s ease-in-out infinite"></span>
            <span style="display:inline-block;width:4px;height:18px;background:#3a7bc8;border-radius:3px;transform-origin:50% 100%;animation:pm-wave 1.8s 1.44s ease-in-out infinite"></span>
          </div>

          <div id="pm-chips" style="background:#0b2350;border-radius:10px;padding:10px 8px;min-height:44px;margin-bottom:8px;display:flex;flex-wrap:wrap;gap:4px;justify-content:center;align-content:flex-start;transition:opacity .2s"></div>
          <div id="pm-log" style="font-size:12px;color:#7fb3ff;opacity:.6;min-height:18px;margin-bottom:14px;line-height:1.5"></div>
          <button id="pm-stop"
            style="width:100%;padding:12px;background:#e74c3c;border:none;border-radius:8px;color:#fff;font:bold 15px system-ui;cursor:pointer">
            ${tl('btn_stop')}
          </button>
        </div>

      </div>
    `;

    document.body.appendChild(w);
    document.getElementById('pm-cover')?.remove();
    document.getElementById('pm-flash-cover')?.remove();

    // Lock body scroll while overlay is covering the page (important for iOS)
    // top/left/right are required on iOS — position:fixed alone doesn't fully prevent scroll
    document.documentElement.style.overflow = 'hidden';
    document.documentElement.style.background = '#0a1f45';
    document.body.style.overflow = 'hidden';
    document.body.style.position = 'fixed';
    document.body.style.top = '0';
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';
    document.body.style.background = '#0a1f45';

    // Language toggle
    ['et', 'en'].forEach(l => {
      document.getElementById(`pm-lang-${l}`)?.addEventListener('click', () => {
        lang = l;
        localStorage.setItem(LANG_KEY, l);
        document.getElementById('pm-widget')?.remove();
        document.documentElement.style.overflow = '';
        document.body.style.overflow = '';
        document.body.style.position = '';
        document.body.style.top = '';
        document.body.style.left = '';
        document.body.style.right = '';
        document.body.style.width = '';
        buildUI();
      });
    });

    // Show/hide isikukood field
    document.getElementById('pm-passenger').addEventListener('change', e => {
      document.getElementById('pm-isikukood-wrap').style.display =
        e.target.value === 'pusielanik' ? '' : 'none';
    });

    // Populate from/to dropdowns
    async function refresh() {
      const dir = getDirection();
      const date = getSelectedDate();
      const fromSel = document.getElementById('pm-time-from');
      const toSel = document.getElementById('pm-time-to');
      fromSel.innerHTML = `<option>${tl('loading')}</option>`;
      toSel.innerHTML = `<option>${tl('loading')}</option>`;
      try {
        const items = await fetchEvents(dir, date);
        fromSel.innerHTML = '';
        toSel.innerHTML = '';
        if (!items.length) {
          fromSel.innerHTML = `<option value="">${tl('no_departures')}</option>`;
          toSel.innerHTML = `<option value="">${tl('no_departures')}</option>`;
          return;
        }
        items.forEach(item => {
          const dep = item.dtstart.split('T')[1].slice(0, 5);
          const o1 = document.createElement('option');
          o1.value = dep; o1.textContent = dep; fromSel.appendChild(o1);
          const o2 = document.createElement('option');
          o2.value = dep; o2.textContent = dep; toSel.appendChild(o2);
        });
        const savedTimes = loadTimes(dir);
        const hasFrom = savedTimes.timeFrom && [...fromSel.options].some(o => o.value === savedTimes.timeFrom);
        fromSel.value = hasFrom ? savedTimes.timeFrom : fromSel.options[0]?.value || '';
        const hasTo = savedTimes.timeTo && [...toSel.options].some(o => o.value === savedTimes.timeTo);
        toSel.value = hasTo ? savedTimes.timeTo : toSel.options[toSel.options.length - 1]?.value || '';
      } catch (e) {
        fromSel.innerHTML = `<option value="">Error: ${e.message}</option>`;
        toSel.innerHTML = '<option value="">Error</option>';
      }
    }

    document.getElementById('pm-refresh').addEventListener('click', refresh);

    // Direction rows — highlight active, change via page's own selector (no reload)
    const dirBtns = [...document.querySelectorAll('#pm-directions button[data-dir]')];

    function highlightDir(code) {
      dirBtns.forEach(b => {
        const active = b.dataset.dir === code;
        b.style.borderColor = active ? '#2ecc71' : 'transparent';
        b.style.background = active ? '#163a22' : '#132d5e';
      });
    }

    highlightDir(getDirection());
    dirBtns.forEach(b => b.addEventListener('click', () => changeDirectionOnPage(b.dataset.dir)));

    // Date display + prev/next buttons
    const dateInput = document.getElementById('pm-date-input');
    const today = new Date().toISOString().split('T')[0];
    dateInput.min = today;

    const prevBtn = document.getElementById('pm-prev-day');
    const updateDateDisplay = () => {
      dateInput.value = getSelectedDate();
      // Disable ◀ when already on today
      const isToday = getSelectedDate() <= today;
      prevBtn.disabled = isToday;
      prevBtn.style.opacity = isToday ? '.3' : '1';
      prevBtn.style.cursor = isToday ? 'default' : 'pointer';
    };
    updateDateDisplay();

    dateInput.addEventListener('change', () => {
      let val = dateInput.value;
      if (val < today) { val = today; dateInput.value = today; }
      setFlatpickrDate(val);
      updateDateDisplay();
      refresh();
    });

    document.getElementById('pm-prev-day').addEventListener('click', () => {
      shiftDate(-1); updateDateDisplay(); refresh();
    });
    document.getElementById('pm-next-day').addEventListener('click', () => {
      shiftDate(+1); updateDateDisplay(); refresh();
    });

    // Auto-refresh departure list when page direction/date changes
    let lastDir = getDirection();
    let lastDate = getSelectedDate();
    setInterval(() => {
      const dir = getDirection();
      const date = getSelectedDate();
      if (dir !== lastDir || date !== lastDate) {
        lastDir = dir; lastDate = date;
        highlightDir(dir);
        updateDateDisplay();
        refresh();
      }
    }, 1000);

    // Apply date from URL param (set by landing page), then load departures
    initDateFromStorage().then(() => { updateDateDisplay(); refresh(); });

    // Clear field errors on input
    document.getElementById('pm-reg')?.addEventListener('input', () => clearFieldError('pm-reg'));
    document.getElementById('pm-email')?.addEventListener('input', () => clearFieldError('pm-email'));
    document.getElementById('pm-phone')?.addEventListener('input', () => clearFieldError('pm-phone'));
    document.getElementById('pm-isikukood')?.addEventListener('input', () => clearFieldError('pm-isikukood'));
    document.getElementById('pm-time-from')?.addEventListener('change', () => clearFieldError('pm-time'));
    document.getElementById('pm-time-to')?.addEventListener('change', () => clearFieldError('pm-time'));

    // Start
    document.getElementById('pm-start').addEventListener('click', () => {
      unlockAudio(); // prime AudioContext during user gesture → bypasses iOS silent mode
      const timeFrom = document.getElementById('pm-time-from').value;
      const timeTo = document.getElementById('pm-time-to').value;
      const ticket = 'sv';
      const passengerType = document.getElementById('pm-passenger').value;
      const isikukood = (document.getElementById('pm-isikukood')?.value || '').trim();
      const interval = 30;
      const regNr = (document.getElementById('pm-reg')?.value || '').trim();
      const email = (document.getElementById('pm-email')?.value || '').trim();
      const phone = (document.getElementById('pm-phone')?.value || '').trim();

      // Clear previous errors
      ['pm-time', 'pm-isikukood', 'pm-reg', 'pm-email', 'pm-phone'].forEach(id => clearFieldError(id));

      let hasError = false;
      if (!timeFrom || !timeTo) {
        fieldError('pm-time', tl('err_time'));
        hasError = true;
      }
      if (passengerType === 'pusielanik' && !/^\d{11}$/.test(isikukood)) {
        fieldError('pm-isikukood', tl('err_idcode'));
        hasError = true;
      }
      if (!regNr) {
        fieldError('pm-reg', tl('err_reg'));
        hasError = true;
      }
      if (!email) {
        fieldError('pm-email', tl('err_required'));
        hasError = true;
      } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        fieldError('pm-email', tl('err_email'));
        hasError = true;
      }
      if (!phone) {
        fieldError('pm-phone', tl('err_required'));
        hasError = true;
      } else if (!/^[\d\s+\-()]+$/.test(phone)) {
        fieldError('pm-phone', tl('err_phone'));
        hasError = true;
      }
      if (hasError) return;

      const dir = getDirection();
      const date = getSelectedDate();
      saveCfg({ ticket, passengerType, isikukood, regNr, email, phone, interval });
      saveTimes(dir, timeFrom, timeTo);

      // Arm the server-side watcher (polls + books on the server, so this tab
      // need not stay open) and hand off to its watch page.
      document.getElementById('pm-cfg').style.display = 'none';
      document.getElementById('pm-status').style.display = '';
      document.getElementById('pm-info').textContent = `${dir} \u00b7 ${date} \u00b7 ${timeFrom}\u2013${timeTo}`;
      log(lang === 'et' ? 'K\u00e4ivitan serveris\u2026' : 'Starting on server\u2026');

      const restoreCfg = () => {
        document.getElementById('pm-cfg').style.display = '';
        document.getElementById('pm-status').style.display = 'none';
      };

      fetch('/__arm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ direction: dir, date, timeFrom, timeTo, email, phone, reg: regNr, passengerType, isikukood }),
      })
        .then(r => r.json())
        .then(j => {
          if (j && j.ok && j.watchUrl) window.location.href = j.watchUrl;
          else { log((lang === 'et' ? 'Viga: ' : 'Error: ') + ((j && j.error) || 'arm failed'), '#e74c3c'); restoreCfg(); }
        })
        .catch(e => { log((lang === 'et' ? '\u00dchenduse viga: ' : 'Connection error: ') + e.message, '#e74c3c'); restoreCfg(); });
    });
  }

  // ── wake lock ─────────────────────────────────────────────────────────────

  let wakeLock = null;

  async function acquireWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (_) {}
  }

  function releaseWakeLock() {
    if (wakeLock) { wakeLock.release(); wakeLock = null; }
  }

  // ── monitor loop ───────────────────────────────────────────────────────────

  let timer = null;
  let n = 0;

  function log(msg, color = '#e8f0fe') {
    const el = document.getElementById('pm-log');
    if (el) { el.style.color = color; el.textContent = msg; }
  }

  async function startLoop(dir, date, fromTime, toTime, ticket, bookCfg, intervalSec) {
    let consecutiveErrors = 0;
    const MAX_ERRORS = 5;
    let consecutiveValiMiss = 0;

    // ── Pre-flight: set page to correct direction + date, load departures ─────
    log(tl('log_setup'));
    try {
      await ensurePageState(dir, date);
      await refreshDeparturePage(dir, date);
    } catch (e) {
      log(tf('log_setup_fail', e.message), '#e74c3c');
      return;
    }

    // Confirm at least one departure in the requested time range is visible on page
    const inRange = () => [...document.querySelectorAll('button[aria-label*="kell "]')]
      .some(b => {
        const m = b.getAttribute('aria-label').match(/kell (\d{2}:\d{2})/);
        return m && m[1] >= fromTime && m[1] <= toTime;
      });

    if (!inRange()) {
      log(tf('log_no_deps', fromTime, toTime), '#f39c12');
      // Show config panel again so user can adjust
      document.getElementById('pm-cfg').style.display = '';
      document.getElementById('pm-status').style.display = 'none';
      return;
    }

    const tick = async () => {
      n++;
      const t = new Date().toLocaleTimeString('et-EE',
        { hour: '2-digit', minute: '2-digit', second: '2-digit' });

      // ── Widget persistence: rebuild if Angular removed it from DOM ─────────
      if (!document.getElementById('pm-widget')) {
        clearInterval(timer);
        buildUI();
        return;
      }

      // ── Midnight rollover: warn if monitoring date is now in the past ──────
      const today = new Date().toISOString().split('T')[0];
      if (date < today) {
        log(tf('log_past_date', date), '#f39c12');
        return;
      }

      // Dim chips while fetching to signal activity
      const chipsEl = document.getElementById('pm-chips');
      if (chipsEl) chipsEl.style.opacity = '0.4';
      log(lang === 'et' ? 'Kontrollin…' : 'Checking…');
      const scanEl = document.getElementById('pm-scan');
      if (scanEl) scanEl.textContent = `${lang === 'et' ? 'Kontroll' : 'Scan'} #${n} · ${t}`;

      // ── Lightweight page state check every tick (no-op when correct) ───────
      try { await ensurePageState(dir, date); } catch (_) {}

      let result;
      try {
        result = await findAvailableInRange(dir, date, fromTime, toTime, ticket);
        consecutiveErrors = 0;
      } catch (e) {
        consecutiveErrors++;
        if (chipsEl) chipsEl.style.opacity = '1';
        if (consecutiveErrors >= MAX_ERRORS) {
          log(tf('log_too_many_errors', MAX_ERRORS), '#e74c3c');
          clearInterval(timer);
          running = false;
          return;
        }
        log(tf('log_error', n, consecutiveErrors, MAX_ERRORS, e.message), '#e74c3c');
        return;
      }

      if (result) renderChips(result.departures);
      else if (chipsEl) chipsEl.style.opacity = '1';

      if (!result) {
        log(lang === 'et' ? 'Valitud vahemikus väljumisi pole' : 'No departures in selected range', '#f39c12');
        return;
      }
      if (result.count === 0) {
        log(lang === 'et' ? `${result.checked} väljumist kontrollitud — kohti pole` : `${result.checked} departure${result.checked !== 1 ? 's' : ''} checked — all full`);
        return;
      }

      clearInterval(timer);
      log(tf('log_found', result.time, result.count), '#2ecc71');

      await refreshDeparturePage(dir, date);
      log(tl('log_clicking'), '#2ecc71');
      const { vali, jatka, confirmed } = await book(result.time, bookCfg);

      if (jatka && confirmed) {
        consecutiveValiMiss = 0;
        running = false;
        releaseWakeLock();
        beep();
        launchConfetti();
        log(tl('log_booked'), '#2ecc71');
        setTimeout(() => {
          const w = document.getElementById('pm-widget');
          if (!w) return;
          // Restore body scroll so user can interact with the payment page
          document.body.style.position = '';
          document.body.style.top = '';
          document.body.style.left = '';
          document.body.style.right = '';
          document.body.style.overflow = '';
          document.documentElement.style.overflow = '';
          document.body.style.width = '';
          w.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:99999;background:#0d2a50;color:#fff;font:13px/1.5 system-ui,sans-serif;box-shadow:0 -2px 20px rgba(0,0,0,.5);';
          w.innerHTML = `<div style="max-width:460px;margin:0 auto;padding:12px 16px 20px;display:flex;align-items:center;gap:10px">
            <div style="font-size:28px;flex-shrink:0">&#x1F389;</div>
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:700;color:#2ecc71">${tl('success_title')}</div>
              <div style="font-size:11px;opacity:.55;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${result.time} &middot; ${dir} &middot; ${ticketOpts()[ticket]}</div>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0">
              <button id="pm-restart" style="padding:7px 11px;background:#1a3a6b;border:1px solid #2a5298;color:#fff;border-radius:7px;cursor:pointer;font-size:12px;font-family:inherit">${lang === 'et' ? '↺' : '↺'}</button>
              <button id="pm-tip" style="padding:7px 11px;background:#ff5e5b;border:none;border-radius:7px;color:#fff;cursor:pointer;font-size:12px;font-family:inherit">Tip</button>
            </div>
          </div>`;
          w.querySelector('#pm-restart').addEventListener('click', () => { w.remove(); buildUI(); });
          w.querySelector('#pm-tip').addEventListener('click', openTip);
        }, 800);
      } else if (jatka) {
        consecutiveValiMiss = 0;
        // Jätka was clicked but page didn't navigate — booking uncertain, resume search
        log(tl('log_jatka_uncertain'), '#f39c12');
        timer = setInterval(safeTick, intervalSec * 1000);
      } else if (vali) {
        consecutiveValiMiss = 0;
        log(tl('log_jatka_missing'), '#f39c12');
        await sleep(5000);
        const r2 = await book(result.time, bookCfg);
        if (r2.jatka && r2.confirmed) {
          running = false;
          releaseWakeLock();
          beep();
          launchConfetti();
          log(tl('log_booked'), '#2ecc71');
          setTimeout(() => {
          const w = document.getElementById('pm-widget');
          if (!w) return;
          // Restore body scroll so user can interact with the payment page
          document.body.style.position = '';
          document.body.style.top = '';
          document.body.style.left = '';
          document.body.style.right = '';
          document.body.style.overflow = '';
          document.documentElement.style.overflow = '';
          document.body.style.width = '';
          w.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:99999;background:#0d2a50;color:#fff;font:13px/1.5 system-ui,sans-serif;box-shadow:0 -2px 20px rgba(0,0,0,.5);';
          w.innerHTML = `<div style="max-width:460px;margin:0 auto;padding:12px 16px 20px;display:flex;align-items:center;gap:10px">
            <div style="font-size:28px;flex-shrink:0">&#x1F389;</div>
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:700;color:#2ecc71">${tl('success_title')}</div>
              <div style="font-size:11px;opacity:.55;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${result.time} &middot; ${dir} &middot; ${ticketOpts()[ticket]}</div>
            </div>
            <div style="display:flex;gap:6px;flex-shrink:0">
              <button id="pm-restart" style="padding:7px 11px;background:#1a3a6b;border:1px solid #2a5298;color:#fff;border-radius:7px;cursor:pointer;font-size:12px;font-family:inherit">${lang === 'et' ? '↺' : '↺'}</button>
              <button id="pm-tip" style="padding:7px 11px;background:#ff5e5b;border:none;border-radius:7px;color:#fff;cursor:pointer;font-size:12px;font-family:inherit">Tip</button>
            </div>
          </div>`;
          w.querySelector('#pm-restart').addEventListener('click', () => { w.remove(); buildUI(); });
          w.querySelector('#pm-tip').addEventListener('click', openTip);
        }, 800);
        } else {
          log(tl('log_book_failed'), '#f39c12');
          timer = setInterval(safeTick, intervalSec * 1000);
        }
      } else {
        // Vali button not found even after waiting — ticket likely just got taken
        consecutiveValiMiss++;
        const backoff = consecutiveValiMiss >= 3 ? 30000 : intervalSec * 1000;
        log(tf('log_vali_gone', consecutiveValiMiss, backoff/1000), '#f39c12');
        await sleep(backoff);
        timer = setInterval(safeTick, intervalSec * 1000);
      }
    };

    n = 0;
    let running = true;
    let ticking = false;

    const safeTick = async () => {
      if (!running || ticking) return;
      ticking = true;
      try { await tick(); } finally { ticking = false; }
    };

    await acquireWakeLock();
    await safeTick();
    timer = setInterval(safeTick, intervalSec * 1000);

    // Mobile browsers throttle setInterval when tab is backgrounded.
    // Re-trigger immediately when the user switches back to this tab.
    // Also re-acquire wake lock — OS releases it whenever the tab is hidden.
    const onVisible = () => {
      if (!document.hidden) {
        acquireWakeLock();
        safeTick();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    document.getElementById('pm-stop').onclick = () => {
      running = false;
      clearInterval(timer);
      releaseWakeLock();
      document.removeEventListener('visibilitychange', onVisible);
      document.getElementById('pm-cfg').style.display = '';
      document.getElementById('pm-status').style.display = 'none';
      log('');
    };
  }

  // ── hide card/Apple Pay/Google Pay on payment page ───────────────────────

  const hideCardPayment = () => {
    document.querySelectorAll('div.credit-card-payment').forEach(el => {
      el.closest('div[class*="blue-gradient-background"]')?.remove() || el.remove();
    });
  };
  const paymentObserver = new MutationObserver(hideCardPayment);
  paymentObserver.observe(document.body, { childList: true, subtree: true });
  hideCardPayment();

  // ── boot ──────────────────────────────────────────────────────────────────

  // Detect SPA navigation (Angular uses history.pushState).
  // When the user lands back on the departure page (e.g. after removing a ticket
  // from the basket on checkout), rebuild the full widget if it's not already open.
  function onNavigate() {
    if (!location.pathname.startsWith('/portal/ticket/departure')) return;
    if (document.getElementById('pm-cfg')) return; // full widget already visible
    setTimeout(() => {
      document.getElementById('pm-widget')?.remove();
      buildUI();
    }, 500);
  }

  const _push = history.pushState.bind(history);
  history.pushState = function (...a) { _push(...a); onNavigate(); };
  window.addEventListener('popstate', onNavigate);

  setTimeout(buildUI, 400);

})();
