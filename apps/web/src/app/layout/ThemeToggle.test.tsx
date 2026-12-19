import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getInitialTheme, useThemeStore } from '@/lib/theme';
import { ThemeToggle } from './ThemeToggle';

describe('ThemeToggle', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.setAttribute('data-theme', 'dark');
    useThemeStore.getState().syncFromDom();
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

  it('shows sun in dark mode, moon in light mode, and stays consistent across routes', async () => {
    const user = userEvent.setup();

    const { unmount } = render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<ThemeToggle />} />
          <Route path="/about" element={<ThemeToggle />} />
        </Routes>
      </MemoryRouter>,
    );

    const darkBtn = screen.getByRole('button', { name: 'Switch to light theme' });
    expect(darkBtn.querySelector('svg.lucide-sun')).toBeInTheDocument();
    expect(darkBtn.querySelector('svg.lucide-moon')).toBeNull();

    await user.click(darkBtn);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(localStorage.getItem('cb-theme')).toBe('light');

    const lightBtn = screen.getByRole('button', { name: 'Switch to dark theme' });
    expect(lightBtn.querySelector('svg.lucide-moon')).toBeInTheDocument();
    expect(lightBtn.querySelector('svg.lucide-sun')).toBeNull();

    unmount();

    // Re-render on a second route and confirm it reads the same store state.
    render(
      <MemoryRouter initialEntries={['/about']}>
        <Routes>
          <Route path="/about" element={<ThemeToggle />} />
        </Routes>
      </MemoryRouter>,
    );

    const aboutBtn = screen.getByRole('button', { name: 'Switch to dark theme' });
    expect(aboutBtn.querySelector('svg.lucide-moon')).toBeInTheDocument();
    expect(aboutBtn.querySelector('svg.lucide-sun')).toBeNull();
  });

  it('initialises from <html data-theme> even if OS preference differs', () => {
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
    document.documentElement.setAttribute('data-theme', 'dark');
    useThemeStore.getState().syncFromDom();

    render(<ThemeToggle />);
    const btn = screen.getByRole('button', { name: 'Switch to light theme' });
    expect(btn.querySelector('svg.lucide-sun')).toBeInTheDocument();
  });
});
