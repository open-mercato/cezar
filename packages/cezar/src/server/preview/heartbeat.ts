import { isLoopbackHostHeader } from '../capabilities.ts';

/**
 * Loopback ports the cockpit's plain Preview tab reported showing (`POST /api/v1/preview/heartbeat`).
 * Plain Preview frames the dev server directly, so neither the Design Mode mirror nor an
 * ESTABLISHED socket proves it is on screen; the heartbeat does (PR #2657 review, finding 2).
 */

/** Ports remembered at once: a handful of Preview tabs, never a growing map. */
export const MAX_HEARTBEAT_PORTS = 32;

const lastSeen = new Map<number, number>();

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

/** Record a heartbeat for `raw`; false when it is not a loopback `http://` address. */
export function recordPreviewHeartbeat(raw: string, now = Date.now()): boolean {
  const port = heartbeatPort(raw);
  if (port === null) return false;
  lastSeen.delete(port); // re-insert so Map order stays least-recently-seen first
  lastSeen.set(port, now);
  while (lastSeen.size > MAX_HEARTBEAT_PORTS) lastSeen.delete(lastSeen.keys().next().value!);
  return true;
}

/** Ports heartbeated within `withinMs`; older entries are dropped on the way. */
export function heartbeatPorts(withinMs: number, now = Date.now()): number[] {
  const out: number[] = [];
  for (const [port, seen] of lastSeen) {
    if (now - seen <= withinMs) out.push(port);
    else lastSeen.delete(port);
  }
  return out;
}

/** Tests only. */
export function resetPreviewHeartbeats(): void {
  lastSeen.clear();
}
