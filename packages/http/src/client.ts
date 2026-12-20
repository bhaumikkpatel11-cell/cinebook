import { getRequestId } from '@cinebook/logger';
import { AppError } from './errors.js';

export interface HttpClientOptions {
  baseUrl: string;
  timeoutMs?: number;
  internalToken?: string;
  maxRetries?: number;
  baseDelayMs?: number;
}

export interface RequestOptions {
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

interface ParsedErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: unknown;
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeBackoff(baseDelayMs: number, attempt: number): number {
  const exp = baseDelayMs * 2 ** attempt;
  const jitter = Math.random() * baseDelayMs;
  return exp + jitter;
}

function isRetryableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

const CONNECT_FAILOVER_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ECONNRESET',
]);

function isTimeoutError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const name = (err as { name?: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}

function isFailoverEligible(err: unknown, isIdempotentGet: boolean): boolean {
  if (isConnectError(err)) return true;
  if (isIdempotentGet && isTimeoutError(err)) return true;
  return false;
}

function isConnectError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const directCode = (err as { code?: unknown }).code;
  if (typeof directCode === 'string' && CONNECT_FAILOVER_CODES.has(directCode)) {
    return true;
  }
  const cause = (err as { cause?: unknown }).cause;
  if (typeof cause === 'object' && cause !== null) {
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === 'string' && CONNECT_FAILOVER_CODES.has(causeCode)) {
      return true;
    }
  }
  return false;
}

export function httpClient(options: HttpClientOptions) {
  const { baseUrl, timeoutMs = 3000, internalToken, maxRetries = 3, baseDelayMs = 50 } = options;
  const baseUrls = baseUrl
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  if (baseUrls.length === 0) {
    throw new Error('httpClient requires at least one baseUrl');
  }
  let rrIdx = 0;

  async function request<T = unknown>(
    method: string,
    path: string,
    reqOptions: RequestOptions = {},
  ): Promise<T> {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`;
    const upperMethod = method.toUpperCase();
    const retriesAllowed = upperMethod === 'GET' ? maxRetries : 0;

    const headers: Record<string, string> = {
      accept: 'application/json',
      ...reqOptions.headers,
    };

    const requestId = getRequestId();
    if (requestId && !headers['x-request-id']) {
      headers['x-request-id'] = requestId;
    }
    if (internalToken && !headers['x-internal-token']) {
      headers['x-internal-token'] = internalToken;
    }

    let bodyString: string | undefined;
    if (reqOptions.body !== undefined) {
      headers['content-type'] = headers['content-type'] ?? 'application/json';
      bodyString = JSON.stringify(reqOptions.body);
    }

    const startIdx = rrIdx % baseUrls.length;
    rrIdx = (startIdx + 1) % baseUrls.length;

    let lastError: unknown;
    for (let attempt = 0; attempt <= retriesAllowed; attempt++) {
      // Try each upstream URL at most once per attempt on pre-response connect errors.
      let response: Response | null = null;
      let connectErr: unknown;

      for (let offset = 0; offset < baseUrls.length; offset++) {
        const chosenIdx = (startIdx + attempt + offset) % baseUrls.length;
        const url = `${baseUrls[chosenIdx]!}${normalizedPath}`;
        try {
          response = await fetch(url, {
            method: upperMethod,
            headers,
            body: bodyString,
            signal: AbortSignal.timeout(reqOptions.timeoutMs ?? timeoutMs),
          });
          // Advance round-robin cursor cleanly past the responder for the next call.
          if (offset > 0) {
            rrIdx = (chosenIdx + 1) % baseUrls.length;
          }
          break;
        } catch (err) {
          connectErr = err;
          if (isFailoverEligible(err, upperMethod === 'GET') && offset < baseUrls.length - 1) {
            continue;
          }
          break;
        }
      }

      if (!response) {
        lastError = connectErr;
        if (attempt < retriesAllowed) {
          await sleep(computeBackoff(baseDelayMs, attempt));
          continue;
        }
        throw new AppError(
          503,
          'UPSTREAM_UNAVAILABLE',
          lastError instanceof Error ? lastError.message : 'Upstream request failed',
        );
      }

      if (response.ok) {
        if (response.status === 204) {
          return undefined as T;
        }
        const contentType = response.headers.get('content-type') ?? '';
        if (contentType.includes('application/json')) {
          return (await response.json()) as T;
        }
        return (await response.text()) as T;
      }

      if (isRetryableStatus(response.status) && attempt < retriesAllowed) {
        await sleep(computeBackoff(baseDelayMs, attempt));
        continue;
      }

      let parsed: ParsedErrorBody | undefined;
      try {
        parsed = (await response.json()) as ParsedErrorBody;
      } catch {
        parsed = undefined;
      }

      throw new AppError(
        response.status,
        parsed?.error?.code ?? 'UPSTREAM_ERROR',
        parsed?.error?.message ?? `Upstream request failed with status ${response.status}`,
        parsed?.error?.details,
      );
    }

    throw new AppError(503, 'UPSTREAM_UNAVAILABLE', 'Upstream request exhausted retries');
  }

  return {
    request,
    get: <T = unknown>(path: string, reqOptions?: Omit<RequestOptions, 'body'>) =>
      request<T>('GET', path, reqOptions),
    post: <T = unknown>(path: string, body?: unknown, reqOptions?: Omit<RequestOptions, 'body'>) =>
      request<T>('POST', path, { ...reqOptions, body }),
    put: <T = unknown>(path: string, body?: unknown, reqOptions?: Omit<RequestOptions, 'body'>) =>
      request<T>('PUT', path, { ...reqOptions, body }),
    patch: <T = unknown>(path: string, body?: unknown, reqOptions?: Omit<RequestOptions, 'body'>) =>
      request<T>('PATCH', path, { ...reqOptions, body }),
    delete: <T = unknown>(path: string, reqOptions?: RequestOptions) =>
      request<T>('DELETE', path, reqOptions),
  };
}
