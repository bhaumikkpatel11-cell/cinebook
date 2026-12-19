import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HoldTimer } from './HoldTimer';

describe('HoldTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('corrects clock skew with serverNow, turns red under 60s, and calls onExpire exactly once', () => {
    const clientNow = new Date('2026-12-20T12:00:00Z').getTime();
    vi.setSystemTime(clientNow);

    // Server clock is 30s ahead of client; hold expires at serverNow + 65s.
    const serverNow = '2026-12-20T12:00:30Z';
    const expiresAt = '2026-12-20T12:01:35Z';
    const onExpire = vi.fn();

    render(<HoldTimer expiresAt={expiresAt} serverNow={serverNow} onExpire={onExpire} />);

    const digits = screen.getByTestId('hold-timer-digits');
    expect(digits).toHaveTextContent('01:05');
    expect(digits.className).not.toContain('text-red');

    act(() => {
      vi.advanceTimersByTime(6_000);
    });
    expect(digits).toHaveTextContent('00:59');
    expect(digits.className).toContain('text-red');

    act(() => {
      vi.advanceTimersByTime(65_000);
    });
    expect(digits).toHaveTextContent('00:00');
    expect(onExpire).toHaveBeenCalledTimes(1);
  });
});
