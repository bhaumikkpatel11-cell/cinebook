export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  failureThreshold?: number;
  windowMs?: number;
  openDurationMs?: number;
  now?: () => number;
}

export class CircuitBreaker {
  private state: BreakerState = 'CLOSED';
  private failures: number[] = [];
  private openedAt = 0;
  private halfOpenInFlight = false;

  private readonly failureThreshold: number;
  private readonly windowMs: number;
  private readonly openDurationMs: number;
  private readonly now: () => number;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = options.failureThreshold ?? 5;
    this.windowMs = options.windowMs ?? 10_000;
    this.openDurationMs = options.openDurationMs ?? 15_000;
    this.now = options.now ?? (() => Date.now());
  }

  getState(): BreakerState {
    const t = this.now();
    if (this.state === 'OPEN' && t - this.openedAt >= this.openDurationMs) {
      return 'HALF_OPEN';
    }
    return this.state;
  }

  canRequest(): boolean {
    const t = this.now();
    if (this.state === 'CLOSED') {
      return true;
    }

    if (this.state === 'OPEN') {
      if (t - this.openedAt >= this.openDurationMs) {
        this.state = 'HALF_OPEN';
        this.halfOpenInFlight = true;
        return true;
      }
      return false;
    }

    // HALF_OPEN: allow exactly 1 trial request at a time.
    if (!this.halfOpenInFlight) {
      this.halfOpenInFlight = true;
      return true;
    }
    return false;
  }

  recordSuccess(): void {
    this.state = 'CLOSED';
    this.failures = [];
    this.halfOpenInFlight = false;
  }

  recordFailure(): void {
    const t = this.now();
    if (this.state === 'HALF_OPEN') {
      this.state = 'OPEN';
      this.openedAt = t;
      this.halfOpenInFlight = false;
      return;
    }

    this.failures = this.failures.filter((ts) => t - ts <= this.windowMs);
    this.failures.push(t);
    if (this.failures.length >= this.failureThreshold) {
      this.state = 'OPEN';
      this.openedAt = t;
      this.failures = [];
    }
  }
}
