import { useCallback, useMemo, useState } from 'react';
import type { PricedTier, ScreenLayout } from '@cinebook/contracts/catalog';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SeatMap } from './SeatMap';

const layout: ScreenLayout = {
  rows: ['A', 'B'],
  seatsPerRow: 5,
  aisleAfter: [2],
  tiers: [
    { name: 'CLASSIC', rows: ['A'], price: 20000 },
    { name: 'PRIME', rows: ['B'], price: 32000 },
  ],
  blocked: ['A1'],
};

const tiers: PricedTier[] = [
  { name: 'CLASSIC', rows: ['A'], pricePaise: 20000 },
  { name: 'PRIME', rows: ['B'], pricePaise: 32000 },
];

describe('SeatMap', () => {
  it('1. renders rows, aisles, tier labels & prices; blocked seats are not focusable', () => {
    const { container } = render(
      <SeatMap
        layout={layout}
        tiers={tiers}
        bookedSet={new Set(['B5'])}
        heldSet={new Set(['B4'])}
        selectedSet={new Set()}
        onToggleSeat={() => undefined}
      />,
    );

    expect(screen.getByText('CLASSIC')).toBeInTheDocument();
    expect(screen.getByText('₹200')).toBeInTheDocument();
    expect(screen.getByText('PRIME')).toBeInTheDocument();
    expect(screen.getByText('₹320')).toBeInTheDocument();
    expect(container.querySelector('[data-seat-blocked="A1"]')).toBeInTheDocument();
    expect(container.querySelector('[data-seat-cell="A1"]')).toBeNull();
    expect(container.querySelector('[data-seat-cell="A2"]')).toHaveAttribute('tabindex', '0');
  });

  it('2. supports arrow navigation skipping aisles/blocked, Home/End, and Space toggling', () => {
    const onToggle = vi.fn();
    const { container } = render(
      <SeatMap
        layout={layout}
        tiers={tiers}
        bookedSet={new Set()}
        heldSet={new Set()}
        selectedSet={new Set()}
        onToggleSeat={onToggle}
      />,
    );

    const a2 = container.querySelector('[data-seat-cell="A2"]') as HTMLElement;
    const a3 = container.querySelector('[data-seat-cell="A3"]') as HTMLElement;
    const a5 = container.querySelector('[data-seat-cell="A5"]') as HTMLElement;
    const b2 = container.querySelector('[data-seat-cell="B2"]') as HTMLElement;

    a2.focus();
    fireEvent.keyDown(a2, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(a3);

    fireEvent.keyDown(a3, { key: 'End' });
    expect(document.activeElement).toBe(a5);

    fireEvent.keyDown(a5, { key: 'Home' });
    expect(document.activeElement).toBe(a2);

    fireEvent.keyDown(a2, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(b2);

    fireEvent.keyDown(b2, { key: ' ' });
    expect(onToggle).toHaveBeenCalledWith('B2');
  });

  it('4. toggling one seat re-renders ONLY that memoized SeatCell', () => {
    const counts = new Map<string, number>();
    const onRender = (code: string) => {
      counts.set(code, (counts.get(code) ?? 0) + 1);
    };

    const bigLayout: ScreenLayout = {
      rows: ['A', 'B', 'C', 'D', 'E'],
      seatsPerRow: 10,
      aisleAfter: [5],
      tiers: [{ name: 'PRIME', rows: ['A', 'B', 'C', 'D', 'E'], price: 32000 }],
      blocked: [],
    };
    const bigTiers: PricedTier[] = [
      { name: 'PRIME', rows: ['A', 'B', 'C', 'D', 'E'], pricePaise: 32000 },
    ];

    function Harness() {
      const [selected, setSelected] = useState<string[]>([]);
      const bookedSet = useMemo(() => new Set<string>(), []);
      const heldSet = useMemo(() => new Set<string>(), []);
      const selectedSet = useMemo(() => new Set(selected), [selected]);
      const toggle = useCallback((code: string) => {
        setSelected((prev) =>
          prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
        );
      }, []);
      return (
        <SeatMap
          layout={bigLayout}
          tiers={bigTiers}
          bookedSet={bookedSet}
          heldSet={heldSet}
          selectedSet={selectedSet}
          onToggleSeat={toggle}
          onSeatRender={onRender}
        />
      );
    }

    const { container } = render(<Harness />);
    counts.clear();

    const btn = container.querySelector('[data-seat-cell="C4"] button') as HTMLButtonElement;
    fireEvent.click(btn);

    const rerendered = Array.from(counts.entries())
      .filter(([, count]) => count > 0)
      .map(([code]) => code);
    expect(rerendered).toEqual(['C4']);
  });
});
