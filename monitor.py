#!/usr/bin/env python3
"""
praamid.ee ferry ticket monitor — CDP edition

How it works:
  1. Polls the public /online/events API every N seconds (no auth needed)
  2. When the target departure has tickets:
       - Plays a beep alert
       - Connects to your running Chrome via CDP (port 9222)
       - Navigates to the departure page
       - Sets the date via flatpickr
       - Clicks Vali for the target departure
       - Waits for the booking modal, clicks Jätka
       - Chrome lands on /portal/ticket/checkout — just pay

Requirements:
  pip install requests websockets

Start Chrome with remote debugging BEFORE running this script:
  chrome.exe --remote-debugging-port=9222

Then log into praamid.ee in that Chrome window (only needed once).

Usage:
  python monitor.py --direction KV --date 2026-04-05 --time 16:25
  python monitor.py --direction KV --date 2026-04-05 --time 16:25 --interval 30
  python monitor.py --direction RH --date 2026-04-05 --time 10:00 --ticket pcs

Directions:  KV Kuivastu→Virtsu  VK Virtsu→Kuivastu
             RH Rohuküla→Heltermaa  HR Heltermaa→Rohuküla
Ticket types: sv=car (default)  pcs=pedestrian  bv=freight
"""

import argparse
import asyncio
import json
import subprocess
import sys
import time
from datetime import datetime

import requests

# ── constants ─────────────────────────────────────────────────────────────────

DIRECTIONS = {
    "KV": "Kuivastu → Virtsu",
    "VK": "Virtsu → Kuivastu",
    "RH": "Rohuküla → Heltermaa",
    "HR": "Heltermaa → Rohuküla",
}
TICKET_LABELS = {"sv": "car", "pcs": "pedestrian", "bv": "freight"}
API_URL = "https://www.praamid.ee/online/events"
PORTAL  = "https://www.praamid.ee/portal/ticket/departure"

# ── availability check ────────────────────────────────────────────────────────

def check(direction: str, date: str, target_time: str) -> dict | None:
    url = f"{API_URL}?direction={direction}&departure-date={date}&time-shift=0"
    try:
        r = requests.get(url, timeout=15)
        r.raise_for_status()
        for item in r.json().get("items", []):
            if item["dtstart"].split("T")[1][:5] == target_time:
                c = item.get("capacities", {})
                return {"sv": c.get("sv", 0), "pcs": c.get("pcs", 0), "bv": c.get("bv", 0)}
    except Exception as e:
        print(f"  [warn] {e}")
    return None

# ── alert ─────────────────────────────────────────────────────────────────────

def beep():
    try:
        import winsound
        for _ in range(6):
            winsound.Beep(1000, 400)
            time.sleep(0.15)
    except ImportError:
        sys.stdout.write("\a" * 6)
        sys.stdout.flush()

# ── CDP helpers ───────────────────────────────────────────────────────────────

def get_chrome_tab(port: int = 9222) -> str | None:
    """Return the WebSocket debugger URL of a praamid.ee tab (or any page tab)."""
    try:
        tabs = requests.get(f"http://localhost:{port}/json", timeout=3).json()
    except Exception as e:
        print(f"  [cdp] Cannot reach Chrome on port {port}: {e}")
        print(f"  [cdp] Start Chrome with:  chrome.exe --remote-debugging-port={port}")
        return None
    # Prefer an existing praamid.ee tab
    for tab in tabs:
        if "praamid.ee" in tab.get("url", "") and tab.get("type") == "page":
            return tab["webSocketDebuggerUrl"]
    # Fallback: first visible page tab
    for tab in tabs:
        if tab.get("type") == "page":
            return tab["webSocketDebuggerUrl"]
    print("  [cdp] No usable Chrome tab found.")
    return None


