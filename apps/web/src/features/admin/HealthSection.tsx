import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, DotHeading, Modal, useToastStore } from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { ApiError } from '@/lib/api/errors';
import { AdminHealthSchema, AdminStreamsSchema } from './types';

export function HealthSection() {
  const queryClient = useQueryClient();
  const pushToast = useToastStore((s) => s.push);
  const [confirmAction, setConfirmAction] = useState<{
    kind: 'replay' | 'discard';
    id: string;
    eventType: string;
  } | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const healthQuery = useQuery({
    queryKey: ['admin', 'health'],
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) => apiFetch('/admin/health', { schema: AdminHealthSchema, signal }),
  });

  const streamsQuery = useQuery({
    queryKey: ['admin', 'streams'],
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
    queryFn: ({ signal }) =>
      apiFetch('/admin/system/streams', { schema: AdminStreamsSchema, signal }),
  });

  const handleConfirm = async () => {
    if (!confirmAction) return;
    const { kind, id } = confirmAction;
    setPendingId(id);
    try {
      if (kind === 'replay') {
        await apiFetch(`/admin/system/dlq/${encodeURIComponent(id)}/replay`, { method: 'POST' });
        pushToast('DLQ event replayed to stream.', 'success');
      } else {
        await apiFetch(`/admin/system/dlq/${encodeURIComponent(id)}`, { method: 'DELETE' });
        pushToast('DLQ event discarded.', 'success');
      }
      setConfirmAction(null);
      await queryClient.invalidateQueries({ queryKey: ['admin', 'streams'] });
    } catch (err) {
      pushToast(err instanceof ApiError ? err.message : 'DLQ action failed.', 'error');
    } finally {
      setPendingId(null);
    }
  };

  const serviceRows = Object.entries(healthQuery.data ?? {}).flatMap(([name, info]) => {
    if (info.replicas && info.replicas.length > 0) {
      return info.replicas.map((r, idx) => ({
        key: `${name}-${idx}`,
        name: `${name}-${idx + 1}`,
        url: r.url,
        status: r.status,
        latencyMs: r.latencyMs,
      }));
    }
    return [{ key: name, name, url: '—', status: info.status, latencyMs: info.latencyMs }];
  });

  return (
    <div className="flex flex-col gap-6">
      <div>
        <DotHeading as="h1" className="text-3xl sm:text-4xl">
          SYSTEM HEALTH
        </DotHeading>
        <p className="mt-1 text-xs text-muted">
          Per-replica readiness, Redis Streams consumer lag, and dead-letter queue management
        </p>
      </div>

      {/* Services per replica */}
      <Card radius="md" className="min-w-0 p-5">
        <h2 className="mb-4 text-sm font-semibold text-text">Services (per replica)</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line text-muted">
                <th className="pb-2.5 pr-4 font-medium">Instance</th>
                <th className="pb-2.5 pr-4 font-medium">Endpoint</th>
                <th className="pb-2.5 pr-4 font-medium">Status</th>
                <th className="pb-2.5 text-right font-medium">Latency</th>
              </tr>
            </thead>
            <tbody>
              {serviceRows.map((row) => (
                <tr key={row.key} className="border-b border-line/60 last:border-b-0">
                  <td className="py-2.5 pr-4 font-mono font-semibold text-text">{row.name}</td>
                  <td className="py-2.5 pr-4 font-mono text-muted">{row.url}</td>
                  <td className="py-2.5 pr-4">
                    <span className="inline-flex items-center gap-1.5 font-mono uppercase">
                      <span
                        className={`h-2 w-2 rounded-full ${row.status === 'ok' ? 'bg-green' : 'bg-red'}`}
                        aria-hidden="true"
                      />
                      <span className={row.status === 'ok' ? 'text-green' : 'text-red'}>
                        {row.status}
                      </span>
                    </span>
                  </td>
                  <td className="py-2.5 text-right font-mono text-muted">{row.latencyMs} ms</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Streams table */}
      <Card radius="md" className="min-w-0 p-5">
        <h2 className="mb-4 text-sm font-semibold text-text">Redis Streams</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-line text-muted">
                <th className="pb-2.5 pr-4 font-medium">Stream</th>
                <th className="pb-2.5 pr-4 font-medium">Group</th>
                <th className="pb-2.5 pr-4 font-medium">Consumers</th>
                <th className="pb-2.5 pr-4 font-medium">Pending</th>
                <th className="pb-2.5 text-right font-medium">Lag</th>
              </tr>
            </thead>
            <tbody>
              {(streamsQuery.data?.streams ?? []).flatMap((stream) =>
                stream.groups.length === 0
                  ? [
                      <tr key={stream.name} className="border-b border-line/60">
                        <td className="py-2.5 pr-4 font-mono font-semibold text-text">
                          {stream.name} ({stream.length})
                        </td>
                        <td colSpan={4} className="py-2.5 text-muted">
                          No consumer groups registered
                        </td>
                      </tr>,
                    ]
                  : stream.groups.map((g) => (
                      <tr
                        key={`${stream.name}:${g.name}`}
                        className="border-b border-line/60 last:border-b-0"
                      >
                        <td className="py-2.5 pr-4 font-mono font-semibold text-text">
                          {stream.name} ({stream.length})
                        </td>
                        <td className="py-2.5 pr-4 font-mono text-muted">{g.name}</td>
                        <td className="py-2.5 pr-4 font-mono text-text">{g.consumers}</td>
                        <td
                          className={`py-2.5 pr-4 font-mono ${g.pending > 0 ? 'text-amber-ink' : 'text-green'}`}
                        >
                          {g.pending}
                        </td>
                        <td
                          className={`py-2.5 text-right font-mono ${g.lag > 0 ? 'text-amber-ink' : 'text-green'}`}
                        >
                          {g.lag}
                        </td>
                      </tr>
                    )),
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Dead-letter queue */}
      <Card radius="md" className="min-w-0 p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-text">Dead-letter queue (stream:dlq)</h2>
          <span className="font-mono text-xs text-muted">
            total: {streamsQuery.data?.dlqLength ?? 0}
          </span>
        </div>

        {(streamsQuery.data?.dlqEntries ?? []).length === 0 ? (
          <p className="py-6 text-center text-xs text-muted">No failed messages in DLQ.</p>
        ) : (
          <div className="flex flex-col gap-3">
            {streamsQuery.data!.dlqEntries.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-col gap-3 rounded-[16px] border border-line bg-bg/50 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1 font-mono text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-red">{entry.eventType}</span>
                    <span className="text-muted">
                      {entry.stream} · group {entry.group} · id {entry.id}
                    </span>
                  </div>
                  <p className="mt-1 truncate text-muted">{entry.error}</p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    variant="accent"
                    size="md"
                    disabled={pendingId === entry.id}
                    onClick={() =>
                      setConfirmAction({
                        kind: 'replay',
                        id: entry.id,
                        eventType: entry.eventType,
                      })
                    }
                  >
                    Replay
                  </Button>
                  <Button
                    variant="outline"
                    size="md"
                    disabled={pendingId === entry.id}
                    onClick={() =>
                      setConfirmAction({
                        kind: 'discard',
                        id: entry.id,
                        eventType: entry.eventType,
                      })
                    }
                  >
                    Discard
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(confirmAction)}
        title={confirmAction?.kind === 'replay' ? 'Replay DLQ event?' : 'Discard DLQ event?'}
        maxWidthClass="max-w-md"
        onClose={() => setConfirmAction(null)}
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted">
            {confirmAction?.kind === 'replay'
              ? `Re-publish "${confirmAction.eventType}" (${confirmAction.id}) back onto its original stream? The consumer inbox prevents double processing if it was already handled.`
              : `Permanently delete "${confirmAction?.eventType}" (${confirmAction?.id}) from stream:dlq?`}
          </p>
          <div className="flex justify-end gap-3">
            <Button variant="outline" size="md" onClick={() => setConfirmAction(null)}>
              Cancel
            </Button>
            <Button
              variant={confirmAction?.kind === 'replay' ? 'accent' : 'primary'}
              size="md"
              disabled={Boolean(pendingId)}
              onClick={() => void handleConfirm()}
            >
              {confirmAction?.kind === 'replay' ? 'Confirm replay' : 'Confirm discard'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
