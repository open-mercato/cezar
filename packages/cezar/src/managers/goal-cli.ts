import { parseArgs } from 'node:util';
import { withLocalApiToken } from '../server/local-api-token.ts';

/**
 * `cez goal tasks <goalId> [--since <iso>] [--json]`
 *
 * Read-only goal-scoped task query for prepare scripts (needs no CEZ_TASK_ID).
 * Queries the local cockpit's workspace API using `CEZ_API_URL`.
 */

export interface GoalCliIo {
  fetch: typeof fetch;
  log: (line: string) => void;
  error: (line: string) => void;
  env: NodeJS.ProcessEnv;
}

const defaultIo = (): GoalCliIo => ({
  fetch,
  log: (line) => console.log(line),
  error: (line) => console.error(line),
  env: process.env,
});

export async function runGoalCommand(argv: string[], io: GoalCliIo = defaultIo()): Promise<number> {
  io = { ...io, fetch: withLocalApiToken(io.fetch) };
  const [sub, ...rest] = argv;
  if (!sub || sub === '-h' || sub === '--help') {
    io.log('usage: cez goal tasks <goalId> [--since <iso>] [--json]');
    return 0;
  }
  if (sub !== 'tasks') {
    io.error(`cez goal: unknown subcommand "${sub}". Usage: cez goal tasks <goalId> [--since <iso>] [--json]`);
    return 2;
  }

  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        since: { type: 'string' },
        json: { type: 'boolean', default: false },
      },
    });
  } catch (err) {
    io.error(`cez goal tasks: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }

  const goalId = parsed.positionals[0];
  if (!goalId) {
    io.error('usage: cez goal tasks <goalId> [--since <iso>] [--json]');
    return 2;
  }

  const sinceRaw = parsed.values.since?.trim();
  const sinceMs = sinceRaw ? Date.parse(sinceRaw) : NaN;
  if (sinceRaw && !Number.isFinite(sinceMs)) {
    io.error(`cez goal tasks: invalid --since timestamp "${sinceRaw}"`);
    return 2;
  }

  const baseUrl = (io.env.CEZ_API_URL || '').replace(/\/+$/, '');
  if (!baseUrl) {
    io.error('cez goal tasks: CEZ_API_URL is not set (requires a running cockpit).');
    return 2;
  }

  try {
    const managersRes = await io.fetch(`${baseUrl}/api/v1/workspace/managers`);
    if (!managersRes.ok) {
      io.error(`cez goal tasks: failed to list managers (HTTP ${managersRes.status})`);
      return 1;
    }
    const { managers } = (await managersRes.json()) as { managers: Array<{ id: string }> };

    let tasks: Array<Record<string, unknown>> | null = null;
    for (const manager of managers ?? []) {
      const detailRes = await io.fetch(
        `${baseUrl}/api/v1/workspace/managers/${encodeURIComponent(manager.id)}/goals/${encodeURIComponent(goalId)}`,
      );
      if (detailRes.status === 404) continue;
      if (!detailRes.ok) {
        io.error(`cez goal tasks: failed to read goal ${goalId} (HTTP ${detailRes.status})`);
        return 1;
      }
      const detail = (await detailRes.json()) as { tasks?: Array<Record<string, unknown>> };
      tasks = detail.tasks ?? [];
      break;
    }

    if (tasks === null) {
      io.error(`cez goal tasks: goal "${goalId}" not found.`);
      return 1;
    }

    const filtered = Number.isFinite(sinceMs)
      ? tasks.filter((t) => {
          const ts = Date.parse(String(t.lastActivityAt ?? t.updatedAt ?? t.finishedAt ?? t.startedAt ?? t.createdAt ?? ''));
          return Number.isFinite(ts) && ts >= sinceMs;
        })
      : tasks;

    if (parsed.values.json) {
      io.log(JSON.stringify(filtered));
    } else {
      for (const t of filtered) {
        io.log(`${String(t.runId ?? t.id ?? '')}\t${String(t.state ?? t.status ?? '')}\t${String(t.title ?? '')}`);
      }
    }
    return 0;
  } catch (err) {
    io.error(`cez goal tasks: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}
