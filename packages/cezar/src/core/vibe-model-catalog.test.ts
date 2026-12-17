import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { discoverVibeModels, vibeModelsFromSession } from './vibe-model-catalog.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const MOCK = join(HERE, '..', '..', 'scripts', 'mock-vibe-acp.mjs');

/** The `session/new` result of the real 3.2.4 capture. */
function capturedSessionNew(): Record<string, unknown> {
  const lines = readFileSync(join(HERE, '__fixtures__', 'vibe', 'newonly.ndjson'), 'utf8').trim().split('\n');
  for (const line of lines) {
    const frame = (JSON.parse(line) as { frame?: { result?: Record<string, unknown> } }).frame;
    if (frame?.result && typeof frame.result.sessionId === 'string') return frame.result;
  }
  throw new Error('no session/new result in newonly.ndjson');
}

describe('Vibe model discovery', () => {
  it('lists the model select of a real session/new, marking the current value', () => {
    const models = vibeModelsFromSession(capturedSessionNew());
    expect(models.length).toBeGreaterThan(0);
    expect(new Set(models.map((m) => m.id)).size).toBe(models.length);
    expect(models.filter((m) => m.description.includes('your Vibe default'))).toHaveLength(1);
  });

  it('refuses a session without a model option rather than offering nothing', () => {
    expect(() => vibeModelsFromSession({ sessionId: 's', configOptions: [{ id: 'mode', options: [] }] })).toThrow(/model option/);
    expect(() => vibeModelsFromSession({ sessionId: 's' })).toThrow(/model option/);
  });

  it('discovers over ACP from the bundled mock', async () => {
    const models = await discoverVibeModels({ cwd: HERE, bin: MOCK, timeoutMs: 10_000 });
    expect(models.length).toBeGreaterThan(0);
  });

  it('rejects when the binary is missing', async () => {
    await expect(discoverVibeModels({ cwd: HERE, bin: join(HERE, 'no-such-vibe-acp'), timeoutMs: 5_000 })).rejects.toThrow();
  });
});
