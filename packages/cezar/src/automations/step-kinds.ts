/**
 * A routine's own steps (#3043 follow-up): besides agent and check steps, a step may run a file
 * from the scripts store (`script`) or a named workflow (`workflow`). Both are expanded into plain
 * steps when a run starts, so the workflow executor never sees them.
 */
import { join } from 'node:path';
import { AUTOMATION_RUN_STEPS_MAX, type AutomationScriptChange, type PreparePin } from '@open-mercato/cezar-contract';
import { loadWorkflows } from '../workflows/load.ts';
import { stepsIssue, type WorkflowDef, type WorkflowStepDef } from '../workflows/types.ts';
import { STORE_PIN_PREFIX, readStoreFile, scriptsDir, sha256, storeHelpers } from './script-store.ts';
import type { AutomationStore } from './store.ts';
import type { AutomationDefinition } from './types.ts';

export type RoutineStep = NonNullable<AutomationDefinition['task']['steps']>[number];
type ScriptStep = Extract<RoutineStep, { script: string }>;
type WorkflowStep = Extract<RoutineStep, { workflow: string }>;

const isScript = (step: RoutineStep): step is ScriptStep => typeof (step as { script?: unknown }).script === 'string';
const isWorkflow = (step: RoutineStep): step is WorkflowStep => typeof (step as { workflow?: unknown }).workflow === 'string';

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

function interpreter(path: string): string {
  if (/\.(?:m|c)?js$/.test(path)) return 'node';
  if (/\.py$/.test(path)) return 'python3';
  return 'bash';
}

// A preceding agent step (or a queue wait) may outlive the approvals checked at launch.
const verifyScriptFiles = `
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
for (const [file, approved] of JSON.parse(process.argv[1])) {
  try {
    if (approved && createHash('sha256').update(readFileSync(file)).digest('hex') === approved) continue;
  } catch {}
  console.error(file + ' is missing or changed since approval. Review the script in the routine.');
  process.exit(1);
}
`;

function scriptStepCommand(path: string, pins?: readonly PreparePin[]): string {
  const dir = scriptsDir();
  const script = `CEZ_SCRIPTS_DIR=${quote(dir)} ${interpreter(path)} ${quote(join(dir, path))}`;
  if (!pins) return script;
  const approved = new Map(pins.map(pin => [pin.path, pin.sha256]));
  const files = [path, ...storeHelpers(path)].map(file => [join(dir, file), approved.get(STORE_PIN_PREFIX + file) ?? null]);
  return `${quote(process.execPath)} -e ${quote(verifyScriptFiles)} ${quote(JSON.stringify(files))} && ${script}`;
}

const label = (step: RoutineStep) => step.name?.trim() || step.id;

/**
 * The steps a run executes: script steps become check steps, workflow steps become that workflow's
 * steps as it is now. Throws, with the message the save or the run shows, when it cannot.
 */
export async function expandRoutineSteps(root: string, steps: readonly RoutineStep[], workflows?: readonly WorkflowDef[], pins?: readonly PreparePin[]): Promise<WorkflowStepDef[]> {
  const catalog = steps.some(isWorkflow) ? workflows ?? (await loadWorkflows(root)).workflows : [];
  const firstIdOf = new Map<string, string>();
  const expanded: WorkflowStepDef[] = [];
  const inner = new Set<WorkflowStepDef>();
  let blamed: { step: WorkflowStep; count: number } | undefined;
  for (const step of steps) {
    if (isScript(step)) {
      firstIdOf.set(step.id, step.id);
      expanded.push({
        id: step.id, name: step.name ?? step.script.split('/').pop()!, command: scriptStepCommand(step.script, pins),
        ...(step.timeoutMs !== undefined ? { timeoutMs: step.timeoutMs } : {}),
        ...(step.secrets ? { secrets: step.secrets } : {}),
      });
      continue;
    }
    if (isWorkflow(step)) {
      const workflow = catalog.find((item) => item.name === step.workflow);
      if (!workflow) throw new Error(`Step "${label(step)}" runs workflow "${step.workflow}", which this project does not have.`);
      if (workflow.graph) throw new Error(`Step "${label(step)}" runs workflow "${step.workflow}", a graph workflow, which cannot run as a step.`);
      if (!workflow.steps.length) throw new Error(`Step "${label(step)}" runs workflow "${step.workflow}", which has no steps.`);
      const ids = new Map(workflow.steps.map((inner) => [inner.id, `${step.id}.${inner.id}`]));
      firstIdOf.set(step.id, ids.get(workflow.steps[0]!.id)!);
      for (const one of workflow.steps) {
        const copy = { ...one, id: ids.get(one.id)!, ...(one.onFail ? { onFail: { ...one.onFail, retry: ids.get(one.onFail.retry) ?? one.onFail.retry } } : {}) };
        inner.add(copy);
        expanded.push(copy);
      }
      if (!blamed && workflow.steps.length > 1) blamed = { step, count: workflow.steps.length };
      continue;
    }
    firstIdOf.set(step.id, step.id);
    expanded.push(step);
  }
  // A routine step that loops back to a workflow step retries that workflow from its first step.
  const remapped = expanded.map((step) => step.onFail && !inner.has(step) && firstIdOf.has(step.onFail.retry)
    ? { ...step, onFail: { ...step.onFail, retry: firstIdOf.get(step.onFail.retry)! } }
    : step);
  if (remapped.length > AUTOMATION_RUN_STEPS_MAX) {
    const where = blamed ? `Step "${label(blamed.step)}" runs workflow "${blamed.step.workflow}" (${blamed.count} steps): the routine` : 'The routine';
    throw new Error(`${where} would run ${remapped.length} steps, and a run allows at most ${AUTOMATION_RUN_STEPS_MAX}.`);
  }
  const issue = stepsIssue(remapped);
  if (issue) throw new Error(issue);
  return remapped;
}

