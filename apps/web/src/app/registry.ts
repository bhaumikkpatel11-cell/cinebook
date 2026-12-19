import type { Role } from '@cinebook/contracts/common';
import type { RouteObject } from 'react-router';

export interface NavItem {
  label: string;
  to: string;
  order: number;
  auth?: 'user' | 'admin';
}

export interface FeatureModule {
  routes: RouteObject[];
  nav?: NavItem[];
  layout?: 'shell' | 'bare';
}

export function collectFeatureRoutes(
  modules: Record<string, FeatureModule>,
  options: { isDev?: boolean } = {},
) {
  const isDev = options.isDev ?? import.meta.env.DEV;
  const shellRoutes: RouteObject[] = [];
  const bareRoutes: RouteObject[] = [];
  const navItems: NavItem[] = [];
  const seenPaths = new Set<string>();

  for (const [modPath, mod] of Object.entries(modules)) {
    const routes = mod.routes ?? [];
    for (const route of routes) {
      if (route.path) {
        if (seenPaths.has(route.path)) {
          if (isDev) {
            throw new Error(`Duplicate feature route path "${route.path}" detected in ${modPath}`);
          }
        }
        seenPaths.add(route.path);
      }
      if (mod.layout === 'bare') {
        bareRoutes.push(route);
      } else {
        shellRoutes.push(route);
      }
    }

    if (mod.nav) {
      navItems.push(...mod.nav);
    }
  }

  navItems.sort((a, b) => a.order - b.order);
  return { shellRoutes, bareRoutes, navItems };
}

export function filterNavItems(
  items: NavItem[],
  auth: { authenticated: boolean; role?: Role | null },
): NavItem[] {
  return items.filter((item) => {
    if (!item.auth) return true;
    if (item.auth === 'user') return auth.authenticated;
    if (item.auth === 'admin') return auth.authenticated && auth.role === 'ADMIN';
    return false;
  });
}

const featureModules = import.meta.glob<FeatureModule>('../features/*/routes.tsx', {
  eager: true,
});

export const featureRegistry = collectFeatureRoutes(featureModules);
