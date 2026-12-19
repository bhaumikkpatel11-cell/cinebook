import { useState } from 'react';
import { Card, DotHeading } from '@/design/components';

const repoUrl = (import.meta.env.VITE_REPO_URL as string | undefined)?.trim();

export default function AboutPage() {
  const [tmdbLogoError, setTmdbLogoError] = useState(false);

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
        {tmdbLogoError ? (
          <span
            aria-label="TMDB"
            className="inline-flex w-fit items-center rounded-full border border-line-strong bg-bg px-4 py-1.5 font-dot text-lg font-black uppercase tracking-widest text-cyan"
          >
            TMDB
          </span>
        ) : (
          <img
            src="/tmdb/tmdb-logo.svg"
            alt="TMDB"
            onError={() => setTmdbLogoError(true)}
            className="h-8 w-auto self-start"
          />
        )}
        <p className="text-sm text-muted">
          This product uses the TMDB API but is not endorsed or certified by TMDB.
        </p>
        {repoUrl ? (
          <p className="text-xs text-muted">
            Source code:{' '}
            <a
              href={repoUrl}
              target="_blank"
              rel="noreferrer"
              className="text-text underline underline-offset-4"
            >
              {repoUrl.replace(/^https?:\/\//, '')}
            </a>
          </p>
        ) : null}
      </Card>
    </div>
  );
}
