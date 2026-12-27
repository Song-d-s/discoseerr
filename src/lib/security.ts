import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { AxiosError } from 'axios';

export const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, max-age=0',
} as const;

export const PUBLIC_REQUEST_ERROR_MESSAGE =
  'Request failed while communicating with the media server. An administrator has been notified.';

export class AuthError extends Error {
  readonly status: 401 | 403;

  constructor(status: 401 | 403, message: string) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
  }
}

export class ServiceUrlError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = 'ServiceUrlError';
  }
}

/**
 * Wraps `NextResponse.json` with `Cache-Control: no-store, max-age=0`
 * for sensitive auth, settings, user, and operational endpoints.
 */
export function noStoreJson<T>(body: T, init?: ResponseInit): NextResponse<T> {
  const headers = new Headers(init?.headers);
  headers.set('Cache-Control', NO_STORE_HEADERS['Cache-Control']);
  return NextResponse.json(body, {
    ...init,
    headers,
  });
}

/**
 * Validates and normalizes an upstream HTTP(S) service base URL (Plex/Lidarr/App).
 * Rejects non-HTTP schemes, embedded credentials, query parameters, and fragments.
 */
export function parseHttpServiceUrl(
  raw: string,
  label = 'URL'
): { normalized: string; origin: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new ServiceUrlError(`${label} is required`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ServiceUrlError(`Invalid ${label}`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ServiceUrlError(`${label} must use http:// or https://`);
  }

  if (parsed.username || parsed.password) {
    throw new ServiceUrlError(`${label} must not embed credentials`);
  }

  if (parsed.search || parsed.hash) {
    throw new ServiceUrlError(
      `${label} must not include query parameters or fragments`
    );
  }

  const pathname = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
  return {
    normalized: `${parsed.origin}${pathname}`,
    origin: parsed.origin,
  };
}

/** Checks whether two service URLs share the exact same scheme, host, and port. */
export function isSameServiceOrigin(
  urlA?: string | null,
  urlB?: string | null
): boolean {
  if (!urlA || !urlB) return false;
  try {
    const a = parseHttpServiceUrl(urlA);
    const b = parseHttpServiceUrl(urlB);
    return a.origin === b.origin;
  } catch {
    return false;
  }
}

/**
 * Redacts explicit secret values (literal and URL-encoded) plus common
 * token/key query parameters, HTTP headers, and URL basic-auth credentials.
 */
export function redactSecrets(
  text: string,
  extraSecrets: Array<string | null | undefined> = []
): string {
  if (!text) return '';

  let sanitized = text;

  const envSecrets = [
    process.env.SESSION_SECRET,
    process.env.PLEX_TOKEN,
    process.env.LIDARR_API_KEY,
  ];
  const uniqueSecrets = new Set<string>();
  for (const candidate of [...extraSecrets, ...envSecrets]) {
    if (!candidate) continue;
    const trimmed = candidate.trim();
    if (!trimmed || /^<.*>$/.test(trimmed) || trimmed.length < 6) continue;
    uniqueSecrets.add(trimmed);
  }

  // Replace longest secrets first so shorter substrings do not leave fragments.
  const ordered = Array.from(uniqueSecrets).sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    sanitized = sanitized.replaceAll(secret, '[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret && encoded.length >= 6) {
      sanitized = sanitized.replaceAll(encoded, '[REDACTED]');
    }
  }

  sanitized = sanitized.replace(
    /([?&](?:apikey|api_key|x-plex-token|token|authtoken|secret|password)=)[^&\s"'#]+/gi,
    '$1[REDACTED]'
  );
  sanitized = sanitized.replace(
    /((?:x-api-key|x-plex-token|authorization|bearer|sessionsecret|plextoken|lidarrapikey)\s*[:=]\s*)(?:bearer\s+)?[^\s"',;}\]]+/gi,
    '$1[REDACTED]'
  );
  sanitized = sanitized.replace(/(https?:\/\/)([^/@\s]+@)/gi, '$1[REDACTED]@');

  return sanitized;
}

/**
 * Extracts a concise, redacted error string suitable for API responses, logs,
 * and database error columns without exposing request config headers/secrets.
 */
export function safeErrorMessage(
  err: unknown,
  fallback: string,
  extraSecrets: Array<string | null | undefined> = []
): string {
  let rawMessage = fallback;

  if (err instanceof AxiosError) {
    const status = err.response?.status;
    const data = err.response?.data as
      | { message?: string; error?: string }
      | Array<{ errorMessage?: string }>
      | string
      | undefined;

    let detail = err.message || fallback;
    if (Array.isArray(data) && data[0]?.errorMessage) {
      detail = data.map((d) => d.errorMessage).filter(Boolean).join('; ');
    } else if (data && typeof data === 'object' && !Array.isArray(data)) {
      detail = data.message || data.error || err.message || fallback;
    } else if (typeof data === 'string' && data.trim()) {
      detail = data.slice(0, 300);
    }

    rawMessage = status ? `Upstream request failed (${status}): ${detail}` : detail;
  } else if (err instanceof Error && err.message) {
    rawMessage = err.message;
  }

  const scrubbed = redactSecrets(rawMessage, extraSecrets).trim();
  if (!scrubbed) return fallback;
  return scrubbed.length > 400 ? `${scrubbed.slice(0, 397)}...` : scrubbed;
}

/**
 * Enforces same-origin checks on state-mutating browser requests when `Origin`,
 * `Referer`, or `Sec-Fetch-Site` headers are present.
 */
export function assertSameOrigin(
  request?: NextRequest,
  configuredAppUrl?: string | null
): void {
  if (!request) return;
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;

  const allowedHosts = new Set<string>();
  const addHost = (candidate?: string | null) => {
    const clean = candidate?.trim().toLowerCase();
    if (clean) allowedHosts.add(clean);
  };

  addHost(request.headers.get('x-forwarded-host')?.split(',')[0]);
  addHost(request.headers.get('host'));
  addHost(request.nextUrl.host);

  if (configuredAppUrl) {
    try {
      const parsed = parseHttpServiceUrl(configuredAppUrl, 'App URL');
      addHost(new URL(parsed.origin).host);
    } catch {
      // ignore invalid stored appUrl during origin allowlist construction
    }
  }

  const origin = request.headers.get('origin');
  if (origin !== null) {
    try {
      const originUrl = new URL(origin);
      if (
        (originUrl.protocol !== 'http:' && originUrl.protocol !== 'https:') ||
        !allowedHosts.has(originUrl.host.toLowerCase())
      ) {
        throw new AuthError(403, 'Cross-origin request blocked');
      }
      return;
    } catch (err) {
      if (err instanceof AuthError) throw err;
      throw new AuthError(403, 'Cross-origin request blocked');
    }
  }

  const referer = request.headers.get('referer');
  if (referer !== null) {
    try {
      const refUrl = new URL(referer);
      if (
        (refUrl.protocol !== 'http:' && refUrl.protocol !== 'https:') ||
        !allowedHosts.has(refUrl.host.toLowerCase())
      ) {
        throw new AuthError(403, 'Cross-origin request blocked');
      }
      return;
    } catch (err) {
      if (err instanceof AuthError) throw err;
      throw new AuthError(403, 'Cross-origin request blocked');
    }
  }

  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    throw new AuthError(403, 'Cross-origin request blocked');
  }
}

/**
 * Normalizes a Plex user avatar URL, rejecting unsafe schemes, embedded
 * credentials, and token/secret query parameters.
 */
export function sanitizeAvatarUrl(raw?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (/token|key|secret|auth/i.test(key)) {
        parsed.searchParams.delete(key);
      }
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Returns redacted diagnostic errors to administrators and a generic error
 * summary to standard family users.
 */
export function formatRequestErrorForRole(
  error: string | null | undefined,
  role?: string | null
): string | null {
  if (!error) return null;
  if (role === 'ADMIN') {
    return redactSecrets(error);
  }
  return PUBLIC_REQUEST_ERROR_MESSAGE;
}
