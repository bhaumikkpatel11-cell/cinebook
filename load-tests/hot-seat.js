import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://gateway:8080';
const USERS = Number(__ENV.HOT_SEAT_USERS || 1000);
const RUN_TAG = `${Date.now()}`;
const SEAT_CODE = __ENV.SEAT_CODE || 'E7';

const status201 = new Counter('hot_seat_201');
const status409 = new Counter('hot_seat_409');
const statusOther = new Counter('hot_seat_other');

export const options = {
  setupTimeout: '5m',
  scenarios: {
    stampede: {
      executor: 'shared-iterations',
      vus: USERS,
      iterations: USERS,
      maxDuration: '2m',
    },
  },
  thresholds: {
    hot_seat_201: ['count==1'],
    hot_seat_other: ['count==0'],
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

export function setup() {
  const tokens = [];
  const batchSize = 8;
  for (let i = 0; i < USERS; i += batchSize) {
    const end = Math.min(USERS, i + batchSize);
    const reqs = [];
    for (let idx = i; idx < end; idx += 1) {
      reqs.push({
        method: 'POST',
        url: `${BASE_URL}/api/auth/signup`,
        body: JSON.stringify({
          email: `hs-${RUN_TAG}-${idx}@cinebook.dev`,
          password: 'HotSeatPassword123!',
          name: `Stampede ${idx}`,
        }),
        params: { headers: { 'content-type': 'application/json' } },
      });
    }
    const resps = http.batch(reqs);
    for (let j = 0; j < resps.length; j += 1) {
      let r = resps[j];
      if (r.status === 503 || r.status === 502) {
        r = http.post(reqs[j].url, reqs[j].body, reqs[j].params);
      }
      if (r.status === 201 || r.status === 200) {
        tokens.push(r.json().accessToken);
      } else {
        throw new Error(`Signup failed in hot-seat setup: ${r.status} ${r.body}`);
      }
    }
  }

  // Pick a fresh show + unbooked target seat (use day offset 5/6 so earlier tests don't collide)
  const movies = (http.get(`${BASE_URL}/api/movies?limit=5`).json() || {}).items || [];
  let showId = __ENV.SHOW_ID || '';
  if (!showId) {
    for (const offset of [6, 5, 4, 3]) {
      const date = istDateOffset(offset);
      for (const m of movies) {
        const sr = http.get(`${BASE_URL}/api/movies/${m.id}/shows?city=bengaluru&date=${date}`);
        if (sr.status !== 200) continue;
        const groups = sr.json() || [];
        for (const g of groups) {
          for (const s of g.shows || []) {
            const seatMap = http.get(`${BASE_URL}/api/shows/${s.id}/seats`).json() || {};
            const taken = new Set([...(seatMap.booked || []), ...(seatMap.held || [])]);
            if (!taken.has(SEAT_CODE)) {
              showId = s.id;
              break;
            }
          }
          if (showId) break;
        }
        if (showId) break;
      }
      if (showId) break;
    }
  }

  if (!showId) {
    throw new Error(`Could not find an upcoming show with free seat ${SEAT_CODE}`);
  }

  return { tokens, showId, seatCode: SEAT_CODE, startAtMs: Date.now() + 2500 };
}

export default function (data) {
  const token = data.tokens[(__VU - 1) % data.tokens.length];
  // Start barrier so all 1,000 VUs release together.
  const waitMs = data.startAtMs - Date.now();
  if (waitMs > 0) {
    const end = Date.now() + waitMs;
    while (Date.now() < end) {
      // Short busy wait inside the VU thread avoids k6 sleep jitter across 1,000 VUs.
    }
  }

  const res = http.post(
    `${BASE_URL}/api/bookings/hold`,
    JSON.stringify({ showId: data.showId, seats: [data.seatCode] }),
    {
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'idempotency-key': uuidv4(),
      },
      tags: { endpoint: 'hot_seat_hold' },
      responseCallback: http.expectedStatuses(201, 409),
    },
  );

  if (res.status === 201) {
    status201.add(1);
  } else if (res.status === 409) {
    status409.add(1);
  } else {
    statusOther.add(1);
  }

  check(res, {
    'status is 201 or 409': (r) => r.status === 201 || r.status === 409,
  });
}
