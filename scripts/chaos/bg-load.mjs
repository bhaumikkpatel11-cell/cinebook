import fs from 'node:fs';

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:8080';
const DURATION_SEC = Number(process.env.DURATION_SEC || 90);
const CONCURRENCY = Number(process.env.CONCURRENCY || 6);
const OUT_FILE = process.env.OUT_FILE || '';
const MODE = process.env.LOAD_MODE || 'booking'; // 'booking' | 'hold-only'
const RUN_TAG = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;

function istDateOffset(days) {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000 + days * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

async function signup(idx) {
  const email = `chaos-${RUN_TAG}-${idx}@cinebook.dev`;
  const r = await fetch(`${BASE_URL}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'ChaosPassword123!', name: `Chaos ${idx}` }),
  });
  if (!r.ok) throw new Error(`Signup failed: ${r.status}`);
  return (await r.json()).accessToken;
}

async function pickShows() {
  const cities = (await (await fetch(`${BASE_URL}/api/cities`)).json()).map((c) => c.slug);
  const movies = (await (await fetch(`${BASE_URL}/api/movies?limit=8`)).json()).items || [];
  const ids = [];
  for (const offset of [2, 3, 4]) {
    const date = istDateOffset(offset);
    for (const city of cities.slice(0, 3)) {
      for (const m of movies.slice(0, 4)) {
        const r = await fetch(`${BASE_URL}/api/movies/${m.id}/shows?city=${city}&date=${date}`);
        if (!r.ok) continue;
        for (const g of await r.json()) {
          for (const s of g.shows || []) ids.push(s.id);
        }
        if (ids.length >= 25) return ids;
      }
    }
  }
  return ids;
}

function pct(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

const tokens = await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => signup(i)));
const showIds = await pickShows();
if (showIds.length === 0) throw new Error('No upcoming shows available');

const deadline = Date.now() + DURATION_SEC * 1000;
const stats = {
  totalSeats: 0,
  seatsErr: 0,
  totalHolds: 0,
  holds201: 0,
  holds409: 0,
  holdsErr: 0,
  totalPays: 0,
  pays201: 0,
  pays502: 0,
  paysErr: 0,
  confirmed: 0,
  holdLatencies: [],
  payLatencies: [],
  errorSamples: [],
  byStatus: {},
};

const noteStatus = (label, status) => {
  const k = `${label}:${status}`;
  stats.byStatus[k] = (stats.byStatus[k] ?? 0) + 1;
};

async function runWorker(workerIdx) {
  const token = tokens[workerIdx];
  const headers = {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
  };
  let iter = 0;
  while (Date.now() < deadline) {
    iter += 1;
    const showId = showIds[(workerIdx + iter) % showIds.length];
    try {
      const seatRes = await fetch(`${BASE_URL}/api/shows/${showId}/seats`, {
        signal: AbortSignal.timeout(4000),
      });
      stats.totalSeats += 1;
      if (!seatRes.ok) {
        stats.seatsErr += 1;
        noteStatus('seats', seatRes.status);
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      const seatMap = await seatRes.json();
      const taken = new Set([
        ...(seatMap.booked || []),
        ...(seatMap.held || []),
        ...(seatMap.mine || []),
      ]);
      let picked = null;
      for (const row of ['G', 'H', 'I', 'F', 'E', 'D', 'C']) {
        for (let n = 1; n <= 12; n += 1) {
          const code = `${row}${n}`;
          if (!taken.has(code)) {
            picked = code;
            break;
          }
        }
        if (picked) break;
      }
      if (!picked) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }

      const h0 = performance.now();
      const holdRes = await fetch(`${BASE_URL}/api/bookings/hold`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({ showId, seats: [picked] }),
        signal: AbortSignal.timeout(6000),
      });
      stats.holdLatencies.push(performance.now() - h0);
      stats.totalHolds += 1;
      noteStatus('hold', holdRes.status);

      if (holdRes.status === 409) {
        stats.holds409 += 1;
        continue;
      }
      if (holdRes.status !== 201) {
        stats.holdsErr += 1;
        if (stats.errorSamples.length < 5) {
          stats.errorSamples.push(`hold:${holdRes.status}`);
        }
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      stats.holds201 += 1;

      const hd = await holdRes.json();
      const bookingId = hd.booking?.id ?? hd.id;

      if (MODE === 'hold-only') {
        await fetch(`${BASE_URL}/api/bookings/${bookingId}/hold`, {
          method: 'DELETE',
          headers,
          signal: AbortSignal.timeout(4000),
        }).catch(() => {});
        await new Promise((r) => setTimeout(r, 150));
        continue;
      }

      const p0 = performance.now();
      const payRes = await fetch(`${BASE_URL}/api/payments`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': crypto.randomUUID() },
        body: JSON.stringify({ bookingId, scenario: 'ok' }),
        signal: AbortSignal.timeout(6000),
      });
      stats.payLatencies.push(performance.now() - p0);
      stats.totalPays += 1;
      noteStatus('pay', payRes.status);

      if (payRes.status === 502) {
        stats.pays502 += 1;
        continue;
      }
      if (!payRes.ok) {
        stats.paysErr += 1;
        if (stats.errorSamples.length < 5) {
          stats.errorSamples.push(`pay:${payRes.status}`);
        }
        continue;
      }
      stats.pays201 += 1;

      // Poll up to 8s for confirmation
      const pollEnd = Date.now() + 8000;
      while (Date.now() < pollEnd) {
        const bRes = await fetch(`${BASE_URL}/api/bookings/${bookingId}`, {
          headers,
          signal: AbortSignal.timeout(3000),
        }).catch(() => null);
        if (bRes && bRes.ok) {
          const b = await bRes.json();
          const st = b.status ?? b.booking?.status;
          if (st === 'CONFIRMED') {
            stats.confirmed += 1;
            break;
          }
          if (st === 'FAILED' || st === 'EXPIRED' || st === 'CANCELLED') break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    } catch (err) {
      stats.holdsErr += 1;
      if (stats.errorSamples.length < 5) {
        stats.errorSamples.push(`err:${err?.name || err}`);
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => runWorker(i)));

stats.holdLatencies.sort((a, b) => a - b);
stats.payLatencies.sort((a, b) => a - b);

const summary = {
  totalSeats: stats.totalSeats,
  seatsErr: stats.seatsErr,
  totalHolds: stats.totalHolds,
  holds201: stats.holds201,
  holds409: stats.holds409,
  holdsErr: stats.holdsErr,
  holdErrorRatePct:
    stats.totalHolds > 0 ? Number(((stats.holdsErr / stats.totalHolds) * 100).toFixed(2)) : 0,
  holdP50Ms: pct(stats.holdLatencies, 50),
  holdP95Ms: pct(stats.holdLatencies, 95),
  totalPays: stats.totalPays,
  pays201: stats.pays201,
  pays502: stats.pays502,
  paysErr: stats.paysErr,
  payP50Ms: pct(stats.payLatencies, 50),
  payP95Ms: pct(stats.payLatencies, 95),
  confirmed: stats.confirmed,
  byStatus: stats.byStatus,
  errorSamples: stats.errorSamples,
};

const json = JSON.stringify(summary, null, 2);
if (OUT_FILE) fs.writeFileSync(OUT_FILE, json);
console.log(json);
