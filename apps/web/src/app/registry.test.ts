import { describe, expect, it } from 'vitest';
import { collectFeatureRoutes, filterNavItems } from './registry';

describe('feature registry', () => {
  it('throws on duplicate route paths in dev mode', () => {
    expect(() =>
      collectFeatureRoutes(
        {
          a: { routes: [{ path: '/movies/:id', element: null }] },
          b: { routes: [{ path: '/movies/:id', element: null }] },
        },
        { isDev: true },
      ),
    ).toThrow(/Duplicate feature route path/);
  });

  it('filters nav items by authentication state and role', () => {
    const items = [
      { label: 'Movies', to: '/', order: 1 },
      { label: 'My bookings', to: '/bookings', order: 2, auth: 'user' as const },
      { label: 'Admin', to: '/admin', order: 3, auth: 'admin' as const },
    ];

    expect(filterNavItems(items, { authenticated: false }).map((i) => i.label)).toEqual(['Movies']);
    expect(
      filterNavItems(items, { authenticated: true, role: 'USER' }).map((i) => i.label),
    ).toEqual(['Movies', 'My bookings']);
    expect(
      filterNavItems(items, { authenticated: true, role: 'ADMIN' }).map((i) => i.label),
    ).toEqual(['Movies', 'My bookings', 'Admin']);
  });
});
