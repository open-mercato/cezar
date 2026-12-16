import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { AutomationTemplate } from '@open-mercato/cezar-contract';
import { AutomationStore } from './store.ts';

/**
 * The editor's "From your other projects" palette (spec 2026-09-14-automations-redesign Q7):
 * every OTHER registered project's automation definitions, read as templates. Read-only, from
 * each project's own `.ai/cezar/automations.json`; a project whose root is gone, has no
 * definitions file, or whose file cannot be read is simply absent from the answer — a broken
 * neighbour must never take the palette down.
 */
export function automationTemplatesOf(
  projects: ReadonlyArray<{ id: string; root: string; name?: string; status?: string }>,
  exclude?: string,
): AutomationTemplate[] {
  const templates: AutomationTemplate[] = [];
  for (const project of projects) {
    if (project.id === exclude || project.status === 'missing') continue;
    const dataDir = join(project.root, '.ai/cezar');
    if (!existsSync(join(dataDir, 'automations.json'))) continue;
    let definitions;
    try {
      definitions = AutomationStore.open(dataDir, { warn: () => undefined }).list();
    } catch {
      continue;
    }
    for (const definition of definitions) {
      if (definition.deferredStart) continue;
      // A tracker automation is not a valid template yet: the create form it would pre-fill
      // does not accept `kind: 'tracker'` (2026-09-19, no create/edit route for it either).
      if (definition.kind === 'tracker') continue;
      templates.push({
        project: { id: project.id, name: project.name || basename(project.root) },
        id: definition.id,
        name: definition.name,
        kind: definition.kind,
        ...(definition.schedule ? { schedule: definition.schedule } : {}),
        ...(definition.schedules ? { schedules: definition.schedules } : {}),
        ...(definition.timeZone ? { timeZone: definition.timeZone } : {}),
        ...(definition.events ? { events: definition.events } : {}),
        ...(definition.intervalSeconds !== undefined ? { intervalSeconds: definition.intervalSeconds } : {}),
        // The filters decide WHICH items launch; a copy without them launches for every item.
        ...(definition.kind === 'github' && definition.filters ? { filters: definition.filters } : {}),
        task: {
          prompt: definition.task.prompt,
          ...(definition.task.workflow ? { workflow: definition.task.workflow } : {}),
          ...(definition.task.steps ? { steps: definition.task.steps } : {}),
          ...(definition.task.runner ? { runner: definition.task.runner } : {}),
          ...(definition.task.model ? { model: definition.task.model } : {}),
          ...(definition.task.reasoningEffort ? { reasoningEffort: definition.task.reasoningEffort } : {}),
          ...(definition.task.autonomous !== undefined ? { autonomous: definition.task.autonomous } : {}),
          ...(definition.task.dispatch ? { dispatch: definition.task.dispatch } : {}),
          ...(definition.task.checkout ? { checkout: definition.task.checkout } : {}),
          ...(definition.task.allowForkHeads !== undefined ? { allowForkHeads: definition.task.allowForkHeads } : {}),
          ...(definition.task.tags?.length ? { tags: definition.task.tags.map(({ name }) => ({ name })) } : {}),
        },
      });
    }
  }
  return templates;
}
