import { useCallback, useEffect, useRef, useState } from 'react';
import { BookingDto } from '@cinebook/contracts/booking';
import { PaymentDto, type PaymentScenario } from '@cinebook/contracts/payment';
import { z } from 'zod';
import { apiFetch } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';

const PaymentItemSchema = PaymentDto.extend({ currency: z.string() });
const CreatePaymentItemResponse = z.object({ payment: PaymentItemSchema });
export type PaymentItem = z.infer<typeof PaymentItemSchema>;

export type PaymentPhase =
  | 'idle'
  | 'submitting'
  | 'processing'
  | 'confirmed'
  | 'declined'
  | 'late_refund'
  | 'timeout'
  | 'provider_unavailable'
  | 'expired';

export interface UseCheckoutPaymentOptions {
  bookingId: string;
  onConfirmed?: () => void;
  onTerminalState?: (phase: PaymentPhase) => void;
  onBookingStateChange?: () => void;
}

const POLL_FAST_MS = 1000;
const POLL_SLOW_MS = 3000;
const SLOW_AFTER_MS = 15_000;
const LOST_RECOVERY_AFTER_MS = 30_000;
const MAX_POLL_DEFAULT_MS = 45_000;
const MAX_POLL_LOST_MS = 120_000;

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return '00000000-0000-4000-8000-' + String(Date.now()).padStart(12, '0').slice(-12);
}

function isNetworkOrTimeoutError(err: unknown): boolean {
  if (err instanceof ApiError) {
    return err.status === 0 || err.status === 504;
  }
  return (
    err instanceof TypeError || (err instanceof Error && /abort|timeout|network/i.test(err.message))
  );
}

