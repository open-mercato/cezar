import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { forgeHostSchema, forgeKindSchema, type ForgeKind } from '@open-mercato/cezar-contract';
import { z } from 'zod';
import { GITHUB_COM, isGithubHost, resetGithubHostsCache } from '../github-hosts.ts';
import { forgetGitlabCliHosts, gitlabEnvHost, isConfiguredGitlabHost } from '../gitlab-hosts.ts';
import { cezarHomeDir } from '../paths.ts';
import { atomicWriteJson } from './config.ts';

const DAY = 24 * 60 * 60_000;
const RETRY = 10 * 60_000;
const HOST_LIMIT = 500;
const CONCURRENT_LIMIT = 4;
const entrySchema = z.object({
  kind: forgeKindSchema.or(z.literal('none')).nullable(),
  via: z.enum(['server', 'choice', 'unreachable']),
  checkedAt: z.number(),
  retryAfter: z.number().optional(),
  host: forgeHostSchema.optional(),
});
type Entry = z.infer<typeof entrySchema>;

export type ForgeHostDetection = { kind: ForgeKind; host: string; via: 'remote' | 'gh' | 'glab' | 'server' | 'choice' };

export function forgeHostCachePath(home = homedir(), cezarHome?: string): string {
  return cezarHome ? join(cezarHome, 'cache', 'forge-hosts.json') : join(home, '.cache', 'cez', 'forge-hosts.json');
}

export function forgetForgeCliHosts(): void {
  forgetGitlabCliHosts();
  resetGithubHostsCache();
}

/** The one anonymous request. Only headers are needed, so cancel the body and never follow a redirect. */
export async function probeForgeHost(host: string, fetcher: typeof fetch = fetch): Promise<ForgeKind | 'unreachable' | null> {
  if (!forgeHostSchema.safeParse(host).success) return null;
  try {
    const response = await fetcher(`https://${host}/api/v4/version`, {
      redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(3_000),
    });
    if (response.body) void response.body.cancel().catch(() => {});
    // GHES can return a login redirect with this header. GitLab's own header is required even on 401.
    if (response.headers.has('x-github-request-id')) return 'github';
    if ((response.status === 200 || response.status === 401) && response.headers.has('x-gitlab-meta')) return 'gitlab';
    return response.status >= 500 || response.status === 429 ? 'unreachable' : null;
  } catch {
    return 'unreachable';
  }
}

export class ForgeHosts {
  private cached: { path: string; entries: Map<string, Entry> } | undefined;
  private readonly inFlight = new Map<string, Promise<void>>();
  private pendingWrite = Promise.resolve();

  constructor(
    private readonly path?: string,
    private readonly env = process.env,
    private readonly fetcher?: typeof fetch,
    private readonly now = Date.now,
  ) {}

  private cachePath(): string {
    return this.path ?? forgeHostCachePath(undefined, this.env.CEZ_HOME ? cezarHomeDir(this.env) : undefined);
  }

  private cache(): Map<string, Entry> {
    const path = this.cachePath();
    if (this.cached?.path === path) return this.cached.entries;
    const entries = new Map<string, Entry>();
    try {
      const disk = z.record(forgeHostSchema, entrySchema).parse(JSON.parse(readFileSync(path, 'utf8')));
      for (const [host, entry] of Object.entries(disk).slice(-HOST_LIMIT)) entries.set(host, entry);
    } catch { /* A missing cache is an empty cache. */ }
    this.cached = { path, entries };
    return entries;
  }

  private store(host: string, entry: Entry): Promise<void> {
    const cache = this.cache();
    cache.delete(host);
    cache.set(host, entry);
    while (cache.size > HOST_LIMIT) cache.delete(cache.keys().next().value!);
    const path = this.cachePath();
    this.pendingWrite = this.pendingWrite.then(() => atomicWriteJson(path, Object.fromEntries(cache))).catch(() => {});
    return this.pendingWrite;
  }

  private canProbe(): boolean {
    return this.env.CEZ_FORGE_PROBE !== '0' && this.env.CEZ_DRY_RUN !== '1';
  }

  private configured(host: string): ForgeHostDetection | null {
    if (host === GITHUB_COM || host.endsWith('.ghe.com')) return { kind: 'github', host, via: 'remote' };
    if (isGithubHost(host, this.env)) return { kind: 'github', host, via: 'gh' };
    if (host === 'gitlab.com') return { kind: 'gitlab', host, via: 'remote' };
    if (host === gitlabEnvHost(this.env) || isConfiguredGitlabHost(host, this.env)) return { kind: 'gitlab', host, via: 'glab' };
    return null;
  }

  detect(host: string): ForgeHostDetection | null {
    const configured = this.configured(host);
    if (configured) return configured;
    const entry = this.cache().get(host);
    if (entry?.kind && entry.kind !== 'none' && entry.via !== 'unreachable') {
      return { kind: entry.kind, host: entry.host ?? host, via: entry.via };
    }
    return null;
  }

  question(host: string): 'checking' | 'ask' | undefined {
    if (!forgeHostSchema.safeParse(host).success || this.detect(host) || this.isNeither(host)) return undefined;
    return this.inFlight.has(host) ? 'checking' : 'ask';
  }

  isNeither(host: string): boolean {
    return this.cache().get(host)?.kind === 'none';
  }

  needsCheck(host: string, refresh = false): boolean {
    if (!this.canProbe() || this.inFlight.has(host) || this.inFlight.size >= CONCURRENT_LIMIT) return false;
    if (!forgeHostSchema.safeParse(host).success || this.configured(host)) return false;
    const previous = this.cache().get(host);
    if (previous?.via === 'choice') return false;
    const ttl = previous?.via === 'unreachable' ? RETRY : (previous?.kind ? 30 : 1) * DAY;
    return refresh || !previous || this.now() >= (previous.retryAfter ?? previous.checkedAt + ttl);
  }

  /** Only registered project remotes reach here, from the project page. No timers retry probes. */
  check(host: string, refresh = false): Promise<void> | undefined {
    if (!this.canProbe()) return;
    const current = this.inFlight.get(host);
    if (current) return current;
    if (!this.needsCheck(host, refresh)) return;
    const previous = this.cache().get(host);
    const pending = probeForgeHost(host, this.fetcher).then((kind) => {
      if (this.cache().get(host)?.via === 'choice') return;
      const checkedAt = this.now();
      // A server that was known keeps its classification on a transient connection failure.
      if (kind === 'unreachable') {
        return this.store(host, { kind: previous?.kind ?? null, via: previous?.kind ? 'server' : 'unreachable', checkedAt, retryAfter: checkedAt + RETRY });
      }
      return this.store(host, { kind, via: 'server', checkedAt });
    }).finally(() => this.inFlight.delete(host));
    this.inFlight.set(host, pending);
    return pending;
  }

  remember(host: string, answer: { kind: ForgeKind | 'none'; host?: string }): Promise<void> {
    if (this.configured(host) || !forgeHostSchema.safeParse(host).success) return Promise.resolve();
    return this.store(host, { ...answer, via: 'choice', checkedAt: this.now() });
  }
}

export const forgeHosts = new ForgeHosts();
