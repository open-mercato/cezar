import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FORMAT_BOUND_GLOBAL_HEADING, GLOBAL_INSTRUCTIONS_HEADING, LEGACY_GLOBAL_HEADINGS, MANAGER_GLOBAL_INSTRUCTIONS_HEADING, LEAN_WORK_INSTRUCTION, RESPONSE_STYLE_HEADING, SHORT_RESPONSE_INSTRUCTION, WORK_STYLE_HEADING, instructSpec, readGlobalInstructions, readInstructionSettings, readResponseStyle, readWorkStyle, withGlobalInstructions } from './global-instructions.ts';
import { AntigravityRunner } from './antigravity-runner.ts';
import { ClaudeCliRunner } from './claude-cli-runner.ts';
import { CodexAppServerRunner } from './codex-app-server-runner.ts';
import { createRunner } from './runner-factory.ts';
import { workspaceConfigPath } from '../paths.ts';

const RULE = 'Run only checks relevant to the change.';

describe('global instructions for every model call', () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const configWith = (value: unknown): string => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-global-'));
    dirs.push(dir);
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ version: 1, systemPrompt: value }));
    return path;
  };

  it('reads Settings → Global instructions, and nothing from a missing, blank, oversized or broken file', () => {
    expect(readGlobalInstructions(configWith(`  ${RULE}  `))).toBe(RULE);
    expect(readGlobalInstructions(configWith('   '))).toBeUndefined();
    expect(readGlobalInstructions(configWith('x'.repeat(20_001)))).toBeUndefined();
    expect(readGlobalInstructions(configWith(42))).toBeUndefined();
    expect(readGlobalInstructions(join(tmpdir(), 'cez-no-such-dir', 'config.json'))).toBeUndefined();
    const broken = configWith(RULE);
    writeFileSync(broken, '{');
    expect(readGlobalInstructions(broken)).toBeUndefined();
  });

  it('puts them first, once, and tells the agent to pass them to its subagents', () => {
    expect(withGlobalInstructions(undefined, RULE)).toBe(`${GLOBAL_INSTRUCTIONS_HEADING}\n\n${RULE}`);
    expect(withGlobalInstructions('Write JSON.', RULE)).toBe(`${GLOBAL_INSTRUCTIONS_HEADING}\n\n${RULE}\n\n---\n\nWrite JSON.`);
    // A workflow step composes (and records) them itself: no second copy.
    const composed = `${GLOBAL_INSTRUCTIONS_HEADING}\n\n${RULE}\n\n---\n\nStep prompt`;
    expect(withGlobalInstructions(composed, RULE)).toBe(composed);
    expect(withGlobalInstructions('Write JSON.', undefined)).toBe('Write JSON.');
    expect(GLOBAL_INSTRUCTIONS_HEADING).toMatch(/subagent/);
  });

  it('adds a block for a short rule quoted elsewhere, and never a second one beside a composed block', () => {
    expect(withGlobalInstructions('Answer as JSON. Be concise.', 'Be concise.')).toContain(`${GLOBAL_INSTRUCTIONS_HEADING}\n\nBe concise.`);
    // Settings saved between the step composer's read and this one: the older block stays alone.
    const composedOld = `Skill body\n\n---\n\n${LEGACY_GLOBAL_HEADINGS[0]}\n\nOld rule.`;
    expect(withGlobalInstructions(composedOld, 'New rule.')).toBe(composedOld);
    const manager = `You are a manager.\n\n${MANAGER_GLOBAL_INSTRUCTIONS_HEADING}\nRule.`;
    expect(withGlobalInstructions(manager, 'Rule.')).toBe(manager);
  });

  // Review D: only cezar's own full headings count, never a bare title inside a skill or project prompt.
  it('adds the block when a skill or project prompt merely contains a "## Global instructions" title', () => {
    const skill = 'Skill body\n\n## Global instructions\n\nOur team rules: none.';
    expect(withGlobalInstructions(skill, RULE)).toBe(`${GLOBAL_INSTRUCTIONS_HEADING}\n\n${RULE}\n\n---\n\n${skill}`);
  });

  it('keeps a parsed helper\'s answer format: format-bound specs get the softer heading', () => {
    const spec = instructSpec({ systemPrompt: 'Respond with ONLY JSON.', userPrompt: 'x', cwd: '/', globalInstructions: 'format-bound' }, () => 'Answer in bullet points.');
    expect(spec.systemPrompt).toBe(`${FORMAT_BOUND_GLOBAL_HEADING}\n\nAnswer in bullet points.\n\n---\n\nRespond with ONLY JSON.`);
  });

  it('skips a spec that opted out — a probe, a tool call the user approved verbatim', () => {
    const spec = { userPrompt: 'Reply with OK.', cwd: '/', globalInstructions: false as const };
    expect(instructSpec(spec, () => RULE)).toBe(spec);
    expect(instructSpec({ userPrompt: 'x', cwd: '/' }, () => RULE).systemPrompt).toContain(RULE);
  });

  // The shared place: every runner `createRunner` builds, `run` and `startSession` (fresh and resumed) alike.
  it.each([
    ['claude', ClaudeCliRunner],
    ['codex', CodexAppServerRunner],
    ['antigravity', AntigravityRunner],
  ] as const)('createRunner(%s) hands the runner a spec carrying them on run, start and resume', async (backend, Runner) => {
    writeFileSync(workspaceConfigPath(), JSON.stringify({ version: 1, systemPrompt: RULE, responseStyle: 'native', workStyle: 'native' }));
    const run = vi.spyOn(Runner.prototype, 'run').mockResolvedValue({ text: '' } as never);
    const start = vi.spyOn(Runner.prototype, 'startSession').mockReturnValue({} as never);
    const runner = createRunner(backend);
    await runner.run({ systemPrompt: 'Name it.', userPrompt: 'x', cwd: tmpdir() }, () => undefined);
    runner.startSession({ userPrompt: 'x', cwd: tmpdir() }, () => undefined);
    runner.startSession({ userPrompt: 'continue', cwd: tmpdir(), sessionId: 'ses-1', resume: true }, () => undefined);
    expect(run.mock.calls[0]![0].systemPrompt).toBe(`${GLOBAL_INSTRUCTIONS_HEADING}\n\n${RULE}\n\n---\n\nName it.`);
    expect(start.mock.calls[0]![0].systemPrompt).toBe(`${GLOBAL_INSTRUCTIONS_HEADING}\n\n${RULE}`);
    expect(start.mock.calls[1]![0].systemPrompt).toBe(`${GLOBAL_INSTRUCTIONS_HEADING}\n\n${RULE}`);
    rmSync(workspaceConfigPath(), { force: true });
  });
});