/** Why the steps cannot be saved, or null. */
export async function routineStepsIssue(root: string, steps: readonly RoutineStep[] | undefined): Promise<string | null> {
  if (!steps) return null;
  const ids = steps.map((step) => step.id);
  const dup = ids.find((id, index) => ids.indexOf(id) !== index);
  if (dup) return `duplicate step id "${dup}"`;
  try {
    await expandRoutineSteps(root, steps);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Every stored file the script steps run: the scripts and the helpers they load. */
export function stepScriptFiles(steps: readonly RoutineStep[] | undefined): string[] {
  const scripts = (steps ?? []).filter(isScript).map((step) => step.script);
  return [...new Set(scripts.flatMap((path) => [path, ...storeHelpers(path)]))];
}

/** Approve new references on save. An explicit enable approves every file again. */
export function pinStepScripts(
  steps: readonly RoutineStep[] | undefined,
  previous?: Pick<AutomationDefinition, 'task' | 'stepPins'>,
): PreparePin[] | undefined {
  const files = stepScriptFiles(steps);
  if (!files.length) return undefined;
  const oldFiles = new Set(stepScriptFiles(previous?.task.steps));
  const oldPins = new Map((previous?.stepPins ?? []).map(pin => [pin.path, pin]));
  const pins = files.flatMap((path) => {
    const key = STORE_PIN_PREFIX + path;
    if (oldFiles.has(path)) {
      const pin = oldPins.get(key);
      return pin ? [pin] : [];
    }
    const bytes = readStoreFile(path);
    return bytes ? [{ path: key, sha256: sha256(bytes) }] : [];
  });
  if (pins.length > 40) throw new Error('Script steps may run at most 40 stored files, counting the helpers they load.');
  return pins;
}

/** Approve the given stored files (`<path>` → sha256) for a routine whose steps run them. */
export function approveStepScripts(pins: readonly PreparePin[] | undefined, approved: Record<string, string>): PreparePin[] {
  const keys = new Map(Object.entries(approved).map(([path, hash]) => [STORE_PIN_PREFIX + path, hash]));
  return [...(pins ?? []).filter((pin) => !keys.has(pin.path)), ...[...keys].map(([path, hash]) => ({ path, sha256: hash }))];
}

/** The first stored file a script step runs whose content differs from what was approved. */
export function changedStepPin(definition: Pick<AutomationDefinition, 'task' | 'stepPins'>): Omit<AutomationScriptChange, 'at'> | undefined {
  const files = stepScriptFiles(definition.task.steps);
  if (!files.length) return undefined;
  const pinned = new Map((definition.stepPins ?? []).map((pin) => [pin.path, pin.sha256]));
  for (const path of files) {
    const key = STORE_PIN_PREFIX + path;
    const bytes = readStoreFile(path);
    const currentSha256 = bytes ? sha256(bytes) : undefined;
    const approvedSha256 = pinned.get(key);
    // A missing script with no pin is not a change: the step fails as "No such file".
    if (currentSha256 !== approvedSha256 && (approvedSha256 || currentSha256)) {
      return { path: key, ...(approvedSha256 ? { approvedSha256 } : {}), ...(currentSha256 ? { currentSha256 } : {}) };
    }
  }
  return undefined;
}

/** What a step runs on the machine: a changed script or command is what an agent may not approve. */
export function stepsRunKey(steps: readonly RoutineStep[] | undefined): string {
  return JSON.stringify((steps ?? []).flatMap((step) => isScript(step) ? [['script', step.script]]
    : 'command' in step && step.command ? [['command', step.command]] : []));
}

export function stepsRunCommands(steps: readonly RoutineStep[] | undefined): boolean {
  return stepsRunKey(steps) !== '[]';
}

/** Publish an approval hold against the same revision the launch inspected. */
export function pauseChangedSteps(store: AutomationStore, definition: AutomationDefinition, change: Omit<AutomationScriptChange, 'at'>): number {
  const current = store.get(definition.id);
  if (!current || current.revision !== definition.revision) return definition.revision;
  const publish = (next: AutomationDefinition) => store.setState(next.id, state => ({
    ...state, revision: next.revision, scriptChange: { ...change, at: new Date().toISOString() },
  }));
  if (!current.enabled) {
    publish(current);
    return current.revision;
  }
  const { id, revision, createdAt: _createdAt, updatedAt: _updatedAt, ...editable } = current;
  return store.update(id, revision, { ...editable, enabled: false }, publish).revision;
}
