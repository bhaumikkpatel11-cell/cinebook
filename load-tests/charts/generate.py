"""Generate 3 crisp PNG charts for README/docs from k6 JSON outputs using Pillow."""

import glob
import json
import os
from collections import defaultdict
from PIL import Image, ImageDraw, ImageFont

ROOT = r"E:\project\cinebook"
RESULTS_DIR = os.path.join(ROOT, "load-tests", "results")
OUT_DIR = os.path.join(ROOT, "docs", "screenshots")
os.makedirs(OUT_DIR, exist_ok=True)

BG = (11, 12, 14)
SURFACE = (21, 23, 26)
GRID = (38, 42, 48)
TEXT = (242, 243, 245)
MUTED = (161, 167, 174)
GREEN = (61, 220, 132)
CYAN = (94, 230, 242)
AMBER = (245, 185, 64)
RED = (255, 122, 107)


def get_font(size):
    for name in ("consola.ttf", "cour.ttf", "arial.ttf", "DejaVuSansMono.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            pass
    return ImageFont.load_default()


def latest(pattern):
    matches = sorted(glob.glob(os.path.join(RESULTS_DIR, pattern)))
    return matches[-1] if matches else None


def pct(vals, p):
    if not vals:
        return 0.0
    s = sorted(vals)
    i = min(len(s) - 1, max(0, int(round((p / 100.0) * (len(s) - 1)))))
    return s[i]


def chart_browse_rps():
    raw_path = latest("browse-*-raw.json")
    if not raw_path:
        print("Skipping chart-browse-rps: no raw JSON found")
        return
    buckets = defaultdict(int)
    t_min = None
    with open(raw_path, "r", encoding="utf-8") as f:
        for line in f:
            if '"metric":"http_reqs"' not in line:
                continue
            row = json.loads(line)
            if row.get("type") != "Point":
                continue
            ts = row["data"]["time"][:19]
            if t_min is None:
                t_min = ts
            buckets[ts] += 1

    keys = sorted(buckets.keys())
    # Group into 5-second buckets for a smooth readable RPS line
    grouped = []
    for i in range(0, len(keys), 5):
        chunk = keys[i : i + 5]
        grouped.append(sum(buckets[k] for k in chunk) / max(1, len(chunk)))

    W, H = 1200, 620
    img = Image.new("RGB", (W, H), BG)
    draw = ImageDraw.Draw(img)
    f_title = get_font(28)
    f_sub = get_font(18)
    f_axis = get_font(15)

    draw.rounded_rectangle([24, 24, W - 24, H - 24], radius=24, fill=SURFACE, outline=GRID, width=2)
    draw.text((64, 54), "BROWSE LOAD TEST — REQUESTS PER SECOND", fill=TEXT, font=f_title)
    peak = max(grouped) if grouped else 0
    avg = sum(grouped) / len(grouped) if grouped else 0
    draw.text((64, 94), f"0 -> 200 VUs (4 min) · peak {peak:.1f} req/s · avg {avg:.1f} req/s", fill=MUTED, font=f_sub)

    x0, y0, x1, y1 = 96, 160, W - 64, H - 90
    y_max = max(50.0, peak * 1.15)

    for i in range(5):
        frac = i / 4.0
        y = y1 - frac * (y1 - y0)
        draw.line([(x0, y), (x1, y)], fill=GRID, width=1)
        draw.text((38, y - 9), f"{int(frac * y_max)}", fill=MUTED, font=f_axis)

    if len(grouped) >= 2:
        pts = []
        for idx, val in enumerate(grouped):
            x = x0 + (idx / (len(grouped) - 1)) * (x1 - x0)
            y = y1 - (val / y_max) * (y1 - y0)
            pts.append((x, y))
        draw.line(pts, fill=CYAN, width=4)
        for x, y in pts[:: max(1, len(pts) // 24)]:
            draw.ellipse([x - 4, y - 4, x + 4, y + 4], fill=CYAN)

    draw.text((x0, y1 + 20), "0s", fill=MUTED, font=f_axis)
    draw.text(((x0 + x1) // 2 - 20, y1 + 20), "120s", fill=MUTED, font=f_axis)
    draw.text((x1 - 45, y1 + 20), f"{len(grouped)*5}s", fill=MUTED, font=f_axis)

    out = os.path.join(OUT_DIR, "chart-browse-rps.png")
    img.save(out, optimize=True)
    print(f"Saved {out}")


def chart_booking_latency():
    raw_path = latest("booking-flow-*-raw.json")
    if not raw_path:
        print("Skipping chart-booking-latency: no raw JSON found")
        return
    series = {"hold_duration": defaultdict(list), "payment_duration": defaultdict(list)}
    with open(raw_path, "r", encoding="utf-8") as f:
        for line in f:
            if '"hold_duration"' not in line and '"payment_duration"' not in line:
                continue
            row = json.loads(line)
            if row.get("type") != "Point":
                continue
            m = row["metric"]
            if m not in series:
                continue
            ts = row["data"]["time"][:18]  # 10s bucket
            series[m][ts].append(float(row["data"]["value"]))

    all_keys = sorted(set(series["hold_duration"].keys()) | set(series["payment_duration"].keys()))
    hold_p50 = [pct(series["hold_duration"][k], 50) for k in all_keys]
    hold_p95 = [pct(series["hold_duration"][k], 95) for k in all_keys]
    pay_p95 = [pct(series["payment_duration"][k], 95) for k in all_keys]

    W, H = 1200, 620
    img = Image.new("RGB", (W, H), BG)
    draw = ImageDraw.Draw(img)
    f_title = get_font(28)
    f_sub = get_font(18)
    f_axis = get_font(15)

    draw.rounded_rectangle([24, 24, W - 24, H - 24], radius=24, fill=SURFACE, outline=GRID, width=2)
    draw.text((64, 54), "BOOKING FLOW — HOLD & PAYMENT LATENCY (MS)", fill=TEXT, font=f_title)
    draw.text((64, 94), "50 -> 150 VUs (5 min) · 10-second buckets", fill=MUTED, font=f_sub)

    # Legend
    lx = W - 470
    for label, color in [("Hold p50", GREEN), ("Hold p95", AMBER), ("Payment p95", CYAN)]:
        draw.ellipse([lx, 100, lx + 12, 112], fill=color)
        draw.text((lx + 20, 96), label, fill=TEXT, font=f_axis)
        lx += 145

    x0, y0, x1, y1 = 96, 160, W - 64, H - 90
    y_max = max(350.0, max(hold_p95 + pay_p95 + [100.0]) * 1.15)

    for i in range(5):
        frac = i / 4.0
        y = y1 - frac * (y1 - y0)
        draw.line([(x0, y), (x1, y)], fill=GRID, width=1)
        draw.text((34, y - 9), f"{int(frac * y_max)}ms", fill=MUTED, font=f_axis)

    # 300ms SLA dashed guide
    if 300 <= y_max:
        y_sla = y1 - (300 / y_max) * (y1 - y0)
        for sx in range(x0, x1, 14):
            draw.line([(sx, y_sla), (min(x1, sx + 7), y_sla)], fill=RED, width=1)
        draw.text((x1 - 120, y_sla - 22), "300ms target", fill=RED, font=f_axis)

    for vals, color in [(hold_p50, GREEN), (hold_p95, AMBER), (pay_p95, CYAN)]:
        if len(vals) >= 2:
            pts = [
                (x0 + (idx / (len(vals) - 1)) * (x1 - x0), y1 - (v / y_max) * (y1 - y0))
                for idx, v in enumerate(vals)
            ]
            draw.line(pts, fill=color, width=3)

    draw.text((x0, y1 + 20), "0s", fill=MUTED, font=f_axis)
    draw.text((x1 - 60, y1 + 20), f"{len(all_keys)*10}s", fill=MUTED, font=f_axis)

    out = os.path.join(OUT_DIR, "chart-booking-latency.png")
    img.save(out, optimize=True)
    print(f"Saved {out}")


def chart_hot_seat_split():
    files = sorted(glob.glob(os.path.join(RESULTS_DIR, "hot-seat-*.json")))
    files = [f for f in files if "-raw.json" not in f]
    if not files:
        print("Skipping chart-hot-seat-split: no hot-seat summary JSONs found")
        return

    runs = []
    for path in files:
        with open(path, "r", encoding="utf-8") as f:
            m = json.load(f).get("metrics", {})
        c201 = int((m.get("hot_seat_201") or {}).get("count", 0))
        c409 = int((m.get("hot_seat_409") or {}).get("count", 0))
        coth = int((m.get("hot_seat_other") or {}).get("count", 0))
        if c201 + c409 + coth == 0:
            continue
        runs.append((f"Run {len(runs) + 1}", c201, c409, coth))
    runs = runs[-3:]

    W, H = 1200, 560
    img = Image.new("RGB", (W, H), BG)
    draw = ImageDraw.Draw(img)
    f_title = get_font(28)
    f_sub = get_font(18)
    f_big = get_font(22)
    f_axis = get_font(16)

    draw.rounded_rectangle([24, 24, W - 24, H - 24], radius=24, fill=SURFACE, outline=GRID, width=2)
    draw.text((64, 54), "HOT-SEAT STAMPEDE — 1,000 USERS, 1 SEAT", fill=TEXT, font=f_title)
    draw.text((64, 94), f"Outcome split across {len(runs)} live k6 runs through the gateway", fill=MUTED, font=f_sub)

    y = 185
    bar_x0, bar_x1 = 180, W - 120
    bar_w = bar_x1 - bar_x0
    for name, c201, c409, coth in runs:
        total = max(1, c201 + c409 + coth)
        draw.text((64, y + 10), name, fill=TEXT, font=f_big)
        # Render green sliver (min 14px so visibly crisp) + red conflicts + amber other
        w201 = max(14 if c201 > 0 else 0, int((c201 / total) * bar_w))
        woth = int((coth / total) * bar_w)
        w409 = max(0, bar_w - w201 - woth)

        draw.rounded_rectangle([bar_x0, y, bar_x0 + bar_w, y + 48], radius=12, fill=GRID)
        if w201 > 0:
            draw.rounded_rectangle([bar_x0, y, bar_x0 + w201 + 6, y + 48], radius=12, fill=GREEN)
        if w409 > 0:
            draw.rounded_rectangle([bar_x0 + w201, y, bar_x0 + w201 + w409, y + 48], radius=10, fill=RED)
        if woth > 0:
            draw.rectangle([bar_x0 + w201 + w409, y, bar_x0 + bar_w, y + 48], fill=AMBER)

        draw.text((bar_x0, y + 58), f"201 Created: {c201}   ·   409 Conflict: {c409}   ·   Other: {coth}", fill=MUTED, font=f_axis)
        y += 112

    out = os.path.join(OUT_DIR, "chart-hot-seat-split.png")
    img.save(out, optimize=True)
    print(f"Saved {out}")


if __name__ == "__main__":
    chart_browse_rps()
    chart_booking_latency()
    chart_hot_seat_split()
