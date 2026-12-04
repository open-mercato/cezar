import { isLoopbackHostHeader } from '../capabilities.ts';

/**
 * Loopback ports the cockpit's plain Preview tab reported showing (`POST /api/v1/preview/heartbeat`).
 * Plain Preview frames the dev server directly, so neither the Design Mode mirror nor an
 * ESTABLISHED socket proves it is on screen; the heartbeat does (PR #2657 review, finding 2).
 * Keyed by (runId, port): only the previewed task's server is spared; an older cockpit sends no
 * runId, and its beat spares the port for every task, as before.
 */

/** Entries remembered at once: a handful of Preview tabs, never a growing map. */
export const MAX_HEARTBEAT_PORTS = 32;

/** `${runId}\n${port}`, or `\n${port}` for a beat without a runId. */
const lastSeen = new Map<string, number>();

const key = (port: number, runId?: string): string => `${runId ?? ''}\n${port}`;

/** The port a loopback `http://` URL names, or null for anything else. */
export function heartbeatPort(raw: string): number | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' || !isLoopbackHostHeader(url.host)) return null;
  return url.port === '' ? 80 : Number(url.port);
}

/** Record a heartbeat for `raw` shown by `runId`'s Preview; false when it is not a loopback `http://` address. */
export function recordPreviewHeartbeat(raw: string, now = Date.now(), runId?: string): boolean {
  const port = heartbeatPort(raw);
  if (port === null) return false;
  const k = key(port, runId || undefined);
  lastSeen.delete(k); // re-insert so Map order stays least-recently-seen first
  lastSeen.set(k, now);
  while (lastSeen.size > MAX_HEARTBEAT_PORTS) lastSeen.delete(lastSeen.keys().next().value!);
  return true;
}

/**
 * Ports heartbeated within `withinMs`; older entries are dropped on the way. With `runId`, only
 * the ports that run's Preview (or a runId-less beat) reported; without it, every port.
 */
export function heartbeatPorts(withinMs: number, now = Date.now(), runId?: string): number[] {
  const out = new Set<number>();
  for (const [k, seen] of lastSeen) {
    if (now - seen > withinMs) {
      lastSeen.delete(k);
      continue;
    }
    const split = k.lastIndexOf('\n');
    const owner = k.slice(0, split);
    if (runId === undefined || owner === '' || owner === runId) out.add(Number(k.slice(split + 1)));
  }
  return [...out];
}

/** Tests only. */
export function resetPreviewHeartbeats(): void {
  lastSeen.clear();
}
