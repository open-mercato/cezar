import { z } from 'zod';
import {
  trackerTriggerSchema,
  automationScheduleSchema,
  automationSchedulesSchema,
  automationScheduleIssue,
  isValidTimeZone,
  prepareInputSchema,
  localTimeZone,
  nextOccurrence,
  scheduleTimingIssue,
  scheduleZoneOf,
  scheduleLabel,
  schedulesOf,
  type AutomationSchedule,
} from '@open-mercato/cezar-contract';
import { automationEventSchema, automationFiltersSchema, automationTaskSchema } from './types.ts';
import { validateAutomationPrompt } from './task-template.ts';

/**
 * The checks `POST /automations` runs, shared with the import engine (spec
 * 2026-11-04-automations-and-config-export-import) so an imported row is refused for exactly the
 * reasons a hand-created one would be.
 */
export const automationEditableSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(2_000).optional(),
    enabled: z.boolean().optional(),
    /** Omitted on create = `github`; omitted on update = the stored kind (spec 2026-09-14). */
    kind: z.enum(['github', 'schedule', 'tracker']).optional(),
    events: z.array(automationEventSchema).min(1).max(11).optional(),
    intervalSeconds: z.number().int().min(60).max(86_400).optional(),
    filters: automationFiltersSchema.optional(),
    trackerTrigger: trackerTriggerSchema.optional(),
    schedule: automationScheduleSchema.optional(),
    schedules: automationSchedulesSchema.optional(),
    timeZone: z.string().max(100).optional(),
    task: automationTaskSchema,
    /** A script that runs before the agent (spec 2026-12-15-automation-prepare-scripts). */
    prepare: prepareInputSchema.optional(),
  })
  .strict();
export type AutomationEditableBody = z.infer<typeof automationEditableSchema>;
export type AutomationKind = 'github' | 'schedule' | 'tracker';

/**
 * The kind rules the storage schema also enforces, answered as a 400 message rather than a zod
 * issue path (spec 2026-09-14 § Data Model): a poll needs its three keys; a schedule needs its
 * schedule and carries no GitHub filter.
 */
export function automationKindIssue(body: AutomationEditableBody, kind: AutomationKind): string | null {
  const timingIssue = automationScheduleIssue(body, kind);
  if (timingIssue) return timingIssue;
  if (kind === 'tracker') {
    if (body.timeZone !== undefined) return 'a tracker automation has no time zone';
    return body.trackerTrigger ? null : 'Choose an event to finish configuring this automation';
  }
  if (kind === 'schedule') {
    if (body.timeZone !== undefined && !isValidTimeZone(body.timeZone)) return `unknown time zone "${body.timeZone}"; use an IANA name such as Europe/Warsaw`;
    const timing = scheduleTimingIssue(body, scheduleZoneOf(body, localTimeZone()));
    if (timing) return timing;
    if (body.events || body.filters || body.intervalSeconds !== undefined || body.trackerTrigger) return 'a scheduled automation has no GitHub filter';
    return null;
  }
  if (!body.events?.length) return 'a GitHub automation needs at least one event';
  if (body.intervalSeconds === undefined) return 'a GitHub automation needs a poll interval';
  if (!body.filters) return 'a GitHub automation needs its bounded filter';
  if (body.schedule) return 'a GitHub automation has no schedule';
  if (body.timeZone !== undefined) return 'a GitHub automation has no time zone';
  return null;
}

/**
 * A one-time schedule can only be ENABLED while its instant is still ahead (#771): enabling one
 * that has passed would arm nothing and sit "enabled" forever. Saved paused, it is a draft and is
 * accepted; Run now still works on it.
 */
export function oncePassedIssue(schedule: AutomationSchedule | undefined, enabled: boolean, now = Date.now(), timeZone = localTimeZone()): string | null {
  if (!enabled || schedule?.type !== 'once') return null;
  if (nextOccurrence(schedule, now, timeZone) !== null) return null;
  return `the one-time schedule (${scheduleLabel(schedule)}, ${timeZone}) is not in the future; pick a later time`;
}

/** The project-bound checks, injected because they read the tracker driver and agent accounts. */
export interface AutomationInputChecks {
  trackerTriggerIssue(trigger: AutomationEditableBody['trackerTrigger']): Promise<string | null>;
  accountIssue(task: AutomationEditableBody['task']): Promise<string | null>;
}

/** Every create-route check in order; the first refusal, or null. */
export async function automationInputIssue(
  body: AutomationEditableBody,
  kind: AutomationKind,
  enable: boolean,
  checks: AutomationInputChecks,
): Promise<string | null> {
  const kindIssue = automationKindIssue(body, kind);
  if (kindIssue) return kindIssue;
  if (kind === 'tracker') {
    const issue = await checks.trackerTriggerIssue(body.trackerTrigger);
    if (issue) return issue;
  }
  const passedIssue = oncePassedIssue(schedulesOf(body)[0], enable, Date.now(), scheduleZoneOf(body, localTimeZone()));
  if (passedIssue) return passedIssue;
  const prepareProblem = prepareIssue(body, kind);
  if (prepareProblem) return prepareProblem;
  const promptIssue = validateAutomationPrompt(body.task.prompt, kind, { prepare: Boolean(body.prepare) });
  if (promptIssue) return promptIssue;
  return checks.accountIssue(body.task);
}

/** A prepare script needs a schedule; only a script-only automation may leave the prompt empty. */
export function prepareIssue(body: Pick<AutomationEditableBody, 'prepare' | 'task'>, kind: AutomationKind): string | null {
  if (body.prepare && kind !== 'schedule') return 'a prepare script is available on scheduled automations only';
  if (body.prepare?.agentWhen !== 'never' && !body.task.prompt.trim()) return 'the task needs a prompt';
  return null;
}
