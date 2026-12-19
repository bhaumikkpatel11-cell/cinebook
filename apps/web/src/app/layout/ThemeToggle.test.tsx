import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeToggle } from './ThemeToggle';
import { getInitialTheme } from '@/lib/theme';

describe('ThemeToggle', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });

  it('follows OS preference when unset', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
      matches: query.includes('light'),
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }));

    expect(getInitialTheme()).toBe('light');
  });

  it('switches data-theme and persists choice in localStorage', async () => {
    const user = userEvent.setup();
    localStorage.setItem('cb-theme', 'dark');

    render(<ThemeToggle />);
    const btn = screen.getByRole('button', { name: /Switch to light theme/i });
    await user.click(btn);

    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem('cb-theme')).toBe('light');
  });
});
