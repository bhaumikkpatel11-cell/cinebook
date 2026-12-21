import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://gateway:8080';
const POOL_SIZE = Number(__ENV.USER_POOL_SIZE || 160);
const RUN_TAG = `${Date.now()}`;

const holdDuration = new Trend('hold_duration', true);
const paymentDuration = new Trend('payment_duration', true);
const holdToConfirmedDuration = new Trend('hold_to_confirmed_duration', true);
const unexpectedErrors = new Rate('unexpected_errors');
const seatConflicts = new Counter('seat_conflicts_409');
const bookingsConfirmed = new Counter('bookings_confirmed');
const rateLimited429 = new Counter('rate_limited_429');

export const options = {
  setupTimeout: '3m',
  stages: [
    { duration: '1m', target: 50 },
    { duration: '3m', target: 150 },
    { duration: '1m', target: 0 },
  ],
  thresholds: {
    hold_duration: ['p(95)<300'],
    payment_duration: ['p(95)<300'],
    hold_to_confirmed_duration: ['p(95)<3000'],
    unexpected_errors: ['rate<0.02'],
  },
};

function uuidv4() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function istDateOffset(days) {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000 + days * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

function expandLayoutSeats(layout) {
  const blocked = new Set((layout && layout.blocked) || []);
  const rows = (layout && layout.rows) || ['A', 'B', 'C', 'D', 'E', 'F'];
  const seatsPerRow = (layout && layout.seatsPerRow) || 12;
  const out = [];
  for (const row of rows) {
    for (let n = 1; n <= seatsPerRow; n += 1) {
      const code = `${row}${n}`;
      if (!blocked.has(code)) out.push(code);
    }
  }
  return out;
}

export function setup() {
  const users = [];
  const batchSize = 20;
  for (let i = 0; i < POOL_SIZE; i += batchSize) {
    const end = Math.min(POOL_SIZE, i + batchSize);
    const reqs = [];
    for (let idx = i; idx < end; idx += 1) {
      const email = `lt-bf-${RUN_TAG}-${idx}@cinebook.dev`;
      const password = 'LoadTestPassword123!';
      reqs.push({
        method: 'POST',
        url: `${BASE_URL}/api/auth/signup`,
        body: JSON.stringify({ email, password, name: `Load Buyer ${idx}` }),
        params: { headers: { 'content-type': 'application/json' } },
      });
    }
    const resps = http.batch(reqs);
    for (let j = 0; j < resps.length; j += 1) {
      const r = resps[j];
      if (r.status === 201 || r.status === 200) {
        const body = r.json();
        users.push({
          token: body.accessToken,
          email: `lt-bf-${RUN_TAG}-${i + j}@cinebook.dev`,
        });
      }
    }
  }

  if (users.length < 20) {
    throw new Error(`Expected >=20 seeded load users, got ${users.length}`);
  }

  const cities = (http.get(`${BASE_URL}/api/cities`).json() || []).map((c) => c.slug);
  const movies = (http.get(`${BASE_URL}/api/movies?limit=10`).json() || {}).items || [];
  const showCandidates = [];
  const dates = [
    istDateOffset(1),
    istDateOffset(2),
    istDateOffset(3),
    istDateOffset(4),
    istDateOffset(5),
    istDateOffset(6),
  ];

  for (const date of dates) {
    for (const city of cities) {
      for (const m of movies.slice(0, 6)) {
        const r = http.get(`${BASE_URL}/api/movies/${m.id}/shows?city=${city}&date=${date}`);
        if (r.status !== 200) continue;
        const groups = r.json() || [];
        for (const g of groups) {
          for (const s of g.shows || []) {
            showCandidates.push(s.id);
            if (showCandidates.length >= 100) break;
          }
          if (showCandidates.length >= 100) break;
        }
        if (showCandidates.length >= 100) break;
      }
      if (showCandidates.length >= 100) break;
    }
    if (showCandidates.length >= 100) break;
  }

  const shows = [];
  for (const id of showCandidates) {
    const r = http.get(`${BASE_URL}/api/shows/${id}`);
    if (r.status === 200) {
      const d = r.json();
      const layout = (d.screen && (d.screen.layout || d.screen.seatLayout)) || d.layout;
      const seats = expandLayoutSeats(layout);
      if (seats.length >= 20) shows.push({ id, seats });
    }
  }

  if (shows.length === 0) {
    throw new Error('No upcoming shows found for booking-flow');
  }

  return { users, shows };
}

export default function (data) {
  const user = data.users[(__VU - 1) % data.users.length];
  const show = data.shows[Math.floor(Math.random() * data.shows.length)];
  const authHeaders = {
    'content-type': 'application/json',
    authorization: `Bearer ${user.token}`,
  };

  // 1. Read seat map and pick 1-4 contiguous free seats
  const mapRes = http.get(`${BASE_URL}/api/shows/${show.id}/seats`, {
    tags: { endpoint: 'seat_map' },
  });
  if (mapRes.status !== 200) {
    unexpectedErrors.add(1);
    sleep(0.5);
    return;
  }
  const map = mapRes.json();
  const taken = new Set([...(map.booked || []), ...(map.held || []), ...(map.mine || [])]);
  const free = show.seats.filter((code) => !taken.has(code));
  if (free.length === 0) {
    sleep(0.3);
    return;
  }

  const count = Math.min(free.length, 1 + Math.floor(Math.random() * 4));
  const startIdx = Math.floor(Math.random() * Math.max(1, free.length - count + 1));
  const chosen = free.slice(startIdx, startIdx + count);

  // 2. Hold seats
  const holdStart = Date.now();
  const holdRes = http.post(
    `${BASE_URL}/api/bookings/hold`,
    JSON.stringify({ showId: show.id, seats: chosen }),
    {
      headers: { ...authHeaders, 'idempotency-key': uuidv4() },
      tags: { endpoint: 'hold' },
    },
  );
  holdDuration.add(holdRes.timings.duration);

  if (holdRes.status === 409) {
    seatConflicts.add(1);
    unexpectedErrors.add(0);
    sleep(1 + Math.random());
    return;
  }

  if (holdRes.status === 429) {
    rateLimited429.add(1);
    sleep(5 + Math.random() * 2);
    return;
  }

  if (holdRes.status !== 201) {
    unexpectedErrors.add(1);
    sleep(1);
    return;
  }

  const holdBody = holdRes.json();
  const bookingId = (holdBody.booking && holdBody.booking.id) || holdBody.id;

  // 3. Create payment (scenario: ok)
  const payRes = http.post(
    `${BASE_URL}/api/payments`,
    JSON.stringify({ bookingId, scenario: 'ok' }),
    {
      headers: { ...authHeaders, 'idempotency-key': uuidv4() },
      tags: { endpoint: 'payment_create' },
    },
  );
  paymentDuration.add(payRes.timings.duration);

  if (payRes.status === 429) {
    rateLimited429.add(1);
    sleep(5 + Math.random() * 2);
    return;
  }

  if (payRes.status !== 201 && payRes.status !== 200) {
    unexpectedErrors.add(1);
    sleep(1);
    return;
  }

  // 4. Poll until CONFIRMED
  let confirmed = false;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const bRes = http.get(`${BASE_URL}/api/bookings/${bookingId}`, {
      headers: authHeaders,
      tags: { endpoint: 'booking_poll' },
    });
    if (bRes.status === 200) {
      const b = bRes.json();
      const status = b.status || (b.booking && b.booking.status);
      if (status === 'CONFIRMED') {
        confirmed = true;
        break;
      }
      if (status === 'FAILED' || status === 'EXPIRED' || status === 'CANCELLED') {
        break;
      }
    }
    sleep(0.25);
  }

  if (confirmed) {
    holdToConfirmedDuration.add(Date.now() - holdStart);
    bookingsConfirmed.add(1);
    unexpectedErrors.add(0);
    check(null, { 'booking confirmed': () => true });
  } else {
    unexpectedErrors.add(1);
    check(null, { 'booking confirmed': () => false });
  }

  // Realistic buyer think-time keeps each user below the 10 payments/min/user gateway limit.
  sleep(6 + Math.random() * 2);
}
