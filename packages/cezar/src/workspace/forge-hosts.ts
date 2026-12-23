import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { forgeHostOf, forgeHostSchema, forgeKindSchema, type ForgeKind } from '@open-mercato/cezar-contract';
import { parse } from 'yaml';
import { z } from 'zod';
import { GITHUB_COM, isGithubHost, resetGithubHostsCache } from '../github-hosts.ts';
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

export function forgeHostCachePath(env: NodeJS.ProcessEnv = process.env): string {
  const directory = env.CEZ_HOME ? join(cezarHomeDir(env), 'cache') : join(homedir(), '.cache', 'cez');
  return join(directory, 'forge-hosts.json');
}

const glabConfigSchema = z.object({ host: z.string().optional(), hosts: z.record(z.string(), z.unknown()).optional() });
let glabHosts: { path: string; at: number; names: Set<string> } | undefined;

export function forgetForgeCliHosts(): void {
  glabHosts = undefined;
  resetGithubHostsCache();
}

function glabKnows(host: string, env: NodeJS.ProcessEnv): boolean {
  if ([env.GLAB_HOST, env.GITLAB_HOST, env.GITLAB_URI, env.GITLAB_URL, env.GL_HOST].some((value) => value && forgeHostOf(value) === host)) return true;
  const legacy = join(homedir(), '.config', 'glab-cli', 'config.yml');
  const platformHome = process.platform === 'darwin'
    ? join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32' ? env.LOCALAPPDATA : undefined;
  const xdg = env.XDG_CONFIG_HOME ?? platformHome;
  const system = (env.XDG_CONFIG_DIRS ?? (process.platform === 'linux' ? '/etc/xdg' : '')).split(delimiter).filter(Boolean);
  const paths = env.GLAB_CONFIG_DIR ? [join(env.GLAB_CONFIG_DIR, 'config.yml')]
    : [...new Set([legacy, ...[...(xdg ? [xdg] : []), ...system].map((dir) => join(dir, 'glab-cli', 'config.yml'))])];
  const path = paths.join('\0');
  if (glabHosts?.path === path && Date.now() - glabHosts.at < 5_000) return glabHosts.names.has(host);
  const names = new Set<string>();
  for (const file of paths) {
    try {
      const config = glabConfigSchema.parse(parse(readFileSync(file, 'utf8')));
      if (config.host) names.add(forgeHostOf(config.host));
      for (const name of Object.keys(config.hosts ?? {})) names.add(forgeHostOf(name));
      break;
    } catch { /* Missing or unreadable config. */ }
  }
  glabHosts = { path, at: Date.now(), names };
  return names.has(host);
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

  private cache(): Map<string, Entry> {
    const path = this.path ?? forgeHostCachePath(this.env);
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
    const path = this.path ?? forgeHostCachePath(this.env);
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
    if (glabKnows(host, this.env)) return { kind: 'gitlab', host, via: 'glab' };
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

  /** Only registered project remotes reach here, from the project page. No timers retry probes. */
  check(host: string, refresh = false): Promise<void> | undefined {
    if (!this.canProbe() || !forgeHostSchema.safeParse(host).success || this.configured(host)) return;
    const current = this.inFlight.get(host);
    if (current) return current;
    const previous = this.cache().get(host);
    if (previous?.via === 'choice') return;
    const ttl = previous?.via === 'unreachable' ? RETRY : (previous?.kind ? 30 : 1) * DAY;
    if ((!refresh && previous && this.now() < (previous.retryAfter ?? previous.checkedAt + ttl)) || this.inFlight.size >= CONCURRENT_LIMIT) return;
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
