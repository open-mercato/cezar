/**
 * Whether `cezar serve` may open the user's browser (item-53a744). Only a human at a terminal
 * gets a tab: a server an agent, a script or a service starts must never pop one.
 */
export function shouldOpenBrowser(opts: {
  noOpenFlag: boolean;
  env: NodeJS.ProcessEnv;
  interactive: boolean;
}): boolean {
  if (opts.noOpenFlag) return false;
  const { env } = opts;
  if (env.CEZAR_NO_OPEN === '1' || env.CEZAR_NO_OPEN === 'true') return false;
  // Every cezar task agent carries these; a server it boots (QA, preview) is never the user's.
  if (env.CEZ_TASK_ID || env.CEZ_TREE_DIR || env.CEZ_HANDOFF_FILE) return false;
  return opts.interactive;
}
