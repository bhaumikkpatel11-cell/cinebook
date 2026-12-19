export function Logo({ className = '' }: { className?: string }) {
  const dots = [1, 1, 0, 1, 1, 1, 1, 1, 0];
  return (
    <span className={['inline-flex items-center gap-2.5', className].filter(Boolean).join(' ')}>
      <span aria-hidden="true" className="grid grid-cols-3 gap-[3px]">
        {dots.map((on, i) => (
          <span
            key={i}
            className="h-[5px] w-[5px] rounded-full"
            style={{
              backgroundColor: 'var(--cb-text)',
              opacity: on ? 1 : 0.25,
            }}
          />
        ))}
      </span>
      <span className="font-dot text-lg font-black uppercase tracking-wider text-text">
        CINEBOOK
      </span>
    </span>
  );
}
