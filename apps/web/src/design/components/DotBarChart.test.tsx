import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DotBarChart } from './DotBarChart';

describe('DotBarChart', () => {
  it('renders a single canvas with full aria-label summary', () => {
    const data = [
      { label: '01', value: 0 },
      { label: '02', value: 5 },
      { label: '03', value: 14 },
    ];
    const { container } = render(
      <DotBarChart data={data} maxDots={12} ariaLabel="Seat conflicts" />,
    );
    expect(
      screen.getByRole('img', { name: 'Seat conflicts. 01: 0, 02: 5, 03: 14' }),
    ).toBeInTheDocument();
    expect(container.querySelector('canvas')).toBeInTheDocument();
  });
});
