import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RaceGrid } from './RaceGrid';

describe('RaceGrid', () => {
  it('renders canvas with accessible summary and single winner overlay dot', () => {
    const states = Array.from({ length: 100 }, (_, i) =>
      i === 7 ? 'success' : i < 20 ? 'rejected' : 'idle',
    ) as Array<'idle' | 'success' | 'rejected'>;

    const { container } = render(<RaceGrid states={states} columns={20} ariaLabel="Demo race" />);
    const img = screen.getByRole('img', {
      name: 'Demo race: 1 succeeded, 19 rejected, 80 pending',
    });
    expect(img).toBeInTheDocument();
    expect(container.querySelector('canvas')).toBeInTheDocument();
    expect(screen.getByTestId('race-winner-dot')).toBeInTheDocument();
  });

  it('omits winner overlay when no dot has succeeded', () => {
    render(<RaceGrid states={['idle', 'rejected']} columns={2} />);
    expect(screen.queryByTestId('race-winner-dot')).not.toBeInTheDocument();
  });
});
