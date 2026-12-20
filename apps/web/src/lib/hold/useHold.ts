import { useCallback, useRef, useState } from 'react';
import { BookingDto, HoldResponse } from '@cinebook/contracts/booking';
import { useToastStore } from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { isApiError } from '@/lib/api/errors';
import { useSeatSelectionStore } from './selection';
import { useHoldStore } from './store';

function makeKey(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `00000000-0000-4000-8000-${String(Date.now()).padStart(12, '0').slice(-12)}`;
}

export interface UseHoldOptions {
  showId: string;
  onRefetchSeats: () => Promise<unknown>;
  onSeatsTaken?: (seats: string[]) => void;
}

export function useHold({ showId, onRefetchSeats, onSeatsTaken }: UseHoldOptions) {
  const [holding, setHolding] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const attemptRef = useRef<{ signature: string; key: string } | null>(null);

  const setHold = useHoldStore((s) => s.setHold);
  const clearHold = useHoldStore((s) => s.clearHold);
  const removeSeats = useSeatSelectionStore((s) => s.removeSeats);
  const clearShow = useSeatSelectionStore((s) => s.clearShow);
  const pushToast = useToastStore((s) => s.push);

  const holdSeats = useCallback(
    async (seats: string[]) => {
      if (seats.length === 0) return null;
      const sorted = [...seats].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const signature = `${showId}:${sorted.join(',')}`;

      // Reuse the same Idempotency-Key across retries of the identical attempt.
      let key: string;
      if (attemptRef.current && attemptRef.current.signature === signature) {
        key = attemptRef.current.key;
      } else {
        key = makeKey();
        attemptRef.current = { signature, key };
      }

      setHolding(true);
      try {
        const res = await apiFetch('/bookings/hold', {
          method: 'POST',
          headers: { 'Idempotency-Key': key },
          body: { showId, seats: sorted },
          schema: HoldResponse,
        });

        // Attempt succeeded; reset key for any future attempt.
        attemptRef.current = null;
        setHold({
          bookingId: res.booking.id,
          showId: res.booking.showId,
          seats: res.booking.seats,
          totalPaise: res.booking.totalPaise,
          expiresAt: res.booking.expiresAt,
          serverNow: res.serverNow,
        });
        clearShow(showId);
        void onRefetchSeats();
        return res;
      } catch (err) {
        if (isApiError(err)) {
          if (err.status === 409 && err.code === 'SEAT_TAKEN') {
            attemptRef.current = null;
            const details = err.details as { seats?: unknown } | undefined;
            const taken = Array.isArray(details?.seats) ? details.seats.map(String) : sorted;
            removeSeats(showId, taken);
            onSeatsTaken?.(taken);
            pushToast(
              `${taken.join(', ')} ${taken.length === 1 ? 'was' : 'were'} just taken. Pick another seat.`,
              'error',
            );
            void onRefetchSeats();
            return null;
          }

          if (err.status === 409 && err.code === 'ACTIVE_HOLD_EXISTS') {
            attemptRef.current = null;
            const details = err.details as { bookingId?: unknown } | undefined;
            const existingId =
              typeof details?.bookingId === 'string' ? details.bookingId : undefined;
            if (existingId) {
              try {
                const existing = await apiFetch(`/bookings/${existingId}`, {
                  schema: BookingDto,
                });
                setHold({
                  bookingId: existing.id,
                  showId: existing.showId,
                  seats: existing.seats,
                  totalPaise: existing.totalPaise,
                  expiresAt: existing.expiresAt,
                  serverNow: new Date().toISOString(),
                  note: 'You already have seats held for this show.',
                });
                clearShow(showId);
                void onRefetchSeats();
                return null;
              } catch {
                // Fall through to generic message below.
              }
            }
            pushToast('You already have seats held for this show.', 'error');
            return null;
          }

          if (err.status === 409 && err.code === 'BOOKING_CLOSED') {
            attemptRef.current = null;
            pushToast('Booking for this show has closed.', 'error');
            return null;
          }

          if (err.status === 429) {
            const sec = err.retryAfterSec ?? 60;
            pushToast(`Too many attempts. Try again in ${sec} s.`, 'error');
            return null;
          }

          pushToast(`${err.message}${err.requestId ? ` (${err.requestId})` : ''}`, 'error');
          return null;
        }

        // Network error / timeout: keep attemptRef intact so retry reuses the same Idempotency-Key.
        pushToast('Network error. Please retry — your attempt key is preserved.', 'error');
        return null;
      } finally {
        setHolding(false);
      }
    },
    [showId, setHold, clearShow, removeSeats, onSeatsTaken, onRefetchSeats, pushToast],
  );

  const releaseHold = useCallback(
    async (bookingId: string) => {
      setReleasing(true);
      try {
        await apiFetch(`/bookings/${bookingId}/hold`, { method: 'DELETE' });
        attemptRef.current = null;
        clearHold(showId);
        clearShow(showId);
        pushToast('Seats released', 'info');
        await onRefetchSeats();
        return true;
      } catch (err) {
        if (isApiError(err)) {
          if (err.status === 404 || err.code === 'INVALID_STATE') {
            clearHold(showId);
            await onRefetchSeats();
            return true;
          }
          pushToast(`${err.message}${err.requestId ? ` (${err.requestId})` : ''}`, 'error');
        } else {
          pushToast('Could not release seats. Please try again.', 'error');
        }
        return false;
      } finally {
        setReleasing(false);
      }
    },
    [showId, clearHold, clearShow, onRefetchSeats, pushToast],
  );

  return { holdSeats, releaseHold, holding, releasing };
}
