import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, DotHeading, Modal, useToastStore } from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { AdminMoviesListSchema, type AdminMovieItem } from './types';

export function MoviesSection() {
  const queryClient = useQueryClient();
  const pushToast = useToastStore((s) => s.push);

  const [editing, setEditing] = useState<AdminMovieItem | null>(null);
  const [title, setTitle] = useState('');
  const [overview, setOverview] = useState('');
  const [status, setStatus] = useState<'NOW_SHOWING' | 'COMING_SOON' | 'ARCHIVED'>('NOW_SHOWING');
  const [runtimeMin, setRuntimeMin] = useState(120);
  const [genresText, setGenresText] = useState('');
  const [version, setVersion] = useState(1);
  const [saving, setSaving] = useState(false);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const moviesQuery = useQuery({
    queryKey: ['admin', 'movies'],
    queryFn: ({ signal }) => apiFetch('/admin/movies', { schema: AdminMoviesListSchema, signal }),
  });

  const openEdit = (movie: AdminMovieItem) => {
    setEditing(movie);
    setTitle(movie.title);
    setOverview(movie.overview ?? '');
    setStatus(movie.status);
    setRuntimeMin(movie.runtimeMin);
    setGenresText(movie.genres.join(', '));
    setVersion(movie.version);
    setConflictMsg(null);
    setErrorMsg(null);
  };

  const handleReloadEditing = async () => {
    const fresh = await moviesQuery.refetch();
    const updated = fresh.data?.items.find((m) => m.id === editing?.id);
    if (updated) {
      openEdit(updated);
      pushToast('Reloaded latest movie data.', 'info');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    setConflictMsg(null);
    setErrorMsg(null);

    try {
      await apiFetch(`/admin/movies/${editing.id}`, {
        method: 'PATCH',
        body: {
          version,
          title: title.trim(),
          overview: overview.trim() || null,
          status,
          runtimeMin: Number(runtimeMin),
          genres: genresText
            .split(',')
            .map((g) => g.trim())
            .filter(Boolean),
        },
      });
      pushToast('Movie updated.', 'success');
      setEditing(null);
      await queryClient.invalidateQueries({ queryKey: ['admin', 'movies'] });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        setConflictMsg('Someone else changed this movie. Reload to see their changes.');
      } else {
        setErrorMsg(err instanceof ApiError ? err.message : 'Could not update movie.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div>
        <DotHeading as="h1" className="text-3xl sm:text-4xl">
          MOVIES
        </DotHeading>
        <p className="mt-1 text-xs text-muted">
          Optimistic locking protects edits against simultaneous updates across tabs
        </p>
      </div>

      <Card radius="md" className="min-w-0 p-5">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line text-muted">
                <th className="pb-2.5 pr-4 font-medium">Title</th>
                <th className="pb-2.5 pr-4 font-medium">Status</th>
                <th className="pb-2.5 pr-4 font-medium">Runtime</th>
                <th className="pb-2.5 pr-4 font-medium">Genres</th>
                <th className="pb-2.5 pr-4 font-medium">Version</th>
                <th className="pb-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {(moviesQuery.data?.items ?? []).map((movie) => (
                <tr key={movie.id} className="border-b border-line/60 last:border-b-0">
                  <td className="py-3 pr-4 font-semibold text-text">{movie.title}</td>
                  <td className="py-3 pr-4 font-mono text-muted">{movie.status}</td>
                  <td className="py-3 pr-4 font-mono text-text">{movie.runtimeMin} min</td>
                  <td className="py-3 pr-4 text-muted">{movie.genres.join(', ') || '—'}</td>
                  <td className="py-3 pr-4 font-mono text-muted">v{movie.version}</td>
                  <td className="py-3 text-right">
                    <Button variant="outline" size="md" onClick={() => openEdit(movie)}>
                      Edit
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal
        open={Boolean(editing)}
        title={`Edit movie${editing ? ` · v${version}` : ''}`}
        maxWidthClass="max-w-lg"
        onClose={() => setEditing(null)}
      >
        <form onSubmit={(e) => void handleSave(e)} className="flex flex-col gap-4">
          {conflictMsg ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-amber/60 bg-amber/10 p-3 text-xs text-amber-ink"
            >
              <span>{conflictMsg}</span>
              <Button variant="outline" size="md" onClick={() => void handleReloadEditing()}>
                Reload
              </Button>
            </div>
          ) : null}
          {errorMsg ? (
            <p role="alert" className="text-xs text-red">
              {errorMsg}
            </p>
          ) : null}

          <label className="flex flex-col gap-1 text-xs text-muted">
            Title
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs text-muted">
            Overview
            <textarea
              rows={3}
              value={overview}
              onChange={(e) => setOverview(e.target.value)}
              className="rounded-[12px] border border-line-strong bg-bg px-3 py-2 text-sm text-text"
            />
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-muted">
              Status
              <select
                value={status}
                onChange={(e) =>
                  setStatus(e.target.value as 'NOW_SHOWING' | 'COMING_SOON' | 'ARCHIVED')
                }
                className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
              >
                <option value="NOW_SHOWING">NOW_SHOWING</option>
                <option value="COMING_SOON">COMING_SOON</option>
                <option value="ARCHIVED">ARCHIVED</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted">
              Runtime (min)
              <input
                type="number"
                min={30}
                max={400}
                required
                value={runtimeMin}
                onChange={(e) => setRuntimeMin(Number(e.target.value))}
                className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
              />
            </label>
          </div>

          <label className="flex flex-col gap-1 text-xs text-muted">
            Genres (comma-separated)
            <input
              type="text"
              value={genresText}
              onChange={(e) => setGenresText(e.target.value)}
              className="min-h-11 rounded-[12px] border border-line-strong bg-bg px-3 text-sm text-text"
            />
          </label>

          <div className="flex justify-end gap-3 pt-2">
            <Button variant="outline" size="md" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" variant="accent" size="md" disabled={saving}>
              {saving ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
