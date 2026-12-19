export type RaceDotState = 'idle' | 'success' | 'rejected';

export interface RaceGridProps {
  states: RaceDotState[];
  columns?: number;
  ariaLabel?: string;
}

const COLOR_BY_STATE: Record<RaceDotState, string> = {
  idle: 'var(--cb-surface-2)',
  success: 'var(--cb-green)',
  rejected: 'var(--cb-red)',
};

export function RaceGrid({
  states,
  columns = 50,
  ariaLabel = 'Concurrent booking race grid',
}: RaceGridProps) {
  const successCount = states.filter((s) => s === 'success').length;
  const rejectedCount = states.filter((s) => s === 'rejected').length;

  return (
    <div
      role="img"
      aria-label={`${ariaLabel}: ${successCount} succeeded, ${rejectedCount} rejected, ${states.length - successCount - rejectedCount} pending`}
      className="grid gap-[3px]"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {states.map((state, idx) => (
        <span
          key={idx}
          className="aspect-square rounded-full transition-colors duration-150"
          style={{
            backgroundColor: COLOR_BY_STATE[state],
            boxShadow: state === 'success' ? '0 0 8px rgba(61, 220, 132, 0.8)' : undefined,
          }}
        />
      ))}
    </div>
  );
}