describe('lean work for every model call', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const configWith = (config: Record<string, unknown>): string => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-work-'));
    dirs.push(dir);
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ version: 1, ...config }));
    return path;
  };

  it('defaults to lean when unset, unknown or unreadable', () => {
    expect(readWorkStyle(configWith({}))).toBe('lean');
    expect(readWorkStyle(configWith({ workStyle: 'heavy' }))).toBe('lean');
    expect(readWorkStyle(join(tmpdir(), 'cez-no-such-dir', 'config.json'))).toBe('lean');
    expect(readWorkStyle(configWith({ workStyle: 'native' }))).toBe('native');
  });

  it('lean: adds the block once, after the global rules and before the response style', () => {
    const spec = instructSpec({ systemPrompt: 'Step prompt', userPrompt: 'x', cwd: '/' }, () => RULE, () => 'short', () => 'lean');
    expect(spec.systemPrompt).toBe(`${GLOBAL_INSTRUCTIONS_HEADING}\n\n${RULE}\n\n---\n\nStep prompt\n\n---\n\n${LEAN_WORK_INSTRUCTION}\n\n---\n\n${SHORT_RESPONSE_INSTRUCTION}`);
    expect(instructSpec(spec, () => RULE, () => 'short', () => 'lean').systemPrompt).toBe(spec.systemPrompt);
    expect(LEAN_WORK_INSTRUCTION).toMatch(/test files that cover it, by path/);
    expect(LEAN_WORK_INSTRUCTION).toMatch(/headless only/);
    expect(LEAN_WORK_INSTRUCTION).toMatch(/node "\$CEZ_BIN" heavy typecheck --/);
    expect(LEAN_WORK_INSTRUCTION).toMatch(/an explicit request in the task or in this step's own instructions/);
  });

  it('lean: words its rules without contradicting itself', () => {
    // A dev server is allowed for QA, not banned by the watch-mode rule and then assumed started.
    expect(LEAN_WORK_INSTRUCTION).not.toMatch(/`dev`|`serve`/);
    expect(LEAN_WORK_INSTRUCTION).toMatch(/Start a dev server only when browser QA needs it/);
    // Child tasks already get the block; only in-process subagents need it passed on.
    expect(LEAN_WORK_INSTRUCTION).toMatch(/child tasks cezar runs get them already/);
    // The order against the repository's own validation rules is stated.
    expect(LEAN_WORK_INSTRUCTION).toMatch(/Precedence, highest first: the user's global rules, .*this block, then the repository's own validation instructions/);
    // A `heavy` wait outlasts a Bash tool's default timeout.
    expect(LEAN_WORK_INSTRUCTION).toMatch(/up to 30 minutes.*long timeout or run it in the background/);
    expect(SHORT_RESPONSE_INSTRUCTION).toMatch(/an explicit request in the task or in this step's own instructions take precedence/);
  });

  it('a manager turn gets the response style but no Lean block', () => {
    const turn = instructSpec({ systemPrompt: 'Manager prompt', userPrompt: 'x', cwd: '/', env: { CEZ_MANAGER_ID: 'm1' } }, () => undefined, () => 'short', () => 'lean');
    expect(turn.systemPrompt).toBe(`Manager prompt\n\n---\n\n${SHORT_RESPONSE_INSTRUCTION}`);
  });

  it('reads config.json once per spawn', () => {
    const readSettings = vi.fn(() => ({ global: RULE, responseStyle: 'short' as const, workStyle: 'lean' as const }));
    const spec = instructSpec({ systemPrompt: 'Step prompt', userPrompt: 'x', cwd: '/' }, undefined, undefined, undefined, readSettings);
    expect(readSettings).toHaveBeenCalledTimes(1);
    expect(spec.systemPrompt).toContain(LEAN_WORK_INSTRUCTION);
    expect(spec.systemPrompt).toContain(RULE);
    expect(readInstructionSettings(configWith({ systemPrompt: ` ${RULE} `, workStyle: 'native', responseStyle: 'bogus' })))
      .toEqual({ global: RULE, responseStyle: 'short', workStyle: 'native' });
    expect(readInstructionSettings(join(tmpdir(), 'cez-no-such-dir', 'config.json'))).toEqual({ global: undefined, responseStyle: 'short', workStyle: 'lean' });
  });

  it('native: adds nothing; a parsed helper or an opted-out spec never gets it', () => {
    const spec = { systemPrompt: 'Step prompt', userPrompt: 'x', cwd: '/' };
    expect(instructSpec(spec, () => undefined, () => 'native', () => 'native')).toBe(spec);
    const helper = instructSpec({ systemPrompt: 'JSON only.', userPrompt: 'x', cwd: '/', globalInstructions: 'format-bound' }, () => undefined, () => 'short', () => 'lean');
    expect(helper.systemPrompt).not.toContain(WORK_STYLE_HEADING);
    const probe = { userPrompt: 'Reply with OK.', cwd: '/', globalInstructions: false as const };
    expect(instructSpec(probe, () => undefined, () => 'short', () => 'lean')).toBe(probe);
  });
});

