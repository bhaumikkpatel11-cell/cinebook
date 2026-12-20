import { NavLink } from 'react-router';
import { filterNavItems, type NavItem } from '@/app/registry';
import { useAuthStore } from '@/lib/auth/store';

export function NavLinks({ items }: { items: NavItem[] }) {
  const user = useAuthStore((s) => s.user);
  const status = useAuthStore((s) => s.status);
  const visible = filterNavItems(items, {
    authenticated: status === 'authenticated',
    role: user?.role ?? null,
  });

  return (
    <nav aria-label="Primary" className="hidden items-center gap-1 sm:flex sm:gap-2">
      {visible.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.to === '/'}
          className={({ isActive }) =>
            [
              'inline-flex min-h-11 items-center whitespace-nowrap rounded-full px-3 text-sm font-medium transition',
              isActive ? 'text-text font-semibold' : 'text-muted hover:text-text',
            ].join(' ')
          }
        >
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}
