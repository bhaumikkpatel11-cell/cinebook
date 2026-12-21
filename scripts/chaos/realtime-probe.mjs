import { createRequire } from 'node:module';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const requireWeb = createRequire(path.join(rootDir, 'apps/web/package.json'));
const { io } = requireWeb('socket.io-client');

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:8080';

function istDateOffset(days) {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000 + days * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

const movies = (await (await fetch(`${BASE_URL}/api/movies?limit=3`)).json()).items || [];
const groups = await (
  await fetch(
    `${BASE_URL}/api/movies/${movies[0].id}/shows?city=bengaluru&date=${istDateOffset(3)}`,
  )
).json();
const showId = groups[0].shows[0].id;

const signupRes = await fetch(`${BASE_URL}/api/auth/signup`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    email: `chaos-rt-${Date.now()}@cinebook.dev`,
    password: 'ChaosPassword123!',
    name: 'Realtime Probe',
  }),
});
const { accessToken } = await signupRes.json();

const socket = io(BASE_URL, {
  path: '/socket.io',
  transports: ['websocket'],
  reconnection: true,
  reconnectionDelay: 250,
  reconnectionDelayMax: 1000,
});

await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('Initial connect timeout')), 8000);
  socket.once('connect', () => {
    clearTimeout(t);
    socket.emit('show:join', { showId });
    resolve();
  });
});

console.log('Connected initially; stopping cinebook-realtime-1-1...');
let disconnectedAt = 0;
let reconnectedAt = 0;
let receivedAfterReconnect = false;

const reconnectPromise = new Promise((resolve) => {
  socket.on('disconnect', () => {
    if (!disconnectedAt) disconnectedAt = Date.now();
  });
  socket.on('connect', () => {
    if (disconnectedAt && !reconnectedAt) {
      reconnectedAt = Date.now();
      socket.emit('show:join', { showId });
      resolve();
    }
  });
});

const eventPromise = new Promise((resolve) => {
  socket.on('seat.locked', (payload) => {
    if (reconnectedAt && payload && payload.showId === showId) {
      receivedAfterReconnect = true;
      resolve(payload);
    }
  });
});

execFileSync('docker', ['stop', 'cinebook-realtime-1-1'], { stdio: 'inherit' });

await Promise.race([
  reconnectPromise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('Reconnect timeout >20s')), 20_000)),
]);

const reconnectMs = reconnectedAt - disconnectedAt;
console.log(`Reconnected in ${reconnectMs} ms!`);

// Trigger a real seat lock so the surviving realtime-2 broadcasts seat.locked
await new Promise((r) => setTimeout(r, 400));
const seatMap = await (await fetch(`${BASE_URL}/api/shows/${showId}/seats`)).json();
const taken = new Set([...(seatMap.booked || []), ...(seatMap.held || [])]);
let targetSeat = 'J1';
for (const row of ['J', 'I', 'H', 'G']) {
  for (let n = 1; n <= 12; n += 1) {
    if (!taken.has(`${row}${n}`)) {
      targetSeat = `${row}${n}`;
      break;
    }
  }
  if (!taken.has(targetSeat)) break;
}

const holdRes = await fetch(`${BASE_URL}/api/bookings/hold`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    authorization: `Bearer ${accessToken}`,
    'idempotency-key': crypto.randomUUID(),
  },
  body: JSON.stringify({ showId, seats: [targetSeat] }),
});
if (holdRes.ok) {
  const hd = await holdRes.json();
  await Promise.race([eventPromise, new Promise((r) => setTimeout(r, 6000))]);
  const bookingId = hd.booking?.id ?? hd.id;
  await fetch(`${BASE_URL}/api/bookings/${bookingId}/hold`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${accessToken}` },
  }).catch(() => {});
}

socket.disconnect();
console.log(
  JSON.stringify({
    reconnected: reconnectedAt > 0,
    reconnectMs,
    receivedSeatLockedAfterReconnect: receivedAfterReconnect,
    targetSeat,
  }),
);

if (!reconnectedAt || !receivedAfterReconnect) {
  process.exit(1);
}