describe('response style for every model call', () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const configWith = (config: Record<string, unknown>): string => {
    const dir = mkdtempSync(join(tmpdir(), 'cez-style-'));
    dirs.push(dir);
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify({ version: 1, ...config }));
    return path;
  };

  it('defaults to short when unset, unknown or unreadable', () => {
    expect(readResponseStyle(configWith({}))).toBe('short');
    expect(readResponseStyle(configWith({ responseStyle: 'verbose' }))).toBe('short');
    expect(readResponseStyle(join(tmpdir(), 'cez-no-such-dir', 'config.json'))).toBe('short');
    expect(readResponseStyle(configWith({ responseStyle: 'native' }))).toBe('native');
  });

  it('short: adds the concise rule once, after the global rules', () => {
    const spec = instructSpec({ systemPrompt: 'Step prompt', userPrompt: 'x', cwd: '/' }, () => RULE, () => 'short', () => 'native');
    expect(spec.systemPrompt).toBe(`${GLOBAL_INSTRUCTIONS_HEADING}\n\n${RULE}\n\n---\n\nStep prompt\n\n---\n\n${SHORT_RESPONSE_INSTRUCTION}`);
    expect(instructSpec(spec, () => RULE, () => 'short', () => 'native').systemPrompt).toBe(spec.systemPrompt);
    expect(instructSpec({ userPrompt: 'x', cwd: '/' }, () => undefined, () => 'short', () => 'native').systemPrompt).toBe(SHORT_RESPONSE_INSTRUCTION);
    expect(SHORT_RESPONSE_INSTRUCTION).toMatch(/Lead with the result/);
    expect(SHORT_RESPONSE_INSTRUCTION).toMatch(/Never drop error output, failing tests, security warnings/);
  });

  it('native: adds nothing', () => {
    const spec = { systemPrompt: 'Step prompt', userPrompt: 'x', cwd: '/' };
    expect(instructSpec(spec, () => undefined, () => 'native', () => 'native')).toBe(spec);
    expect(instructSpec(spec, () => RULE, () => 'native').systemPrompt).not.toContain(RESPONSE_STYLE_HEADING);
  });

  it('never steers a parsed helper or a spec that opted out', () => {
    const helper = instructSpec({ systemPrompt: 'Respond with ONLY JSON.', userPrompt: 'x', cwd: '/', globalInstructions: 'format-bound' }, () => undefined, () => 'short');
    expect(helper.systemPrompt).toBe('Respond with ONLY JSON.');
    const probe = { userPrompt: 'Reply with OK.', cwd: '/', globalInstructions: false as const };
    expect(instructSpec(probe, () => undefined, () => 'short')).toBe(probe);
  });

  it('createRunner adds it by default, from an empty config', async () => {
    writeFileSync(workspaceConfigPath(), JSON.stringify({ version: 1 }));
    const start = vi.spyOn(ClaudeCliRunner.prototype, 'startSession').mockReturnValue({} as never);
    createRunner('claude').startSession({ systemPrompt: 'Manager prompt', userPrompt: 'x', cwd: tmpdir() }, () => undefined);
    expect(start.mock.calls[0]![0].systemPrompt).toBe(`Manager prompt\n\n---\n\n${LEAN_WORK_INSTRUCTION}\n\n---\n\n${SHORT_RESPONSE_INSTRUCTION}`);
    rmSync(workspaceConfigPath(), { force: true });
  });
});
