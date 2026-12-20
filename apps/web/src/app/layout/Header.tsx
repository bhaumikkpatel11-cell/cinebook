import { useEffect, useRef, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { Button, Logo, useToastStore } from '@/design/components';
import { apiFetch } from '@/lib/api/client';
import { clearProactiveRefresh } from '@/lib/auth/refresh';
import { useAuthStore } from '@/lib/auth/store';
import { getInitials } from '@/lib/format';
import { filterNavItems, type NavItem } from '@/app/registry';
import { NavLinks } from './NavLinks';
import { ThemeToggle } from './ThemeToggle';

export function Header({ navItems }: { navItems: NavItem[] }) {
  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);
  const clearSession = useAuthStore((s) => s.clearSession);
  const pushToast = useToastStore((s) => s.push);
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const mobileNavRef = useRef<HTMLDivElement>(null);

  const visibleNav = filterNavItems(navItems, {
    authenticated: status === 'authenticated',
    role: user?.role ?? null,
  });

  useEffect(() => {
    if (!menuOpen && !mobileNavOpen) return;
    const onClick = (e: MouseEvent) => {
      if (menuOpen && menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      if (
        mobileNavOpen &&
        mobileNavRef.current &&
        !mobileNavRef.current.contains(e.target as Node)
      ) {
        setMobileNavOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        setMobileNavOpen(false);
      }
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen, mobileNavOpen]);

  const handleSignOut = async () => {
    setMenuOpen(false);
    try {
      await apiFetch('/auth/logout', { method: 'POST', skipAuthRetry: true });
    } catch {
      // Always clear local session even if logout network call fails.
    }
    clearProactiveRefresh();
    clearSession();
    pushToast('Signed out', 'info');
    navigate('/');
  };

  return (
    <header className="w-full border-b border-line/60 bg-bg/85 backdrop-blur-sm">
      <div className="mx-auto flex h-[72px] max-w-[1200px] flex-nowrap items-center justify-between gap-2 px-4 sm:h-[76px] sm:gap-3 sm:px-8">
        <Link
          to="/"
          className="inline-flex min-h-11 shrink-0 items-center rounded-full focus-visible:outline-2"
        >
          <Logo />
        </Link>

        <div className="flex shrink-0 flex-nowrap items-center gap-2 sm:gap-3">
          <NavLinks items={navItems} />

          {visibleNav.length > 0 ? (
            <div className="relative sm:hidden" ref={mobileNavRef}>
              <button
                type="button"
                aria-label="Open navigation menu"
                aria-expanded={mobileNavOpen}
                onClick={() => setMobileNavOpen((o) => !o)}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-line bg-surface text-text hover:bg-surface-2 cursor-pointer"
              >
                {mobileNavOpen ? (
                  <X className="h-4 w-4" aria-hidden />
                ) : (
                  <Menu className="h-4 w-4" aria-hidden />
                )}
              </button>
              {mobileNavOpen ? (
                <nav
                  aria-label="Mobile navigation"
                  className="absolute right-0 z-40 mt-2 flex w-48 flex-col rounded-[18px] border border-line-strong bg-surface p-2 shadow-xl"
                >
                  {visibleNav.map((item) => (
                    <Link
                      key={item.to}
                      to={item.to}
                      onClick={() => setMobileNavOpen(false)}
                      className="flex min-h-11 items-center rounded-[12px] px-3 text-sm font-medium text-text hover:bg-surface-2"
                    >
                      {item.label}
                    </Link>
                  ))}
                </nav>
              ) : null}
            </div>
          ) : null}

          <ThemeToggle />

          {status === 'authenticated' && user ? (
            <div className="relative shrink-0" ref={menuRef}>
              <button
                type="button"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={`Account menu for ${user.name}`}
                onClick={() => setMenuOpen((o) => !o)}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-line-strong bg-surface font-mono text-xs font-semibold text-text hover:bg-surface-2 cursor-pointer"
              >
                {getInitials(user.name)}
              </button>

              {menuOpen ? (
                <div
                  role="menu"
                  className="absolute right-0 z-40 mt-2 w-56 rounded-[18px] border border-line-strong bg-surface p-2 shadow-xl"
                >
                  <div className="border-b border-line px-3 py-2">
                    <p className="truncate text-sm font-semibold text-text">{user.name}</p>
                    <p className="truncate text-xs text-muted">{user.email}</p>
                  </div>
                  <Link
                    role="menuitem"
                    to="/bookings"
                    onClick={() => setMenuOpen(false)}
                    className="mt-1 flex min-h-11 items-center rounded-[12px] px-3 text-sm text-text hover:bg-surface-2"
                  >
                    My bookings
                  </Link>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleSignOut}
                    className="flex min-h-11 w-full items-center rounded-[12px] px-3 text-left text-sm text-red hover:bg-surface-2 cursor-pointer"
                  >
                    Sign out
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <Button asChild variant="primary" size="md" className="shrink-0 whitespace-nowrap">
              <Link to="/login">Sign in</Link>
            </Button>
          )}
        </div>
      </div>
    </header>
  );
}
