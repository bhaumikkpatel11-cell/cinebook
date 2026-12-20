import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, DotHeading, Modal, useToastStore } from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { formatShowTimeIst } from '@/lib/format';
import {
  AdminMoviesListSchema,
  AdminShowsListSchema,
  AdminTheatersListSchema,
  getTodayIstDateInput,
  type AdminShowItem,
} from './types';

export function ShowsSection({
  openNewInitially = false,
  onNewHandled,
}: {
  openNewInitially?: boolean;
  onNewHandled?: () => void;
}) {
  const queryClient = useQueryClient();
  const pushToast = useToastStore((s) => s.push);

  const [date, setDate] = useState(getTodayIstDateInput());
  const [theaterId, setTheaterId] = useState('');
  const [newOpen, setNewOpen] = useState(openNewInitially);
  const [cancelTarget, setCancelTarget] = useState<AdminShowItem | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // New show form state
  const [movieId, setMovieId] = useState('');
  const [screenId, setScreenId] = useState('');
  const [formDate, setFormDate] = useState(getTodayIstDateInput());
  const [formTime, setFormTime] = useState('18:30');
  const [format, setFormat] = useState<'2D' | '3D' | 'IMAX'>('2D');
  const [language, setLanguage] = useState('English');
  const [timeError, setTimeError] = useState<string | null>(null);

  if (openNewInitially && !newOpen) {
    setNewOpen(true);
    onNewHandled?.();
  }

  const theatersQuery = useQuery({
    queryKey: ['admin', 'theaters'],
    queryFn: ({ signal }) =>
      apiFetch('/admin/theaters', { schema: AdminTheatersListSchema, signal }),
  });

  const moviesQuery = useQuery({
    queryKey: ['admin', 'movies'],
    queryFn: ({ signal }) => apiFetch('/admin/movies', { schema: AdminMoviesListSchema, signal }),
  });

  const showsQuery = useQuery({
    queryKey: ['admin', 'shows', date, theaterId],
    queryFn: ({ signal }) => {
      const qs = new URLSearchParams({ date, limit: '100' });
      if (theaterId) qs.set('theaterId', theaterId);
      return apiFetch(`/admin/shows?${qs.toString()}`, { schema: AdminShowsListSchema, signal });
    },
  });

  const allScreens = (theatersQuery.data?.items ?? []).flatMap((t) =>
    t.screens.map((sc) => ({
      id: sc.id,
      label: `${t.name} (${t.cityName}) · ${sc.name}`,
    })),
  );

  const handleCreateShow = async (e: React.FormEvent) => {
    e.preventDefault();
    setTimeError(null);
    const chosenMovieId = movieId || moviesQuery.data?.items[0]?.id || '';
    const chosenScreenId = screenId || allScreens[0]?.id || '';
    if (!chosenMovieId || !chosenScreenId) {
      setTimeError('Select both a movie and a screen.');
      return;
    }

    const startsAtIso = new Date(`${formDate}T${formTime}:00+05:30`).toISOString();
    setSubmitting(true);
    try {
      await apiFetch('/admin/shows', {
        method: 'POST',
        body: {
          movieId: chosenMovieId,
          screenId: chosenScreenId,
          startsAt: startsAtIso,
          format,
          language,
        },
      });
      pushToast('Show created.', 'success');
      setNewOpen(false);
      onNewHandled?.();
      await queryClient.invalidateQueries({ queryKey: ['admin', 'shows'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SHOW_OVERLAP') {
        const conflictAt =
          err.details && typeof err.details === 'object' && 'startsAt' in err.details
            ? String((err.details as { startsAt?: string }).startsAt ?? '')
            : '';
        setTimeError(
          conflictAt
            ? `Overlaps an existing show at ${formatShowTimeIst(conflictAt)} (includes 20 min cleanup gap).`
            : 'Overlaps another scheduled show on this screen (includes 20 min cleanup gap).',
        );
      } else {
        setTimeError(err instanceof ApiError ? err.message : 'Could not create show.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelShow = async () => {
    if (!cancelTarget) return;
    setCancelError(null);
    setSubmitting(true);
    try {
      await apiFetch(`/admin/shows/${cancelTarget.id}`, {
        method: 'DELETE',
        body: { version: cancelTarget.version },
      });
      pushToast('Show cancelled.', 'success');
      setCancelTarget(null);
      await queryClient.invalidateQueries({ queryKey: ['admin', 'shows'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SHOW_HAS_BOOKINGS') {
        setCancelError(
          'This show has confirmed or pending bookings. Refund-on-show-cancel is out of scope, so cancellation is blocked.',
        );
      } else {
        setCancelError(err instanceof ApiError ? err.message : 'Could not cancel show.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <DotHeading as="h1" className="text-3xl sm:text-4xl">
            SHOWS
          </DotHeading>
          <p className="mt-1 text-xs text-muted">
            Schedule shows with automatic overlap protection (15 min ads + 20 min cleanup)
          </p>
        </div>
        <Button
          variant="primary"
          size="md"
          onClick={() => {
            setTimeError(null);
            setFormDate(date);
            setNewOpen(true);
          }}
        >
          + New show
        </Button>
      </div>

      {/* Filters */}
      <Card radius="md" className="flex flex-wrap items-end gap-4 p-4">
        <label className="flex flex-col gap-1 text-xs text-muted">
          Date (IST)
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs text-muted">
          Theater
          <select
            value={theaterId}
            onChange={(e) => setTheaterId(e.target.value)}
            className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
          >
            <option value="">All theaters</option>
            {(theatersQuery.data?.items ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.cityName})
              </option>
            ))}
          </select>
        </label>
      </Card>

      {/* Shows table */}
      <Card radius="md" className="min-w-0 p-5">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[700px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line text-muted">
                <th className="pb-2.5 pr-4 font-medium">Movie</th>
                <th className="pb-2.5 pr-4 font-medium">Theater · Screen</th>
                <th className="pb-2.5 pr-4 font-medium">Time</th>
                <th className="pb-2.5 pr-4 font-medium">Format</th>
                <th className="pb-2.5 pr-4 font-medium">Status</th>
                <th className="pb-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(showsQuery.data?.items ?? []).length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-muted">
                    {showsQuery.isLoading ? 'Loading shows…' : 'No shows match these filters.'}
                  </td>
                </tr>
              ) : (
                showsQuery.data!.items.map((show) => (
                  <tr key={show.id} className="border-b border-line/60 last:border-b-0">
                    <td className="py-3 pr-4 font-semibold text-text">{show.movieTitle}</td>
                    <td className="py-3 pr-4 text-muted">
                      {show.theaterName} · {show.screenName}
                    </td>
                    <td className="py-3 pr-4 font-mono text-text">
                      {formatShowTimeIst(show.startsAt)}
                    </td>
                    <td className="py-3 pr-4 text-muted">
                      {show.format} · {show.language}
                    </td>
                    <td className="py-3 pr-4">
                      <span
                        className={[
                          'rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase',
                          show.status === 'SCHEDULED'
                            ? 'border-green/50 bg-green/10 text-green'
                            : 'border-red/50 bg-red/10 text-red',
                        ].join(' ')}
                      >
                        {show.status}
                      </span>
                    </td>
                    <td className="py-3 text-right">
                      {show.status === 'SCHEDULED' ? (
                        <Button
                          variant="outline"
                          size="md"
                          onClick={() => {
                            setCancelError(null);
                            setCancelTarget(show);
                          }}
                          className="text-red"
                        >
                          Cancel
                        </Button>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* New Show Modal */}
      <Modal
        open={newOpen}
        title="Schedule new show"
        maxWidthClass="max-w-lg"
        onClose={() => {
          setNewOpen(false);
          onNewHandled?.();
        }}
      >
        <form onSubmit={(e) => void handleCreateShow(e)} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1 text-xs text-muted">
            Movie
            <select
              value={movieId || moviesQuery.data?.items[0]?.id || ''}
              onChange={(e) => setMovieId(e.target.value)}
              className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
            >
              {(moviesQuery.data?.items ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title} ({m.runtimeMin} min)
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs text-muted">
            Screen
            <select
              value={screenId || allScreens[0]?.id || ''}
              onChange={(e) => setScreenId(e.target.value)}
              className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
            >
              {allScreens.map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.label}
                </option>
              ))}
            </select>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-muted">
              Date (IST)
              <input
                type="date"
                required
                value={formDate}
                onChange={(e) => setFormDate(e.target.value)}
                className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted">
              Start time (IST)
              <input
                type="time"
                required
                value={formTime}
                aria-invalid={Boolean(timeError)}
                onChange={(e) => {
                  setFormTime(e.target.value);
                  setTimeError(null);
                }}
                className={[
                  'min-h-11 rounded-[12px] border bg-bg px-3 text-sm text-text',
                  timeError ? 'border-red' : 'border-line-strong',
                ].join(' ')}
              />
            </label>
          </div>
          {timeError ? (
            <p role="alert" className="text-xs font-medium text-red">
              {timeError}
            </p>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-muted">
              Format
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as '2D' | '3D' | 'IMAX')}
                className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
              >
                <option value="2D">2D</option>
                <option value="3D">3D</option>
                <option value="IMAX">IMAX</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted">
              Language
              <input
                type="text"
                required
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
              />
            </label>
          </div>

          <div className="flex justify-end gap-3 pt-2">
            <Button
              variant="outline"
              size="md"
              onClick={() => {
                setNewOpen(false);
                onNewHandled?.();
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="accent" size="md" disabled={submitting}>
              {submitting ? 'Saving…' : 'Create show'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Cancel confirmation Modal */}
      <Modal
        open={Boolean(cancelTarget)}
        title="Cancel show?"
        maxWidthClass="max-w-md"
        onClose={() => setCancelTarget(null)}
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted">
            Cancel <strong className="text-text">{cancelTarget?.movieTitle}</strong> at{' '}
            {cancelTarget ? formatShowTimeIst(cancelTarget.startsAt) : ''} (
            {cancelTarget?.theaterName} · {cancelTarget?.screenName})? Note: shows with active or
            confirmed bookings cannot be cancelled (refund-on-show-cancel is out of scope).
          </p>
          {cancelError ? (
            <p
              role="alert"
              className="rounded-[12px] border border-red/40 bg-red/10 p-3 text-xs text-red"
            >
              {cancelError}
            </p>
          ) : null}
          <div className="flex justify-end gap-3">
            <Button variant="outline" size="md" onClick={() => setCancelTarget(null)}>
              Keep show
            </Button>
            <Button
              variant="primary"
              size="md"
              disabled={submitting}
              onClick={() => void handleCancelShow()}
              className="bg-red text-[#0b0c0e]"
            >
              {submitting ? 'Checking…' : 'Confirm cancel'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
