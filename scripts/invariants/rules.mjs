export const DEMO_SHOW_ID = '00000000-0000-4000-8000-00000000de30';

/**
 * Evaluate all 8 CineBook cross-database & Redis invariants against a collected snapshot.
 * Demo show rows are excluded by both the SQL collector and defensive filters here.
 *
 * @param {object} snap
 * @param {number} [snap.nowMs]
 */
export function evaluateInvariants(snap) {
  const nowMs = snap.nowMs ?? Date.now();
  const isDemo = (showId) => showId === DEMO_SHOW_ID;

  // 1. No seat active twice for a show (excluding demo show)
  const seatCounts = new Map();
  for (const row of snap.activeSeats ?? []) {
    if (isDemo(row.show_id)) continue;
    const key = `${row.show_id}:${row.seat_code}`;
    seatCounts.set(key, (seatCounts.get(key) ?? 0) + 1);
  }
  const dupSeats = [];
  for (const [k, count] of seatCounts.entries()) {
    if (count > 1) dupSeats.push(`${k}(${count})`);
  }
  const rule1 = {
    id: 1,
    name: 'No duplicate active seats per show',
    pass: dupSeats.length === 0,
    details:
      dupSeats.length === 0 ? '0 duplicates' : `duplicates: ${dupSeats.slice(0, 5).join(', ')}`,
  };

  // Index bookings (excluding demo show) and payments
  const bookingsById = new Map();
  const demoBookingIds = new Set();
  for (const b of snap.bookings ?? []) {
    if (isDemo(b.show_id)) {
      demoBookingIds.add(b.id);
      continue;
    }
    bookingsById.set(b.id, b);
  }

  const paymentsByBooking = new Map();
  for (const p of snap.payments ?? []) {
    if (demoBookingIds.has(p.booking_id)) continue;
    const list = paymentsByBooking.get(p.booking_id) ?? [];
    list.push(p);
    paymentsByBooking.set(p.booking_id, list);
  }

  // 2. Every CONFIRMED booking has exactly one SUCCEEDED/REFUND_PENDING/REFUNDED payment with matching amount
  const paidStatuses = new Set(['SUCCEEDED', 'REFUND_PENDING', 'REFUNDED']);
  const rule2Failures = [];
  for (const b of bookingsById.values()) {
    if (b.status !== 'CONFIRMED') continue;
    const matches = (paymentsByBooking.get(b.id) ?? []).filter((p) => paidStatuses.has(p.status));
    if (matches.length !== 1) {
      rule2Failures.push(`${b.id}: ${matches.length} settled payments`);
    } else if (Number(matches[0].amount_paise) !== Number(b.total_paise)) {
      rule2Failures.push(
        `${b.id}: amount mismatch booking=${b.total_paise} payment=${matches[0].amount_paise}`,
      );
    }
  }
  const rule2 = {
    id: 2,
    name: 'Every CONFIRMED booking has 1 matching settled payment',
    pass: rule2Failures.length === 0,
    details:
      rule2Failures.length === 0
        ? 'all CONFIRMED bookings match'
        : rule2Failures.slice(0, 5).join('; '),
  };

  // 3. Every SUCCEEDED payment whose booking is not CONFIRMED is REFUND_PENDING/REFUNDED, or younger than 2 minutes
  const rule3Failures = [];
  const twoMinMs = 2 * 60 * 1000;
  for (const p of snap.payments ?? []) {
    if (demoBookingIds.has(p.booking_id)) continue;
    if (p.status !== 'SUCCEEDED') continue;
    const b = bookingsById.get(p.booking_id);
    if (b && b.status === 'CONFIRMED') continue;
    const ageMs = nowMs - new Date(p.updated_at ?? p.created_at).getTime();
    if (ageMs >= twoMinMs) {
      rule3Failures.push(
        `${p.id} (booking ${p.booking_id} status=${b?.status ?? 'MISSING'}, age=${Math.round(ageMs / 1000)}s)`,
      );
    }
  }
  const rule3 = {
    id: 3,
    name: 'No unrefunded SUCCEEDED payment for non-CONFIRMED booking (>2m)',
    pass: rule3Failures.length === 0,
    details:
      rule3Failures.length === 0
        ? '0 orphaned SUCCEEDED payments'
        : rule3Failures.slice(0, 5).join('; '),
  };

  // 4. No PENDING booking expired more than 60s ago
  const rule4Failures = [];
  const sixtySecMs = 60 * 1000;
  for (const b of bookingsById.values()) {
    if (b.status !== 'PENDING') continue;
    const overdueMs = nowMs - new Date(b.expires_at).getTime();
    if (overdueMs > sixtySecMs) {
      rule4Failures.push(`${b.id} overdue ${Math.round(overdueMs / 1000)}s`);
    }
  }
  const rule4 = {
    id: 4,
    name: 'No PENDING booking expired >60s ago',
    pass: rule4Failures.length === 0,
    details:
      rule4Failures.length === 0
        ? 'expiry worker keeping up'
        : rule4Failures.slice(0, 5).join('; '),
  };

  // 5. No payment stuck in CREATED/PROCESSING for more than 3 minutes
  const rule5Failures = [];
  const threeMinMs = 3 * 60 * 1000;
  for (const p of snap.payments ?? []) {
    if (demoBookingIds.has(p.booking_id)) continue;
    if (p.status !== 'CREATED' && p.status !== 'PROCESSING') continue;
    const ageMs = nowMs - new Date(p.created_at).getTime();
    if (ageMs > threeMinMs) {
      rule5Failures.push(`${p.id} stuck in ${p.status} for ${Math.round(ageMs / 1000)}s`);
    }
  }
  const rule5 = {
    id: 5,
    name: 'No payment stuck in CREATED/PROCESSING >3m',
    pass: rule5Failures.length === 0,
    details: rule5Failures.length === 0 ? '0 stuck payments' : rule5Failures.slice(0, 5).join('; '),
  };

  // 6. Every CONFIRMED booking (or confirmed outbox event) produced exactly 1 confirmation email; no duplicates
  const confirmEventsByBooking = new Map();
  for (const ev of snap.confirmedOutboxEvents ?? []) {
    if (demoBookingIds.has(ev.aggregate_id)) continue;
    const list = confirmEventsByBooking.get(ev.aggregate_id) ?? [];
    list.push(ev);
    confirmEventsByBooking.set(ev.aggregate_id, list);
  }
  const notifCountByEvent = new Map();
  for (const n of snap.confirmNotifications ?? []) {
    if (n.status !== 'SENT') continue;
    notifCountByEvent.set(n.event_id, (notifCountByEvent.get(n.event_id) ?? 0) + 1);
  }
  const rule6Failures = [];
  for (const b of bookingsById.values()) {
    if (b.status !== 'CONFIRMED') continue;
    const events = confirmEventsByBooking.get(b.id) ?? [];
    if (events.length === 0) {
      const ageMs = nowMs - new Date(b.updated_at ?? b.created_at).getTime();
      if (ageMs > 15_000) {
        rule6Failures.push(`${b.id}: missing booking.confirmed outbox event`);
      }
      continue;
    }
    const totalSent = events.reduce((acc, ev) => acc + (notifCountByEvent.get(ev.id) ?? 0), 0);
    if (totalSent > 1) {
      rule6Failures.push(`${b.id}: ${totalSent} confirmation emails (duplicate!)`);
    } else if (totalSent === 0) {
      const newestAgeMs = Math.min(
        ...events.map((ev) => nowMs - new Date(ev.created_at).getTime()),
      );
      if (newestAgeMs > 15_000) {
        rule6Failures.push(`${b.id}: 0 confirmation emails sent`);
      }
    }
  }
  for (const [bookingId, events] of confirmEventsByBooking.entries()) {
    if (events.length > 1) {
      rule6Failures.push(`${bookingId}: ${events.length} booking.confirmed outbox rows`);
    }
    const totalSent = events.reduce((acc, ev) => acc + (notifCountByEvent.get(ev.id) ?? 0), 0);
    if (totalSent > 1 && !bookingsById.get(bookingId)?.status?.startsWith('CONFIRMED')) {
      rule6Failures.push(`${bookingId}: ${totalSent} confirmation emails (duplicate!)`);
    }
  }
  const rule6 = {
    id: 6,
    name: 'Every CONFIRMED booking has 1 confirmation email (no dupes)',
    pass: rule6Failures.length === 0,
    details:
      rule6Failures.length === 0
        ? 'all confirmed bookings emailed once'
        : rule6Failures.slice(0, 5).join('; '),
  };

  // 7. Streams: pending = 0 for every group, stream:dlq empty
  const rule7Failures = [];
  for (const g of snap.streamGroups ?? []) {
    if (Number(g.pending) > 0) {
      rule7Failures.push(`${g.stream}/${g.group}: pending=${g.pending}`);
    }
  }
  const dlqLen = Number(snap.dlqLength ?? 0);
  if (dlqLen > 0) {
    rule7Failures.push(`stream:dlq length=${dlqLen}`);
  }
  const rule7 = {
    id: 7,
    name: 'Streams pending=0 and stream:dlq empty',
    pass: rule7Failures.length === 0,
    details:
      rule7Failures.length === 0
        ? `${(snap.streamGroups ?? []).length} groups clean, dlq=0`
        : rule7Failures.join('; '),
  };

  // 8. Outbox: no unpublished row older than 10 s
  const tenSecMs = 10 * 1000;
  const rule8Failures = [];
  for (const row of snap.unpublishedOutbox ?? []) {
    if (demoBookingIds.has(row.aggregate_id)) continue;
    const ageMs = nowMs - new Date(row.created_at).getTime();
    if (ageMs > tenSecMs) {
      rule8Failures.push(`${row.source}:${row.id} (${row.type}) age=${Math.round(ageMs / 1000)}s`);
    }
  }
  const rule8 = {
    id: 8,
    name: 'No unpublished outbox row older than 10s',
    pass: rule8Failures.length === 0,
    details:
      rule8Failures.length === 0 ? 'outbox relays caught up' : rule8Failures.slice(0, 5).join('; '),
  };

  return [rule1, rule2, rule3, rule4, rule5, rule6, rule7, rule8];
}
