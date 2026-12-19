import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PIXEL_CHECK_MAP, PixelCheck } from './PixelCheck';

describe('PixelCheck', () => {
  it('renders the exact 9x9 cutout circle map with 57 green dots and 24 transparent cells', () => {
    const expectedGreen = PIXEL_CHECK_MAP.join('').match(/#/g)?.length ?? 0;
    expect(expectedGreen).toBe(57);

    const { container } = render(<PixelCheck />);
    expect(screen.getByRole('img', { name: 'Booking confirmed' })).toBeInTheDocument();

    const greenDots = container.querySelectorAll('[data-dot="green"]');
    const emptyCells = container.querySelectorAll('[data-dot="empty"]');
    expect(greenDots).toHaveLength(expectedGreen);
    expect(emptyCells).toHaveLength(81 - expectedGreen);
  });
});
