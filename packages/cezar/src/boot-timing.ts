// Startup phase timings for `serve`: one log line, so a slow start can be read from the sidecar
// log instead of guessed at. `performance.now()` counts from process start, so the first mark
// also covers loading the module graph.

const marks: Array<{ phase: string; at: number }> = [];

/** Records that `phase` just finished. */
export function bootMark(phase: string, now: number = performance.now()): void {
  marks.push({ phase, at: now });
}

/** Each phase's own duration, in order, plus the total since process start. */
export function bootPhases(): { phases: Array<{ phase: string; ms: number }>; totalMs: number } {
  let previous = 0;
  const phases = marks.map(({ phase, at }) => {
    const ms = Math.max(0, Math.round(at - previous));
    previous = at;
    return { phase, ms };
  });
  return { phases, totalMs: Math.round(previous) };
}

/** `boot 812ms — modules 420 · workspace 12 · …` */
export function bootTimingLine(): string {
  const { phases, totalMs } = bootPhases();
  return `boot ${totalMs}ms — ${phases.map(({ phase, ms }) => `${phase} ${ms}`).join(' · ')}`;
}

export function resetBootMarks(): void {
  marks.length = 0;
}
