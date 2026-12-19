import { Card, DotHeading } from '@/design/components';

export default function AboutPage() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8">
      <div>
        <DotHeading as="h1" className="text-4xl sm:text-5xl">
          ABOUT CINEBOOK
        </DotHeading>
        <p className="mt-4 text-[15px] leading-relaxed text-muted">
          CineBook is a portfolio movie ticket booking platform built to solve one classic
          distributed-systems challenge: 1,000 users click the same seat at the exact same moment —
          exactly one wins, nobody is charged twice, and nothing is lost if a server crashes
          halfway.
        </p>
      </div>

      <Card className="p-6 sm:p-8">
        <DotHeading as="h2" className="text-2xl">
          HOW IT WORKS
        </DotHeading>
        <ol className="mt-4 grid grid-cols-1 gap-4 text-sm sm:grid-cols-3">
          <li className="rounded-[16px] border border-line bg-bg p-4">
            <p className="font-mono text-xs text-cyan">01 · HOLD</p>
            <p className="mt-2 font-semibold text-text">Lock seats for 5 min</p>
            <p className="mt-1 text-xs text-muted">
              Redis Lua all-or-nothing lock backed by a Postgres partial unique index.
            </p>
          </li>
          <li className="rounded-[16px] border border-line bg-bg p-4">
            <p className="font-mono text-xs text-amber">02 · PAY</p>
            <p className="mt-2 font-semibold text-text">Idempotent checkout</p>
            <p className="mt-1 text-xs text-muted">
              Every payment uses an Idempotency-Key and transitions via an outbox + Redis Streams
              saga.
            </p>
          </li>
          <li className="rounded-[16px] border border-line bg-bg p-4">
            <p className="font-mono text-xs text-green">03 · TICKET</p>
            <p className="mt-2 font-semibold text-text">Scannable QR pass</p>
            <p className="mt-1 text-xs text-muted">
              Confirmed bookings emit a notification event and render a dot-matrix QR ticket.
            </p>
          </li>
        </ol>
      </Card>

      <Card className="flex flex-col gap-4 p-6 sm:p-8">
        <DotHeading as="h2" className="text-2xl">
          TMDB ATTRIBUTION
        </DotHeading>
        <img
          src="/tmdb/tmdb-logo-placeholder.svg"
          alt="TMDB logo placeholder"
          className="h-10 w-auto self-start"
        />
        <p className="text-sm text-muted">
          This product uses the TMDB API but is not endorsed or certified by TMDB.
        </p>
        <p className="text-xs text-muted">
          Source code:{' '}
          <a
            href="https://github.com/example/cinebook"
            target="_blank"
            rel="noreferrer"
            className="text-text underline underline-offset-4"
          >
            github.com/example/cinebook
          </a>{' '}
          (placeholder URL).
        </p>
      </Card>
    </div>
  );
}
