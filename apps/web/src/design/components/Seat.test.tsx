import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Seat } from './Seat';

describe('Seat', () => {
  it('sets accessible labels, pressed state, disabled flags, and calls onToggle when available', async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();

    render(
      <div>
        <Seat code="F7" pricePaise={32000} state="available" onToggle={onToggle} />
        <Seat code="F8" pricePaise={32000} state="selected" onToggle={onToggle} />
        <Seat code="F9" pricePaise={32000} state="held" onToggle={onToggle} />
        <Seat code="F10" pricePaise={32000} state="sold" onToggle={onToggle} />
      </div>,
    );

    const available = screen.getByRole('button', { name: 'Seat F7, ₹320, available' });
    const selected = screen.getByRole('button', { name: 'Seat F8, ₹320, selected' });
    const held = screen.getByRole('button', { name: 'Seat F9, ₹320, held by another user' });
    const sold = screen.getByRole('button', { name: 'Seat F10, ₹320, sold' });

    expect(available).toHaveAttribute('aria-pressed', 'false');
    expect(selected).toHaveAttribute('aria-pressed', 'true');
    expect(held).toBeDisabled();
    expect(sold).toBeDisabled();

    await user.click(available);
    await user.click(held);
    await user.click(sold);

    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith('F7');
  });
});
