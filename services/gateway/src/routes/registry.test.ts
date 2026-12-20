import { describe, expect, it } from 'vitest';
import { compileRoutes, matchRoute } from './registry.js';

const env = {
  SERVICE_AUTH_URL: 'http://localhost:4001',
  SERVICE_CATALOG_URL: 'http://localhost:4002',
};

describe('gateway route registry', () => {
  it('matches exact before prefix, longer paths first, static before :param, specific method before *', () => {
    const routes = compileRoutes(
      [
        { path: '/api', prefix: true, target: 'SERVICE_AUTH_URL', auth: 'public' },
        { path: '/api/movies', prefix: true, target: 'SERVICE_CATALOG_URL', auth: 'public' },
        { method: 'GET', path: '/api/movies/:id', target: 'SERVICE_CATALOG_URL', auth: 'public' },
        {
          method: 'GET',
          path: '/api/movies/featured',
          target: 'SERVICE_CATALOG_URL',
          auth: 'public',
        },
        { method: '*', path: '/api/movies/featured', target: 'SERVICE_AUTH_URL', auth: 'user' },
      ],
      env,
    );

    expect(matchRoute(routes, 'GET', '/api/movies/featured')?.auth).toBe('public');
    expect(matchRoute(routes, 'POST', '/api/movies/featured')?.auth).toBe('user');
    expect(matchRoute(routes, 'GET', '/api/movies/123')?.path).toBe('/api/movies/:id');
    expect(matchRoute(routes, 'DELETE', '/api/movies/123/shows')?.path).toBe('/api/movies');
    expect(matchRoute(routes, 'GET', '/api/unknown')?.path).toBe('/api');
    expect(matchRoute(routes, 'GET', '/other')).toBeNull();
  });

  it('fails loudly when a target env var is unset', () => {
    expect(() =>
      compileRoutes(
        [{ method: 'GET', path: '/api/missing', target: 'SERVICE_MISSING_URL', auth: 'public' }],
        env,
      ),
    ).toThrow(/SERVICE_MISSING_URL/);
  });

  it('fails loudly on duplicate/conflicting routes', () => {
    expect(() =>
      compileRoutes(
        [
          { method: 'GET', path: '/api/auth/me', target: 'SERVICE_AUTH_URL', auth: 'user' },
          { method: 'GET', path: '/api/auth/me/', target: 'SERVICE_AUTH_URL', auth: 'public' },
        ],
        env,
      ),
    ).toThrow(/conflict/i);
  });

  it('uses targetDefault when env var is unset and prefers env var when set', () => {
    const routes = compileRoutes(
      [
        {
          method: 'GET',
          path: '/api/catalog-default',
          target: 'SERVICE_UNSET_URL',
          targetDefault: 'http://localhost:4002/',
          auth: 'public',
        },
        {
          method: 'GET',
          path: '/api/catalog-override',
          target: 'SERVICE_CATALOG_URL',
          targetDefault: 'http://localhost:4999',
          auth: 'public',
        },
      ],
      env,
    );

    expect(matchRoute(routes, 'GET', '/api/catalog-default')?.targetUrl).toBe(
      'http://localhost:4002',
    );
    expect(matchRoute(routes, 'GET', '/api/catalog-override')?.targetUrl).toBe(
      'http://localhost:4002',
    );
  });

  it('parses comma-separated upstream URLs into targetUrls', () => {
    const routes = compileRoutes(
      [
        {
          method: 'GET',
          path: '/api/lb',
          target: 'SERVICE_LB_URL',
          auth: 'public',
        },
      ],
      {
        SERVICE_LB_URL: 'http://b1:4003/, http://b2:4003 , http://b3:4003/',
      },
    );
    const matched = matchRoute(routes, 'GET', '/api/lb');
    expect(matched?.targetUrls).toEqual(['http://b1:4003', 'http://b2:4003', 'http://b3:4003']);
    expect(matched?.targetUrl).toBe('http://b1:4003');
  });
});