async def cdp_book(ws_url: str, direction: str, date: str, target_time: str) -> bool:
    """
    Uses CDP to navigate Chrome to the departure page and run the full
    booking sequence: set date → click Vali → click Jätka.
    Returns True if Jätka was clicked successfully.
    """
    try:
        import websockets as ws_lib
    except ImportError:
        print("  [error] websockets not installed. Run:  pip install websockets")
        return False

    print("  [cdp] Connecting to Chrome...")
    try:
        async with ws_lib.connect(ws_url, max_size=10 * 1024 * 1024) as ws:
            _id = 0

            async def send(method: str, params: dict = {}) -> dict:
                nonlocal _id
                _id += 1
                current_id = _id
                await ws.send(json.dumps({"id": current_id, "method": method, "params": params}))
                # Drain messages until we get the matching response
                while True:
                    raw = await asyncio.wait_for(ws.recv(), timeout=35)
                    msg = json.loads(raw)
                    if msg.get("id") == current_id:
                        if "error" in msg:
                            raise RuntimeError(f"CDP error: {msg['error']}")
                        return msg.get("result", {})

            # ── Navigate to the departure page ────────────────────────────────
            print(f"  [cdp] Navigating to {PORTAL}?direction={direction}")
            await send("Page.navigate", {"url": f"{PORTAL}?direction={direction}"})
            await asyncio.sleep(3.5)   # wait for Angular to boot

            # ── JS sequence: set date → Vali → Jätka ─────────────────────────
            # Uses the flatpickr instance (confirmed working) and aria-label
            # matching for the Vali button. Stores result for Python to read.
            js = f"""
(async function() {{
    const log = [];

    // 1. Open flatpickr and set the target date
    const fpInput = document.querySelector('input[placeholder="Vali kuupäev"][type="text"]');
    if (!fpInput) return {{ok: false, step: 'flatpickr_input_not_found', log}};
    fpInput.click();
    await new Promise(r => setTimeout(r, 600));

    const fp = document.querySelector('.flatpickr-input');
    if (!fp || !fp._flatpickr) return {{ok: false, step: 'flatpickr_instance_not_found', log}};
    // Pass a real Date — setDate(string) parses against the picker's own non-ISO
    // dateFormat and silently fails, leaving the current date selected.
    const [dy, dm, dd] = '{date}'.split('-').map(Number);
    fp._flatpickr.setDate(new Date(dy, dm - 1, dd), true);
    log.push('date set: {date}');
    await new Promise(r => setTimeout(r, 2000));

    // 2. Find and click the Vali button for the target departure time
    const valiBtn = [...document.querySelectorAll('button')].find(b =>
        (b.getAttribute('aria-label') || '').includes('kell {target_time}'));
    if (!valiBtn) return {{ok: false, step: 'vali_not_found', log}};
    valiBtn.scrollIntoView({{block: 'center'}});
    valiBtn.click();
    log.push('vali clicked: {target_time}');

    // 3. Wait for the booking modal and Jätka button to become available
    //    The modal loads prices + discounts async (up to ~4s)
    const deadline = Date.now() + 10000;
    let jatkaBtn = null;
    while (Date.now() < deadline) {{
        jatkaBtn = [...document.querySelectorAll('button')].find(b =>
            b.textContent.trim() === 'Jätka' && !b.disabled);
        if (jatkaBtn) break;
        await new Promise(r => setTimeout(r, 300));
    }}
    if (!jatkaBtn) return {{ok: false, step: 'jatka_not_found', log}};

    // 4. Click Jätka — Angular handles the booking POST and navigates to checkout
    jatkaBtn.scrollIntoView({{block: 'center'}});
    jatkaBtn.click();
    log.push('jatka clicked');
    return {{ok: true, step: 'done', log}};
}})()
"""
            print("  [cdp] Running: set date → click Vali → click Jätka ...")
            result = await send("Runtime.evaluate", {
                "expression": js,
                "awaitPromise": True,
                "timeout": 25000,
            })

            val = result.get("result", {}).get("value")
            if isinstance(val, dict):
                for entry in val.get("log", []):
                    print(f"  [cdp]   {entry}")
                if val.get("ok"):
                    print("  [cdp] ✓ Done — Chrome is on the checkout page. Complete your payment.")
                    return True
                else:
                    print(f"  [cdp] ✗ Stopped at step: {val.get('step')}")
                    return False
            else:
                print(f"  [cdp] Unexpected result: {val}")
                return False

    except Exception as e:
        print(f"  [cdp] Error: {e}")
        return False

# ── main ──────────────────────────────────────────────────────────────────────

def main():
    p = argparse.ArgumentParser(
        description="praamid.ee ticket monitor (CDP edition)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    p.add_argument("--direction", default="KV", choices=list(DIRECTIONS))
    p.add_argument("--date",     required=True, help="YYYY-MM-DD  e.g. 2026-04-05")
    p.add_argument("--time",     required=True, dest="target_time", help="HH:MM  e.g. 16:25")
    p.add_argument("--interval", type=int, default=60, help="poll interval in seconds (default: 60)")
    p.add_argument("--ticket",   default="sv", choices=list(TICKET_LABELS),
                   help="ticket type to watch: sv=car pcs=pedestrian bv=freight (default: sv)")
    p.add_argument("--cdp-port", type=int, default=9222, dest="cdp_port",
                   help="Chrome remote debugging port (default: 9222)")
    args = p.parse_args()

    try:
        datetime.strptime(args.date, "%Y-%m-%d")
        datetime.strptime(args.target_time, "%H:%M")
    except ValueError as e:
        print(f"[error] {e}"); sys.exit(1)

    print()
    print("=" * 55)
    print("  praamid.ee monitor — CDP edition")
    print("=" * 55)
    print(f"  Route    : {args.direction}  ({DIRECTIONS[args.direction]})")
    print(f"  Date     : {args.date}")
    print(f"  Departure: {args.target_time}")
    print(f"  Watching : {TICKET_LABELS[args.ticket]} tickets")
    print(f"  Interval : {args.interval}s")
    print()
    print("  Requires Chrome running with:")
    print(f"  chrome.exe --remote-debugging-port={args.cdp_port}")
    print("=" * 55)
    print("  Ctrl+C to stop\n")

    n = 0
    while True:
        n += 1
        now = datetime.now().strftime("%H:%M:%S")
        result = check(args.direction, args.date, args.target_time)

        if result is None:
            print(f"[{now}] #{n}  departure not found or request error")
        else:
            count = result[args.ticket]
            sv, pcs, bv = result["sv"], result["pcs"], result["bv"]

            if count > 0:
                print(f"[{now}] #{n}  sv={sv} pcs={pcs} bv={bv}  *** AVAILABLE ({count}) ***\n")
                beep()

                ws_url = get_chrome_tab(args.cdp_port)
                if ws_url:
                    success = asyncio.run(cdp_book(ws_url, args.direction, args.date, args.target_time))
                    if not success:
                        # Fallback: open browser so user can act manually
                        print("  [fallback] Opening browser — select date and click Vali manually.")
                        subprocess.Popen(f'start "" "{PORTAL}?direction={args.direction}"', shell=True)
                else:
                    print("  [fallback] CDP not available. Opening browser manually.")
                    subprocess.Popen(f'start "" "{PORTAL}?direction={args.direction}"', shell=True)

                print("\n  Monitor stopped. Re-run to monitor again.")
                break
            else:
                print(f"[{now}] #{n}  sv={sv} pcs={pcs} bv={bv}  (none)")

        try:
            time.sleep(args.interval)
        except KeyboardInterrupt:
            print("\nStopped."); sys.exit(0)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped."); sys.exit(0)
