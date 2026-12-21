import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEMO_SHOW_ID, evaluateInvariants } from './rules.mjs';

const NOW = Date.parse('2026-12-21T10:00:00.000Z');

function baseHealthySnapshot() {
  return {
    nowMs: NOW,
    activeSeats: [{ show_id: 'show-1', seat_code: 'A1' }],
    bookings: [
      {
        id: 'b-1',
        show_id: 'show-1',
        status: 'CONFIRMED',
        total_paise: 32000,
        expires_at: '2026-12-21T09:50:00.000Z',
        created_at: '2026-12-21T09:45:00.000Z',
        updated_at: '2026-12-21T09:46:00.000Z',
      },
    ],
    payments: [
      {
        id: 'p-1',
        booking_id: 'b-1',
        status: 'SUCCEEDED',
        amount_paise: 32000,
        created_at: '2026-12-21T09:45:30.000Z',
        updated_at: '2026-12-21T09:46:00.000Z',
      },
    ],
    confirmedOutboxEvents: [
      {
        id: 'ev-1',
        aggregate_id: 'b-1',
        created_at: '2026-12-21T09:46:00.000Z',
      },
    ],
    confirmNotifications: [{ event_id: 'ev-1', status: 'SENT' }],
    streamGroups: [
      { stream: 'stream:booking', group: 'notification', pending: 0 },
      { stream: 'stream:payment', group: 'booking', pending: 0 },
    ],
    dlqLength: 0,
    unpublishedOutbox: [],
  };
}

describe('evaluateInvariants', () => {
  it('passes all 8 rules on a healthy snapshot', () => {
    const results = evaluateInvariants(baseHealthySnapshot());
    assert.equal(results.length, 8);
    assert.ok(
      results.every((r) => r.pass),
      JSON.stringify(results),
    );
  });

  it('ignores DEMO_SHOW_ID rows in all booking/seat/payment checks', () => {
    const snap = baseHealthySnapshot();
    snap.activeSeats.push(
      { show_id: DEMO_SHOW_ID, seat_code: 'E7' },
      { show_id: DEMO_SHOW_ID, seat_code: 'E7' },
    );
    snap.bookings.push({
      id: 'b-demo',
      show_id: DEMO_SHOW_ID,
      status: 'PENDING',
      total_paise: 32000,
      expires_at: '2026-12-20T00:00:00.000Z',
      created_at: '2026-12-20T00:00:00.000Z',
      updated_at: '2026-12-20T00:00:00.000Z',
    });
    const results = evaluateInvariants(snap);
    assert.ok(
      results.every((r) => r.pass),
      JSON.stringify(results),
    );
  });

  it('flags duplicate active seats (rule 1)', () => {
    const snap = baseHealthySnapshot();
    snap.activeSeats.push({ show_id: 'show-1', seat_code: 'A1' });
    const res = evaluateInvariants(snap);
    assert.equal(res[0].pass, false);
  });

  it('flags missing payment or amount mismatch on CONFIRMED booking (rule 2)', () => {
    const snap = baseHealthySnapshot();
    snap.payments[0].amount_paise = 20000;
    const res = evaluateInvariants(snap);
    assert.equal(res[1].pass, false);
  });

  it('flags unrefunded SUCCEEDED payment on non-CONFIRMED booking older than 2m (rule 3)', () => {
    const snap = baseHealthySnapshot();
    snap.bookings[0].status = 'EXPIRED';
    snap.payments[0].updated_at = '2026-12-21T09:50:00.000Z';
    const res = evaluateInvariants(snap);
    assert.equal(res[2].pass, false);
  });

  it('allows recent SUCCEEDED payment on non-CONFIRMED booking younger than 2m (rule 3)', () => {
    const snap = baseHealthySnapshot();
    snap.bookings[0].status = 'EXPIRED';
    snap.payments[0].updated_at = '2026-12-21T09:59:00.000Z';
    const res = evaluateInvariants(snap);
    assert.equal(res[2].pass, true);
  });

  it('flags overdue PENDING booking >60s (rule 4)', () => {
    const snap = baseHealthySnapshot();
    snap.bookings.push({
      id: 'b-old',
      show_id: 'show-2',
      status: 'PENDING',
      total_paise: 20000,
      expires_at: '2026-12-21T09:58:00.000Z',
      created_at: '2026-12-21T09:53:00.000Z',
      updated_at: '2026-12-21T09:53:00.000Z',
    });
    const res = evaluateInvariants(snap);
    assert.equal(res[3].pass, false);
  });

  it('flags payment stuck in PROCESSING >3m (rule 5)', () => {
    const snap = baseHealthySnapshot();
    snap.payments.push({
      id: 'p-stuck',
      booking_id: 'b-2',
      status: 'PROCESSING',
      amount_paise: 20000,
      created_at: '2026-12-21T09:55:00.000Z',
      updated_at: '2026-12-21T09:55:00.000Z',
    });
    const res = evaluateInvariants(snap);
    assert.equal(res[4].pass, false);
  });

  it('flags duplicate or missing confirmation email (rule 6)', () => {
    const missing = baseHealthySnapshot();
    missing.confirmNotifications = [];
    assert.equal(evaluateInvariants(missing)[5].pass, false);

    const dup = baseHealthySnapshot();
    dup.confirmNotifications.push({ event_id: 'ev-1', status: 'SENT' });
    assert.equal(evaluateInvariants(dup)[5].pass, false);
  });

  it('flags stream pending > 0 or non-empty DLQ (rule 7)', () => {
    const snap = baseHealthySnapshot();
    snap.streamGroups[0].pending = 2;
    assert.equal(evaluateInvariants(snap)[6].pass, false);

    const dlq = baseHealthySnapshot();
    dlq.dlqLength = 1;
    assert.equal(evaluateInvariants(dlq)[6].pass, false);
  });

  it('flags unpublished outbox row older than 10s (rule 8)', () => {
    const snap = baseHealthySnapshot();
    snap.unpublishedOutbox.push({
      source: 'booking',
      id: 'o-1',
      aggregate_id: 'b-1',
      type: 'booking.held',
      created_at: '2026-12-21T09:59:40.000Z',
    });
    assert.equal(evaluateInvariants(snap)[7].pass, false);
  });
});
