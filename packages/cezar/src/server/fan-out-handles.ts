import { basename, join } from 'node:path';
import { scheduleZoneOf } from '@open-mercato/cezar-contract';
import { loadConfig } from '../config.ts';
import { prepareBaseRef, type PrepareProjectPlace } from '../automations/prepare.ts';
import type { ItemRunStatus, ScheduleItemLauncher } from '../automations/schedule-runner.ts';
import { launchScheduledRun, type ResolveAutomationAgent } from '../automations/task-template.ts';
import type { RunStore } from '../runs/store.ts';
import type { RunManager } from '../workflows/run.ts';

/** What an item's task needs from the project it starts in. */
export interface ItemProject {
  root: string;
  manager: RunManager;
  store: RunStore;
}

/**
 * A routine across projects (spec 2026-12-16-multi-project-automations § 5): where an item's task
 * starts and where each project's script leg runs. Run now and Retry (createApp) and the timer
 * (startServer) build their handles from this one helper, so the two cannot drift.
 */
export function fanOutHandles(options: {
  /** Any covered project, the storing one included; undefined when it is not available here. */
  project: (projectId: string) => Promise<ItemProject | undefined>;
  /** A covered project's repo root for its script leg; undefined when it is not available here. */
  root: (projectId: string) => Promise<string | undefined>;
  timeZone: () => string;
  dispatchEnabled: () => boolean;
  /** Workspace-level agent/account routing for unpinned workspace-linked automations. */
  resolveAgent?: ResolveAutomationAgent;
  /** Injectable for tests. */
  launch?: typeof launchScheduledRun;
  baseRef?: (root: string) => Promise<string>;
}): {
  launchItem: ScheduleItemLauncher;
  itemRunStatus: (projectId: string, runId: string) => Promise<ItemRunStatus | undefined>;
  resolveProject: (projectId: string) => Promise<PrepareProjectPlace | undefined>;
} {
  const launch = options.launch ?? launchScheduledRun;
  const baseRef = options.baseRef ?? (async (root: string) => prepareBaseRef(root, (await loadConfig(root)).baseBranch));
  return {
    launchItem: async (definition, occurrence, receiptId, projectId) => {
      const target = await options.project(projectId);
      if (!target) throw new Error(`project ${projectId} is not available`);
      return launch({
        root: target.root, manager: target.manager, store: target.store, definition, occurrence, receiptId,
        projectName: basename(target.root), timeZone: scheduleZoneOf(definition, options.timeZone()), dispatchEnabled: options.dispatchEnabled(),
        resolveAgent: options.resolveAgent,
      });
    },
    // Whether an item's earlier task failed, so the next round starts it again.
    itemRunStatus: async (projectId, runId) => {
      const run = (await options.project(projectId))?.store.getRun(runId);
      if (!run) return undefined;
      // A failed run parked on an unanswered question, or idle-closed, still needs the user (#3038).
      const awaitingAnswer = run.status === 'failed' && (run.awaitingAnswerSince !== undefined || run.idleClosedAt !== undefined);
      return { status: run.status, ...(run.autoResumeAt ? { autoResumeAt: run.autoResumeAt } : {}), ...(awaitingAnswer ? { awaitingAnswer: true } : {}) };
    },
    resolveProject: async (projectId) => {
      const root = await options.root(projectId);
      return root === undefined ? undefined : { root, dataDir: join(root, '.ai/cezar'), baseRef: () => baseRef(root) };
    },
  };
}