export function useCheckoutPayment({
  bookingId,
  onConfirmed,
  onTerminalState,
  onBookingStateChange,
}: UseCheckoutPaymentOptions) {
  const [phase, setPhase] = useState<PaymentPhase>('idle');
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeUuid());
  const [payment, setPayment] = useState<PaymentItem | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [activeScenario, setActiveScenario] = useState<PaymentScenario>('ok');
  const [recoveringViaReconcile, setRecoveringViaReconcile] = useState(false);

  const reuseKeyRef = useRef(false);
  const activeKeyRef = useRef(idempotencyKey);
  activeKeyRef.current = idempotencyKey;

  const pollTimerRef = useRef<number | null>(null);
  const recoveryTimerRef = useRef<number | null>(null);
  const pollStartedAtRef = useRef<number>(0);
  const unmountedRef = useRef(false);
  const onConfirmedRef = useRef(onConfirmed);
  onConfirmedRef.current = onConfirmed;
  const onTerminalRef = useRef(onTerminalState);
  onTerminalRef.current = onTerminalState;
  const onBookingChangeRef = useRef(onBookingStateChange);
  onBookingChangeRef.current = onBookingStateChange;

  const clearTimers = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (recoveryTimerRef.current !== null) {
      window.clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      clearTimers();
    };
  }, [clearTimers]);

  const finishTerminal = useCallback(
    (nextPhase: PaymentPhase) => {
      clearTimers();
      setPhase(nextPhase);
      onTerminalRef.current?.(nextPhase);
    },
    [clearTimers],
  );

  const startPolling = useCallback(
    (paymentId: string, scenario: PaymentScenario) => {
      clearTimers();
      setActiveScenario(scenario);
      setRecoveringViaReconcile(false);
      setPhase('processing');
      setStep(2);
      setErrorMessage(null);
      pollStartedAtRef.current = Date.now();

      const maxPollMs = scenario === 'lost' ? MAX_POLL_LOST_MS : MAX_POLL_DEFAULT_MS;

      if (scenario === 'lost') {
        recoveryTimerRef.current = window.setTimeout(() => {
          if (!unmountedRef.current) {
            setRecoveringViaReconcile(true);
          }
        }, LOST_RECOVERY_AFTER_MS);
      }

      const tick = async () => {
        if (unmountedRef.current) return;

        try {
          const [booking, pay] = await Promise.all([
            apiFetch(`/bookings/${bookingId}`, { schema: BookingDto }),
            apiFetch(`/payments/${paymentId}`, { schema: PaymentItemSchema }),
          ]);
          if (unmountedRef.current) return;
          setPayment(pay);

          if (booking.status === 'CONFIRMED') {
            setStep(3);
            finishTerminal('confirmed');
            onConfirmedRef.current?.();
            return;
          }

          if (
            booking.status === 'EXPIRED' &&
            (pay.status === 'SUCCEEDED' ||
              pay.status === 'REFUND_PENDING' ||
              pay.status === 'REFUNDED')
          ) {
            finishTerminal('late_refund');
            return;
          }

          if (pay.status === 'FAILED' || booking.status === 'FAILED') {
            finishTerminal('declined');
            return;
          }

          if (booking.status === 'EXPIRED') {
            finishTerminal('expired');
            return;
          }
        } catch {
          // Keep polling on transient read errors up to the scenario polling cap.
        }

        const nextElapsed = Date.now() - pollStartedAtRef.current;
        if (scenario === 'lost' && nextElapsed >= LOST_RECOVERY_AFTER_MS) {
          setRecoveringViaReconcile(true);
        }
        if (nextElapsed >= maxPollMs) {
          finishTerminal('timeout');
          return;
        }

        const delay = nextElapsed >= SLOW_AFTER_MS ? POLL_SLOW_MS : POLL_FAST_MS;
        pollTimerRef.current = window.setTimeout(() => {
          void tick();
        }, delay);
      };

      pollTimerRef.current = window.setTimeout(() => {
        void tick();
      }, POLL_FAST_MS);
    },
    [bookingId, clearTimers, finishTerminal],
  );

  const resumeExistingPayment = useCallback(
    (existing: PaymentItem) => {
      setPayment(existing);
      if (existing.status === 'FAILED') {
        finishTerminal('declined');
        return;
      }
      if (
        existing.status === 'SUCCEEDED' ||
        existing.status === 'REFUND_PENDING' ||
        existing.status === 'REFUNDED' ||
        existing.status === 'PROCESSING' ||
        existing.status === 'CREATED'
      ) {
        startPolling(existing.id, existing.scenario);
      }
    },
    [finishTerminal, startPolling],
  );

  const submit = useCallback(
    async (scenario: PaymentScenario) => {
      setPhase('submitting');
      setErrorMessage(null);
      setStep(1);
      setActiveScenario(scenario);
      setRecoveringViaReconcile(false);

      const key = activeKeyRef.current;
      try {
        const res = await apiFetch('/payments', {
          method: 'POST',
          headers: { 'Idempotency-Key': key },
          body: { bookingId, scenario },
          schema: CreatePaymentItemResponse,
        });
        reuseKeyRef.current = false;
        setPayment(res.payment);
        startPolling(res.payment.id, scenario);
      } catch (err) {
        if (unmountedRef.current) return;

        if (isNetworkOrTimeoutError(err)) {
          reuseKeyRef.current = true;
          setPhase('idle');
          setErrorMessage('Network error while contacting payment service. Retry safely.');
          return;
        }

        if (err instanceof ApiError) {
          if (err.code === 'PAYMENT_EXISTS') {
            reuseKeyRef.current = false;
            const details = err.details as { paymentId?: string } | undefined;
            if (details?.paymentId) {
              startPolling(details.paymentId, scenario);
              return;
            }
            const list = await apiFetch(`/payments?bookingId=${encodeURIComponent(bookingId)}`, {
              schema: z.object({ items: z.array(PaymentItemSchema) }),
            }).catch(() => null);
            const live = list?.items.find((p) => p.status !== 'FAILED');
            if (live) {
              resumeExistingPayment(live);
              return;
            }
          }

          if (err.code === 'BOOKING_NOT_PAYABLE') {
            reuseKeyRef.current = false;
            setPhase('idle');
            onBookingChangeRef.current?.();
            return;
          }

          if (err.status === 502 || err.code === 'PROVIDER_UNAVAILABLE') {
            reuseKeyRef.current = false;
            const freshKey = makeUuid();
            setIdempotencyKey(freshKey);
            activeKeyRef.current = freshKey;
            setPhase('provider_unavailable');
            setErrorMessage('The payment provider is not responding. Try again.');
            return;
          }

          reuseKeyRef.current = false;
          setPhase('idle');
          setErrorMessage(err.message);
          return;
        }

        reuseKeyRef.current = false;
        setPhase('idle');
        setErrorMessage('Unable to start payment. Please try again.');
      }
    },
    [bookingId, resumeExistingPayment, startPolling],
  );

  const rotateKey = useCallback(() => {
    reuseKeyRef.current = false;
    const next = makeUuid();
    setIdempotencyKey(next);
    activeKeyRef.current = next;
  }, []);

  return {
    phase,
    setPhase: (next: PaymentPhase) => {
      if (
        next === 'confirmed' ||
        next === 'declined' ||
        next === 'expired' ||
        next === 'late_refund' ||
        next === 'timeout'
      ) {
        finishTerminal(next);
      } else {
        setPhase(next);
      }
    },
    step,
    payment,
    activeScenario,
    recoveringViaReconcile,
    errorMessage,
    idempotencyKey,
    submit,
    resumeExistingPayment,
    rotateKey,
    clearPoll: clearTimers,
  };
}
