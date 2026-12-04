import { afterEach, describe, expect, it } from 'vitest';
import { mirroredPorts } from './design-proxy.ts';
import { heartbeatPorts, MAX_HEARTBEAT_PORTS, recordPreviewHeartbeat, resetPreviewHeartbeats } from './heartbeat.ts';

/** Plain Preview's heartbeat registry (PR #2657 review, finding 2). */
describe('the Preview heartbeat registry', () => {
  afterEach(() => resetPreviewHeartbeats());

  it('records the port of a loopback http:// address, and nothing else', () => {
    expect(recordPreviewHeartbeat('http://localhost:5173/app?x=1', 1_000)).toBe(true);
    expect(recordPreviewHeartbeat('http://127.0.0.1/', 1_000)).toBe(true);
    expect(recordPreviewHeartbeat('http://[::1]:4000', 1_000)).toBe(true);
    for (const refused of ['https://localhost:5174', 'http://example.com:5175', 'http://10.0.0.2:5176', 'not a url']) {
      expect(recordPreviewHeartbeat(refused, 1_000)).toBe(false);
    }
    expect(heartbeatPorts(60_000, 1_000).sort((a, b) => a - b)).toEqual([80, 4000, 5173]);
  });

  it('forgets a port once its last heartbeat is older than the window', () => {
    recordPreviewHeartbeat('http://localhost:5173/', 0);
    expect(heartbeatPorts(60_000, 60_000)).toEqual([5173]);
    expect(heartbeatPorts(60_000, 60_001)).toEqual([]);
  });

  it('keeps at most the cap, dropping the least recently seen', () => {
    for (let i = 0; i <= MAX_HEARTBEAT_PORTS; i++) recordPreviewHeartbeat(`http://localhost:${3000 + i}/`, i);
    const ports = heartbeatPorts(1e9, MAX_HEARTBEAT_PORTS);
    expect(ports).toHaveLength(MAX_HEARTBEAT_PORTS);
    expect(ports).not.toContain(3000);
  });

  it("spares a run-keyed beat's port for that run only, and a runId-less beat's for every run", () => {
    recordPreviewHeartbeat('http://localhost:5173/', 1_000, 'run-a');
    recordPreviewHeartbeat('http://localhost:4000/', 1_000); // an older cockpit
    expect(heartbeatPorts(60_000, 1_000, 'run-a').sort((a, b) => a - b)).toEqual([4000, 5173]);
    expect(heartbeatPorts(60_000, 1_000, 'run-b')).toEqual([4000]);
    expect(heartbeatPorts(60_000, 1_000).sort((a, b) => a - b)).toEqual([4000, 5173]);
    expect(mirroredPorts(60_000, 1_000, 'run-b').has(5173)).toBe(false);
    expect(mirroredPorts(60_000, 1_000, 'run-a').has(5173)).toBe(true);
  });

  it('is part of what the idle process stop asks for', () => {
    recordPreviewHeartbeat('http://localhost:5173/');
    expect(mirroredPorts().has(5173)).toBe(true);
    expect(mirroredPorts(60_000, Date.now() + 120_000).has(5173)).toBe(false);
  });
});
