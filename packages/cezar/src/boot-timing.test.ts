import { afterEach, describe, expect, it } from 'vitest';
import { bootMark, bootPhases, bootTimingLine, resetBootMarks } from './boot-timing.ts';

describe('boot timing', () => {
  afterEach(resetBootMarks);

  it('reports each phase as the time since the previous mark, the first since process start', () => {
    bootMark('modules', 300);
    bootMark('store', 450.4);
    bootMark('listening', 700);
    expect(bootPhases()).toEqual({
      phases: [
        { phase: 'modules', ms: 300 },
        { phase: 'store', ms: 150 },
        { phase: 'listening', ms: 250 },
      ],
      totalMs: 700,
    });
    expect(bootTimingLine()).toBe('boot 700ms — modules 300 · store 150 · listening 250');
  });
});
