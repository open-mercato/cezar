/**
 * Trial mode (`CEZ_TRIAL=1`, `.ai/specs/2026-11-26-manager-workspace/TRY-ON-MY-DATA.md`): the
 * cockpit runs on a throwaway snapshot of the user's real state, under `CEZ_DRY_RUN=1`.
 */
export function trialMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CEZ_TRIAL === '1';
}

/** Only on a dry-run server may the AI sort and a manager's chat turns reach the real agent CLIs;
 *  every task run, GitHub call and notifier stays mocked. `CEZ_TRIAL` alone widens nothing. */
export function trialRealAi(env: NodeJS.ProcessEnv = process.env): boolean {
  return trialMode(env) && env.CEZ_DRY_RUN === '1';
}
