import { ECOSYSTEMS, projectFiles, type DiscoveredCommand } from './ecosystems.ts';

/**
 * Commands a task's project already defines (spec `.ai/specs/2026-10-07-task-workspace.md` §6:
 * "Commands discovered from the project show their source file and run only after explicit
 * selection, in a new terminal tab. Manual commands are also allowed.").
 *
 * Discovery only — nothing here runs anything. The source file travels with every entry because
 * that is what makes a suggested command trustworthy: `dev` means one thing in `package.json`
 * and another in a `Makefile`. Every command comes from a file in the worktree (the ecosystem map
 * in `ecosystems.ts`, #2645); a project with none of those files is offered nothing.
 */

export type { DiscoveredCommand } from './ecosystems.ts';
export { parseMakefileTargets, parsePackageScripts } from './ecosystems.ts';

/**
 * Everything discoverable in a worktree, in map order.
 *
 * Never throws and never rejects: an unreadable file, a malformed manifest, a worktree that was
 * reclaimed mid-read — each is "nothing from that source", because this feeds a convenience list
 * and must not be able to break the drawer that shows it.
 */
export async function discoverCommands(worktree: string): Promise<DiscoveredCommand[]> {
  const project = await projectFiles(worktree);
  const found = await Promise.all(ECOSYSTEMS.map((ecosystem) => ecosystem.discover(project).catch(() => [])));
  return found.flat();
}

/**
 * What would install this worktree's in-tree dependencies when they are missing — a task worktree
 * starts without `node_modules`/`vendor`, and Node then resolves packages from the parent checkout,
 * which can be another version entirely. Each part comes from the project's own manager or
 * lockfile; one it does not declare is never guessed. Null when there is nothing to do.
 */
export async function installCommand(worktree: string): Promise<string | null> {
  const project = await projectFiles(worktree);
  const steps = await Promise.all(ECOSYSTEMS.map((ecosystem) => ecosystem.install?.(project).catch(() => null) ?? null));
  const commands = steps.filter((step): step is string => step !== null);
  return commands.length > 0 ? commands.join(' && ') : null;
}
