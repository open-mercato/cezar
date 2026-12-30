import { closeSync, constants, fchmodSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { assertCezarHomeWriteIsSandboxed, cezarHomeDir } from '../paths.ts';

/**
 * Local API credential (SECURITY.md: another local user must not drive the cockpit).
 * Loopback is reachable by every OS account on the machine, so the request-origin
 * guard alone cannot tell the server's user from anyone else. The token lives in
 * the server account's cezar home with owner-only permissions; browsers receive it
 * as an HttpOnly cookie after a bootstrap navigation, and CLI/desktop clients read
 * the file.
 */
export const LOCAL_API_HEADER = 'x-cezar-local-api';
export const LOCAL_API_COOKIE = 'cez_local_api';
export const LOCAL_API_QUERY = 'cez_local';
export const LOCAL_API_TOKEN_FILE = 'local-api.token';

const TOKEN_BYTES = 32;
const memoryTokens = new Map<string, string>();

export function localApiTokenPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(cezarHomeDir(env), LOCAL_API_TOKEN_FILE);
}

export function ensureLocalApiToken(env: NodeJS.ProcessEnv = process.env): string {
  const path = localApiTokenPath(env);
  const cached = memoryTokens.get(path);
  if (cached) {
    try {
      const existing = readFileSync(path, 'utf8').trim();
      if (existing) return existing;
    } catch {
      return cached;
    }
  }
  const created = randomBytes(TOKEN_BYTES).toString('hex');
  let fd: number | undefined;
  try {
    assertCezarHomeWriteIsSandboxed(path, env);
    mkdirSync(cezarHomeDir(env), { recursive: true, mode: 0o700 });
    try {
      fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR, 0o600);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') throw error;
      const flags = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
      // Keep one descriptor for the identity check and any rewrite. Closing and
      // reopening the pathname is the race CodeQL flags as js/file-system-race.
      try {
        fd = openSync(path, constants.O_RDWR | flags);
      } catch {
        fd = openSync(path, constants.O_RDONLY | flags);
      }
      const opened = fstatSync(fd);
      const entry = lstatSync(path);
      if (!opened.isFile() || !entry.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino) {
        memoryTokens.set(path, created);
        return created;
      }
      const existing = readFileSync(fd, 'utf8').trim();
      if (existing) {
        memoryTokens.set(path, existing);
        return existing;
      }
    }
    // Pin permissions and writes to the opened file, never a replaced pathname.
    fchmodSync(fd, 0o600);
    const contents = `${created}\n`;
    let written = 0;
    while (written < contents.length) {
      const count = writeSync(fd, contents.slice(written), written, 'utf8');
      if (count === 0) throw new Error('local-api.token write made no progress');
      written += count;
    }
    ftruncateSync(fd, created.length + 1);
    memoryTokens.set(path, created);
    return created;
  } catch {
    const fallback = memoryTokens.get(path) ?? created;
    memoryTokens.set(path, fallback);
    return fallback;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* best-effort cleanup */ }
    }
  }
}

export function readLocalApiToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const path = localApiTokenPath(env);
  try {
    const value = readFileSync(path, 'utf8').trim();
    if (value) return value;
  } catch {
    // The server keeps an in-memory token when the home cannot be written.
  }
  return memoryTokens.get(path);
}

export function localApiTokenMatches(received: string | undefined, expected: string | undefined): boolean {
  if (!received || !expected) return false;
  const receivedBytes = Buffer.from(received);
  const expectedBytes = Buffer.from(expected);
  return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes);
}

export function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return undefined;
}

export function requestLocalApiCredential(headers: {
  header: (name: string) => string | undefined;
}): string | undefined {
  return headers.header(LOCAL_API_HEADER)
    ?? cookieValue(headers.header('cookie'), LOCAL_API_COOKIE);
}

export function localApiCookieHeader(token: string): string {
  return `${LOCAL_API_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`;
}

export function withLocalApiBootstrap(url: string, env: NodeJS.ProcessEnv = process.env): string {
  const token = readLocalApiToken(env) ?? ensureLocalApiToken(env);
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return url;
    if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) return url;
    parsed.searchParams.set(LOCAL_API_QUERY, token);
    return parsed.toString();
  } catch {
    return url;
  }
}

/** Test harness only: existing suites call the API the way they always have.
 *  A case that asserts the credential itself sets `x-cezar-local-api-omit`. */
export const LOCAL_API_OMIT_HEADER = 'x-cezar-local-api-omit';

export function attachVitestLocalApiCredential(app: {
  request: (...args: never[]) => unknown;
  fetch: (...args: never[]) => unknown;
}): void {
  if (!process.env.VITEST) return;
  const request = app.request.bind(app) as (input: string | Request, init?: RequestInit, ...rest: unknown[]) => unknown;
  const fetchApp = app.fetch.bind(app) as (request: Request, env?: unknown) => unknown;
  const withCredential = (init?: RequestInit): RequestInit | undefined => {
    const headers = new Headers(init?.headers);
    if (headers.get(LOCAL_API_OMIT_HEADER) === '1') {
      headers.delete(LOCAL_API_HEADER);
      return { ...init, headers };
    }
    if (!headers.has(LOCAL_API_HEADER) && process.env.CEZ_REMOTE !== '1') {
      headers.set(LOCAL_API_HEADER, ensureLocalApiToken());
    }
    return { ...init, headers };
  };
  app.request = ((input: string | Request, init?: RequestInit, ...rest: unknown[]) => request(input, withCredential(init), ...rest)) as typeof app.request;
  app.fetch = ((incoming: Request, env?: unknown) => {
    const headers = new Headers(incoming.headers);
    if (headers.get(LOCAL_API_OMIT_HEADER) === '1' || headers.has(LOCAL_API_HEADER) || process.env.CEZ_REMOTE === '1') {
      return fetchApp(incoming, env);
    }
    headers.set(LOCAL_API_HEADER, ensureLocalApiToken());
    return fetchApp(new Request(incoming, { headers }), env);
  }) as typeof app.fetch;
}

export function withLocalApiToken(fetchImpl: typeof fetch, env: NodeJS.ProcessEnv = process.env): typeof fetch {
  const wrapped: typeof fetch = (input, init) => {
    const token = readLocalApiToken(env);
    if (!token) return fetchImpl(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has(LOCAL_API_HEADER)) headers.set(LOCAL_API_HEADER, token);
    return fetchImpl(input, { ...init, headers });
  };
  return wrapped;
}
