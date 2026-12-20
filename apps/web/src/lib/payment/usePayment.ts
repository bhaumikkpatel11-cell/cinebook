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

export interface UsePaymentOptions {
  bookingId: string;
  onConfirmed?: () => void;
  onBookingStateChange?: () => void;
}

const POLL_FAST_MS = 1000;
const POLL_SLOW_MS = 3000;
const SLOW_AFTER_MS = 15_000;
const MAX_POLL_MS = 45_000;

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

export function usePayment({ bookingId, onConfirmed, onBookingStateChange }: UsePaymentOptions) {
  const [phase, setPhase] = useState<PaymentPhase>('idle');
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeUuid());
  const [payment, setPayment] = useState<PaymentItem | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [step, setStep] = useState<1 | 2 | 3>(1);

  const reuseKeyRef = useRef(false);
  const activeKeyRef = useRef(idempotencyKey);
  activeKeyRef.current = idempotencyKey;

  const pollTimerRef = useRef<number | null>(null);
  const pollStartedAtRef = useRef<number>(0);
  const unmountedRef = useRef(false);
  const onConfirmedRef = useRef(onConfirmed);
  onConfirmedRef.current = onConfirmed;
  const onBookingChangeRef = useRef(onBookingStateChange);
  onBookingChangeRef.current = onBookingStateChange;

  const clearPoll = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      clearPoll();
    };
  }, [clearPoll]);

  const startPolling = useCallback(
    (paymentId: string) => {
      clearPoll();
      setPhase('processing');
      setStep(2);
      setErrorMessage(null);
      pollStartedAtRef.current = Date.now();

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
            clearPoll();
            setStep(3);
            setPhase('confirmed');
            onConfirmedRef.current?.();
            return;
          }

          if (
            booking.status === 'EXPIRED' &&
            (pay.status === 'SUCCEEDED' ||
              pay.status === 'REFUND_PENDING' ||
              pay.status === 'REFUNDED')
          ) {
            clearPoll();
            setPhase('late_refund');
            return;
          }

          if (pay.status === 'FAILED' || booking.status === 'FAILED') {
            clearPoll();
            setPhase('declined');
            return;
          }

          if (booking.status === 'EXPIRED') {
            clearPoll();
            setPhase('expired');
            return;
          }
        } catch {
          // Keep polling on transient read errors up to the 45s cap.
        }

        const nextElapsed = Date.now() - pollStartedAtRef.current;
        if (nextElapsed >= MAX_POLL_MS) {
          clearPoll();
          setPhase('timeout');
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
    [bookingId, clearPoll],
  );

  const resumeExistingPayment = useCallback(
    (existing: PaymentItem) => {
      setPayment(existing);
      if (existing.status === 'FAILED') {
        setPhase('declined');
        return;
      }
      if (
        existing.status === 'SUCCEEDED' ||
        existing.status === 'REFUND_PENDING' ||
        existing.status === 'REFUNDED' ||
        existing.status === 'PROCESSING' ||
        existing.status === 'CREATED'
      ) {
        startPolling(existing.id);
      }
    },
    [startPolling],
  );

  const submit = useCallback(
    async (scenario: PaymentScenario) => {
      setPhase('submitting');
      setErrorMessage(null);
      setStep(1);

      let key = activeKeyRef.current;
      if (!reuseKeyRef.current) {
        // Keep the initial displayed key on first attempt, rotate on fresh retries after errors.
        key = activeKeyRef.current;
      }

      try {
        const res = await apiFetch('/payments', {
          method: 'POST',
          headers: { 'Idempotency-Key': key },
          body: { bookingId, scenario },
          schema: CreatePaymentItemResponse,
        });
        reuseKeyRef.current = false;
        setPayment(res.payment);
        startPolling(res.payment.id);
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
              startPolling(details.paymentId);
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
    setPhase,
    step,
    payment,
    errorMessage,
    idempotencyKey,
    submit,
    resumeExistingPayment,
    rotateKey,
    clearPoll,
  };
}
