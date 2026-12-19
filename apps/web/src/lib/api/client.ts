import type { z } from 'zod';
import { notifySessionExpired, refreshSessionSingleFlight } from '@/lib/auth/refresh';
import { useAuthStore } from '@/lib/auth/store';
import { ApiError } from './errors';

export interface ApiRequestOptions<T> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  schema?: z.ZodType<T>;
  skipAuthRetry?: boolean;
  signal?: AbortSignal;
}

function makeRequestId(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `cb-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const num = Number(header.trim());
  return Number.isFinite(num) && num >= 0 ? Math.ceil(num) : undefined;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: ApiRequestOptions<T> = {},
): Promise<T> {
  const { method = 'GET', body, headers = {}, schema, skipAuthRetry = false, signal } = options;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = `/api${normalizedPath}`;
  const isAuthEndpoint = normalizedPath.startsWith('/auth/');

  const token = useAuthStore.getState().accessToken;
  const requestId = headers['x-request-id'] ?? makeRequestId();

  const finalHeaders: Record<string, string> = {
    accept: 'application/json',
    'x-request-id': requestId,
    ...headers,
  };

  if (token && !finalHeaders.authorization && !finalHeaders.Authorization) {
    finalHeaders.Authorization = `Bearer ${token}`;
  }

  let bodyStr: string | undefined;
  if (body !== undefined) {
    finalHeaders['Content-Type'] = 'application/json';
    bodyStr = JSON.stringify(body);
  }

  const response = await fetch(url, {
    method,
    credentials: 'include',
    headers: finalHeaders,
    body: bodyStr,
    signal,
  });

  if (response.status === 401 && !skipAuthRetry && !isAuthEndpoint) {
    const newToken = await refreshSessionSingleFlight();
    if (newToken) {
      return apiFetch<T>(normalizedPath, {
        ...options,
        skipAuthRetry: true,
        headers: { ...headers, Authorization: `Bearer ${newToken}` },
      });
    }
    notifySessionExpired();
  }

  if (!response.ok) {
    let code = 'REQUEST_FAILED';
    let message = `Request failed with status ${response.status}`;
    let respRequestId: string | undefined = response.headers.get('x-request-id') ?? requestId;
    let details: unknown;

    try {
      const json = (await response.json()) as {
        error?: { code?: string; message?: string; requestId?: string; details?: unknown };
      };
      if (json?.error) {
        code = json.error.code ?? code;
        message = json.error.message ?? message;
        respRequestId = json.error.requestId ?? respRequestId;
        details = json.error.details;
      }
    } catch {
      // Ignore non-JSON error body.
    }

    throw new ApiError({
      status: response.status,
      code,
      message,
      requestId: respRequestId,
      details,
      retryAfterSec: parseRetryAfter(response.headers.get('retry-after')),
    });
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const json = (await response.json()) as unknown;

  if (schema) {
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ApiError({
        status: response.status,
        code: 'CONTRACT_MISMATCH',
        message: 'Unexpected response format from server',
        requestId: response.headers.get('x-request-id') ?? requestId,
        details: parsed.error.issues,
      });
    }
    return parsed.data;
  }

  return json as T;
}
