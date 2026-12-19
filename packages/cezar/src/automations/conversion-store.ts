import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  automationConversionProposalSchema,
  automationConversionRecordSchema,
  JOB_CONVERSION_PREFIX,
  type AutomationConversionProposal,
} from '@open-mercato/cezar-contract';

/**
 * Per-project store for automation-to-script conversion proposals, active converter runs,
 * and suggestion dismissals. Lives in `.ai/cezar/automation-proposals.json` (atomic tmp/rename,
 * zod-validated, corrupt → empty). Never required: deleting the file resets proposals cleanly.
 */

export const AUTOMATION_PROPOSALS_FILE = 'automation-proposals.json';

const activeConverterSchema = z.object({
  runId: z.string(),
  projectId: z.string(),
  startedAt: z.string(),
  branch: z.string().optional(),
  note: z.string().optional(),
  /** Last step the converter reported (1-based). */
  step: z.number().int().min(1).max(6).optional(),
});
export type ActiveConverterInfo = z.infer<typeof activeConverterSchema>;

const proposalsFileSchema = z.object({
  version: z.literal(1).default(1),
  proposals: z.record(z.string(), automationConversionProposalSchema).default({}),
  activeConverters: z.record(z.string(), activeConverterSchema).default({}),
  /** ISO timestamp until which the quiet suggestion line is hidden (30d on dismiss, 90d on keep). */
  dismissedUntil: z.record(z.string(), z.string()).default({}),
  /** A manager job has no definition to carry its conversion record, so it lives here. */
  jobConversions: z.record(z.string(), automationConversionRecordSchema.extend({
    replacedBy: z.object({ projectId: z.string(), automationId: z.string() }).optional(),
  })).default({}),
});
export type JobConversionRecord = ProposalsFile['jobConversions'][string];
type ProposalsFile = z.infer<typeof proposalsFileSchema>;

const emptyFile = (): ProposalsFile => ({
  version: 1,
  proposals: {},
  activeConverters: {},
  dismissedUntil: {},
  jobConversions: {},
});

export class AutomationConversionStore {
  readonly filePath: string;
  private readonly tmpPath: string;

  constructor(private readonly dataDir: string) {
    this.filePath = join(dataDir, AUTOMATION_PROPOSALS_FILE);
    this.tmpPath = join(dataDir, `${AUTOMATION_PROPOSALS_FILE}.tmp`);
  }

  private read(): ProposalsFile {
    if (!existsSync(this.filePath)) return emptyFile();
    try {
      const raw: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'));
      const parsed = proposalsFileSchema.safeParse(raw);
      return parsed.success ? parsed.data : emptyFile();
    } catch {
      return emptyFile();
    }
  }

  private write(data: ProposalsFile): void {
    mkdirSync(this.dataDir, { recursive: true });
    writeFileSync(this.tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    renameSync(this.tmpPath, this.filePath);
  }

  getProposal(automationId: string): AutomationConversionProposal | null {
    return this.read().proposals[automationId] ?? null;
  }

  setProposal(proposal: AutomationConversionProposal): void {
    const data = this.read();
    data.proposals[proposal.automationId] = proposal;
    const active = data.activeConverters[proposal.automationId];
    if (active && active.runId === proposal.converterRunId) {
      delete data.activeConverters[proposal.automationId];
    }
    this.write(data);
  }

  deleteProposal(automationId: string): boolean {
    const data = this.read();
    const existed = Object.hasOwn(data.proposals, automationId);
    if (!existed) return false;
    delete data.proposals[automationId];
    this.write(data);
    return true;
  }

  getActiveConverter(automationId: string): ActiveConverterInfo | null {
    return this.read().activeConverters[automationId] ?? null;
  }

  setActiveConverter(automationId: string, info: ActiveConverterInfo): void {
    const data = this.read();
    data.activeConverters[automationId] = info;
    this.write(data);
  }

  /** Records the converter's step; false when `runId` is not the active converter. */
  setConverterStep(automationId: string, runId: string, step: number): boolean {
    const data = this.read();
    const active = data.activeConverters[automationId];
    if (!active || active.runId !== runId) return false;
    data.activeConverters[automationId] = { ...active, step: Math.max(active.step ?? 0, step) };
    this.write(data);
    return true;
  }

  getJobConversion(id: string): JobConversionRecord | null {
    return this.read().jobConversions[id] ?? null;
  }

  setJobConversion(id: string, record: JobConversionRecord): void {
    const data = this.read();
    data.jobConversions[id] = record;
    this.write(data);
  }

  clearActiveConverter(automationId: string): void {
    const data = this.read();
    if (!Object.hasOwn(data.activeConverters, automationId)) return;
    delete data.activeConverters[automationId];
    this.write(data);
  }

  /** True when `runId` is a converter run started in this project (active or recently proposed). */
  isConverterRun(runId: string): boolean {
    if (!runId) return false;
    const data = this.read();
    for (const active of Object.values(data.activeConverters)) {
      if (active.runId === runId) return true;
    }
    for (const proposal of Object.values(data.proposals)) {
      if (proposal.converterRunId === runId) return true;
    }
    return false;
  }

  getDismissedUntil(automationId: string): string | undefined {
    return this.read().dismissedUntil[automationId];
  }

  setDismissedUntil(automationId: string, untilIso: string): void {
    const data = this.read();
    data.dismissedUntil[automationId] = untilIso;
    this.write(data);
  }

  deleteForAutomation(automationId: string): void {
    const data = this.read();
    let changed = false;
    if (Object.hasOwn(data.proposals, automationId)) { delete data.proposals[automationId]; changed = true; }
    if (Object.hasOwn(data.activeConverters, automationId)) { delete data.activeConverters[automationId]; changed = true; }
    if (Object.hasOwn(data.dismissedUntil, automationId)) { delete data.dismissedUntil[automationId]; changed = true; }
    if (changed) this.write(data);
  }

  /** Drop proposals for automations that no longer exist. */
  pruneMissingAutomations(validIds: ReadonlySet<string>): void {
    const data = this.read();
    const known = (id: string) => validIds.has(id) || id.startsWith(JOB_CONVERSION_PREFIX);
    let changed = false;
    for (const id of Object.keys(data.proposals)) {
      if (!known(id)) { delete data.proposals[id]; changed = true; }
    }
    for (const id of Object.keys(data.activeConverters)) {
      if (!known(id)) { delete data.activeConverters[id]; changed = true; }
    }
    for (const id of Object.keys(data.dismissedUntil)) {
      if (!known(id)) { delete data.dismissedUntil[id]; changed = true; }
    }
    if (changed) this.write(data);
  }

  snapshot(): ProposalsFile {
    return this.read();
  }
}
