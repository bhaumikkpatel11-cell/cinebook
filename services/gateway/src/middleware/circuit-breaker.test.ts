import { describe, expect, it } from 'vitest';
import { CircuitBreaker } from './circuit-breaker.js';

describe('CircuitBreaker', () => {
  it('opens after 5 failures within 10s, stays open for 15s, allows 1 half-open trial, then closes on success', () => {
    let clock = 1000;
    const breaker = new CircuitBreaker({
      failureThreshold: 5,
      windowMs: 10_000,
      openDurationMs: 15_000,
      now: () => clock,
    });

    expect(breaker.getState()).toBe('CLOSED');

    for (let i = 0; i < 4; i++) {
      breaker.recordFailure();
      clock += 1000;
      expect(breaker.getState()).toBe('CLOSED');
      expect(breaker.canRequest()).toBe(true);
    }

    breaker.recordFailure();
    expect(breaker.getState()).toBe('OPEN');
    expect(breaker.canRequest()).toBe(false);

    // Still open at +14.9s.
    clock += 14_999;
    expect(breaker.getState()).toBe('OPEN');
    expect(breaker.canRequest()).toBe(false);

    // Half-open after 15s: allows exactly 1 trial request.
    clock += 1;
    expect(breaker.getState()).toBe('HALF_OPEN');
    expect(breaker.canRequest()).toBe(true);
    expect(breaker.canRequest()).toBe(false);

    // Trial succeeds -> closed.
    breaker.recordSuccess();
    expect(breaker.getState()).toBe('CLOSED');
    expect(breaker.canRequest()).toBe(true);
  });

  it('re-opens when the half-open trial request fails', () => {
    let clock = 0;
    const breaker = new CircuitBreaker({
      failureThreshold: 2,
      windowMs: 5000,
      openDurationMs: 10_000,
      now: () => clock,
    });

    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.getState()).toBe('OPEN');

    clock += 10_000;
    expect(breaker.canRequest()).toBe(true);
    breaker.recordFailure();
    expect(breaker.getState()).toBe('OPEN');
    expect(breaker.canRequest()).toBe(false);
  });

  it('ignores old failures outside the sliding window', () => {
    let clock = 0;
    const breaker = new CircuitBreaker({
      failureThreshold: 3,
      windowMs: 10_000,
      openDurationMs: 15_000,
      now: () => clock,
    });

    breaker.recordFailure();
    breaker.recordFailure();
    clock += 11_000;
    breaker.recordFailure();
    expect(breaker.getState()).toBe('CLOSED');
  });
});
