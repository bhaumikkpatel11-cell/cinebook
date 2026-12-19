import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeAll } from 'vitest';

// Align cross-realm jsdom AbortSignal with Node's undici Request/fetch in Vitest.
const NativeRequest = globalThis.Request;
const NativeFetch = globalThis.fetch;
const compatCache = new WeakMap<object, boolean>();

function isCompatibleSignal(signal: AbortSignal): boolean {
  const proto = Object.getPrototypeOf(signal) as object | null;
  if (!proto) return false;
  const cached = compatCache.get(proto);
  if (cached !== undefined) return cached;
  try {
    new NativeRequest('http://localhost/', { signal });
    compatCache.set(proto, true);
    return true;
  } catch {
    compatCache.set(proto, false);
    return false;
  }
}

function sanitizeInit<T extends RequestInit | undefined>(init: T): T {
  if (!init?.signal || isCompatibleSignal(init.signal)) return init;
  const rest = { ...init };
  delete rest.signal;
  return rest as T;
}

if (typeof NativeRequest === 'function') {
  const PatchedRequest = function (input: RequestInfo | URL, init?: RequestInit) {
    return new NativeRequest(input, sanitizeInit(init));
  } as unknown as typeof Request;
  Object.setPrototypeOf(PatchedRequest, NativeRequest);
  PatchedRequest.prototype = NativeRequest.prototype;
  globalThis.Request = PatchedRequest;
}

if (typeof NativeFetch === 'function') {
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) =>
    NativeFetch(input, sanitizeInit(init));
}

beforeAll(() => {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  }

  if (!window.HTMLElement.prototype.scrollIntoView) {
    window.HTMLElement.prototype.scrollIntoView = () => undefined;
  }
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});
