import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CompiledRoute, HttpMethod, RouteDef } from './types.js';

function normalizePath(p: string): string {
  if (!p.startsWith('/')) {
    return `/${p}`;
  }
  if (p.length > 1 && p.endsWith('/')) {
    return p.slice(0, -1);
  }
  return p;
}

function splitSegments(p: string): string[] {
  const normalized = normalizePath(p);
  if (normalized === '/') return [];
  return normalized.slice(1).split('/');
}

function compareRoutes(a: CompiledRoute, b: CompiledRoute): number {
  // 1. Exact before prefix.
  if (a.prefix !== b.prefix) {
    return a.prefix ? 1 : -1;
  }
  // 2. Longer paths before shorter paths.
  if (a.segments.length !== b.segments.length) {
    return b.segments.length - a.segments.length;
  }
  if (a.path.length !== b.path.length) {
    return b.path.length - a.path.length;
  }
  // 3. Static segments preferred over :param segments at same depth.
  const aParams = a.segments.filter((s) => s.startsWith(':')).length;
  const bParams = b.segments.filter((s) => s.startsWith(':')).length;
  if (aParams !== bParams) {
    return aParams - bParams;
  }
  // 4. Specific HTTP method before '*'.
  if (a.method !== b.method) {
    if (a.method === '*') return 1;
    if (b.method === '*') return -1;
  }
  return a.path.localeCompare(b.path);
}

export function compileRoutes(defs: RouteDef[], env: NodeJS.ProcessEnv): CompiledRoute[] {
  const seen = new Set<string>();
  const compiled: CompiledRoute[] = [];

  for (const raw of defs) {
    const method: HttpMethod = (raw.method ?? '*').toUpperCase() as HttpMethod;
    const normalizedPath = normalizePath(raw.path);
    const prefix = raw.prefix ?? false;

    const rawTarget = (env[raw.target]?.trim() || raw.targetDefault?.trim()) ?? '';
    const targetUrls = rawTarget
      .split(',')
      .map((u) => u.trim().replace(/\/+$/, ''))
      .filter(Boolean);
    if (targetUrls.length === 0) {
      throw new Error(
        `Gateway route "${method} ${normalizedPath}" references unset target env var "${raw.target}" with no targetDefault`,
      );
    }

    const conflictKey = `${method}:${normalizedPath}:${prefix ? 'prefix' : 'exact'}`;
    if (seen.has(conflictKey)) {
      throw new Error(
        `Gateway route conflict detected for "${method} ${normalizedPath}" (${prefix ? 'prefix' : 'exact'})`,
      );
    }
    seen.add(conflictKey);

    compiled.push({
      ...raw,
      method,
      path: normalizedPath,
      prefix,
      targetUrl: targetUrls[0]!,
      targetUrls,
      segments: splitSegments(normalizedPath),
    });
  }

  compiled.sort(compareRoutes);
  return compiled;
}

export function matchRoute(
  routes: CompiledRoute[],
  method: string,
  reqPath: string,
): CompiledRoute | null {
  const upperMethod = method.toUpperCase();
  const reqSegments = splitSegments(reqPath);

  for (const route of routes) {
    if (route.method !== '*' && route.method !== upperMethod) {
      continue;
    }

    if (route.prefix) {
      if (reqSegments.length < route.segments.length) continue;
    } else {
      if (reqSegments.length !== route.segments.length) continue;
    }

    let matched = true;
    for (let i = 0; i < route.segments.length; i++) {
      const pattern = route.segments[i]!;
      const actual = reqSegments[i]!;
      if (pattern.startsWith(':')) {
        if (!actual) {
          matched = false;
          break;
        }
        continue;
      }
      if (pattern !== actual) {
        matched = false;
        break;
      }
    }

    if (matched) {
      return route;
    }
  }

  return null;
}

export async function loadRoutesFromDir(
  routesDir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<CompiledRoute[]> {
  const entries = await readdir(routesDir, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter(
      (name) =>
        /\.routes\.(js|ts)$/.test(name) && !name.endsWith('.d.ts') && !name.endsWith('.test.ts'),
    )
    .sort();

  const allDefs: RouteDef[] = [];
  for (const file of files) {
    const fileUrl = pathToFileURL(path.join(routesDir, file)).href;
    const mod = (await import(fileUrl)) as { default?: unknown };
    if (!Array.isArray(mod.default)) {
      throw new Error(`Route file "${file}" must default-export a RouteDef[] array`);
    }
    allDefs.push(...(mod.default as RouteDef[]));
  }

  return compileRoutes(allDefs, env);
}

export function getDistinctTargets(routes: CompiledRoute[]): Map<string, string> {
  const targets = new Map<string, string>();
  for (const route of routes) {
    if (!targets.has(route.target)) {
      targets.set(route.target, route.targetUrl);
    }
  }
  return targets;
}

export function getDistinctTargetLists(routes: CompiledRoute[]): Map<string, string[]> {
  const targets = new Map<string, string[]>();
  for (const route of routes) {
    if (!targets.has(route.target)) {
      targets.set(route.target, route.targetUrls);
    }
  }
  return targets;
}
