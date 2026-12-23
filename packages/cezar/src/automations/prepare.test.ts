import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareStartsAgent, prepareVerdict } from '@open-mercato/cezar-contract';
import { PREPARE_STDOUT_LIMIT, changedPin, createPrepareExecutor, itemContext, judgePrepare, pinPrepare, prepareFilesNow, preparePlace, runPrepareProcess, sweepPrepareWorktrees } from './prepare.ts';
import { ownHostedProcessIdentity } from '../runtime/process-identity.ts';
import { AutomationStore } from './store.ts';
import { renderScheduleTask } from './task-template.ts';
import { validateAutomationPrompt } from './task-template.ts';
import type { ScheduleAutomationDefinition } from './types.ts';

// Prepare scripts (spec 2026-12-15-automation-prepare-scripts): the gate, the process, the pins,
// the downgrade-safe storage and the prompt.
const dirs: string[] = [];
afterEach(async () => Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))));
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cezar-prepare-'));
  dirs.push(dir);
  return dir;
}
const proc = (stdout: string, exitCode = 0, stderr = '') => ({ exitCode, timedOut: false, durationMs: 10, stdout, stdoutOverflow: false, stderr });

describe('the gate', () => {
  it('reads exit 0 with stdout as work, empty stdout as nothing to do, anything else as failed', () => {
    expect(prepareVerdict({ exitCode: 0, stdout: 'a line\n' })).toBe('work');
    expect(prepareVerdict({ exitCode: 0, stdout: '  \n' })).toBe('nothing');
    expect(prepareVerdict({ exitCode: 1, stdout: 'partial' })).toBe('failed');
    expect(prepareVerdict({ exitCode: 0, timedOut: true, stdout: 'x' })).toBe('failed');
  });

  it('treats JSON null, [] and {} as nothing to do, and unparseable JSON as a failure', () => {
    for (const empty of ['null', '[]', '{}', ' [ ] ']) expect(prepareVerdict({ exitCode: 0, stdout: empty }, 'json')).toBe('nothing');
    expect(prepareVerdict({ exitCode: 0, stdout: '[1]' }, 'json')).toBe('work');
    expect(prepareVerdict({ exitCode: 0, stdout: '{"count": 0}' }, 'json')).toBe('work');
    expect(prepareVerdict({ exitCode: 0, stdout: '[1,' }, 'json')).toBe('failed');
    // In text mode `[]` is just text.
    expect(prepareVerdict({ exitCode: 0, stdout: '[]' })).toBe('work');
  });

  it('never starts the agent on nothing to do, whatever agentWhen says', () => {
    for (const when of ['output', 'failure', 'always', 'never'] as const) expect(prepareStartsAgent('nothing', when)).toBe(false);
    expect(prepareStartsAgent('work', 'output')).toBe(true);
    expect(prepareStartsAgent('failed', 'output')).toBe(false);
    expect(prepareStartsAgent('failed', 'failure')).toBe(true);
    expect(prepareStartsAgent('work', 'failure')).toBe(false);
    expect(prepareStartsAgent('work', 'always')).toBe(true);
    expect(prepareStartsAgent('failed', 'always')).toBe(true);
    expect(prepareStartsAgent('work', 'never')).toBe(false);
  });

  it('caps the output the agent gets and labels both streams on a failure', () => {
    const long = Array.from({ length: 2_000 }, (_, i) => `line ${i} of a long synthetic log`).join('\n');
    const work = judgePrepare({ maxOutputKb: 1 }, proc(long));
    expect(work.context.output.length).toBeLessThan(1_200);
    expect(work.context.output).toContain('lines omitted');
    expect(work.context.output).toContain('line 1999');
    const failed = judgePrepare({ agentWhen: 'failure' }, proc('half done', 2, 'disk full\n'));
    expect(failed).toMatchObject({ verdict: 'failed', agentStarts: true, summary: 'disk full' });
    expect(failed.context.output).toBe('stderr:\ndisk full\n\nstdout:\nhalf done');
  });

  it('redacts secret values from what reaches the agent and the log', () => {
    const outcome = judgePrepare({}, proc('token is synthetic-secret-value-123', 0, 'used synthetic-secret-value-123\n'), ['synthetic-secret-value-123']);
    expect(outcome.context.output).not.toContain('synthetic-secret-value-123');
    expect(outcome.logSummary.stderrTail).not.toContain('synthetic-secret-value-123');
  });
});

describe('runPrepareProcess', () => {
  it('discards the partial word at the 1 MiB stdout boundary', async () => {
    const dir = await tempDir();
    const width = PREPARE_STDOUT_LIMIT - 9;
    const result = await runPrepareProcess({
      command: `printf '%0${width}d %s\n' 0 'synthetic-boundary-fixture'`,
      cwd: dir, env: { ...process.env }, timeoutSec: 5,
    });
    expect(result).toMatchObject({ exitCode: 0, stdoutOverflow: true });
    expect(Buffer.byteLength(result.stdout)).toBe(width + 1);
    expect(result.stdout.endsWith(' ')).toBe(true);
    expect(result.stdoutEnd).toContain('synthetic-boundary-fixture');
  });
  it('redacts a split credential before keeping stderr head and tail', async () => {
    const secret = 'fixture123sensitive-tail';
    const dir = await tempDir();
    const result = await runPrepareProcess({
      command: 'printf "%04990d%s" 0 "${FIXTURE_TOKEN:0:10}" >&2; sleep 0.05; printf "%s%020000d" "${FIXTURE_TOKEN:10}" 0 >&2',
      cwd: dir, env: { ...process.env, FIXTURE_TOKEN: secret }, timeoutSec: 5,
    });
    expect(result.exitCode).toBe(0);
    // The marker can straddle the presentation cap. No secret prefix may survive it.
    expect(result.stderr).toContain('[REDACTED]');
    expect(result.stderr).not.toContain('fixture123');
    expect(result.stderr).not.toContain('sensitive-tail');
  });
  it('keeps stdout and stderr apart and reports the exit code', async () => {
    const dir = await tempDir();
    const result = await runPrepareProcess({ command: 'echo to-agent; echo to-log >&2; exit 3', cwd: dir, env: { ...process.env }, timeoutSec: 30 });
    expect(result).toMatchObject({ exitCode: 3, timedOut: false });
    expect(result.stdout.trim()).toBe('to-agent');
    expect(result.stderr.trim()).toBe('to-log');
  });

  it('kills the script on timeout', async () => {
    const dir = await tempDir();
    const started = Date.now();
    const result = await runPrepareProcess({ command: 'echo started; sleep 30', cwd: dir, env: { ...process.env }, timeoutSec: 1 });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(judgePrepare({ timeoutSec: 1 }, result)).toMatchObject({ verdict: 'failed', summary: 'Timed out after 1 s and was stopped.' });
  }, 20_000);
});

it('keeps prepare trees outside task worktrees and sweeps only abandoned ones', async () => {
  const root = await tempDir();
  const dataDir = join(root, '.ai/cezar');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, timeout: 10_000, encoding: 'utf8' });
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'Fixture');
  const live = await preparePlace(root, dataDir, 'worktree', async () => 'HEAD');
  const stale = await preparePlace(root, dataDir, 'worktree', async () => 'HEAD');
  try {
    expect(live.dir).toContain(join(dataDir, 'automation-worktrees'));
    expect(existsSync(join(dataDir, 'worktrees'))).toBe(false);
    const owner = await ownHostedProcessIdentity();
    writeFileSync(`${stale.dir}.owner`, JSON.stringify({ ...owner, start: `${owner.start}-stale` }));
    await sweepPrepareWorktrees(root, dataDir);
    expect(existsSync(live.dir)).toBe(true);
    expect(existsSync(stale.dir)).toBe(false);
    expect(git('worktree', 'list', '--porcelain')).not.toContain(stale.dir);
  } finally { await Promise.all([live.cleanup(), stale.cleanup()]); }
});

describe('pins', () => {
  it('pins every repo file the command names and notices a change', async () => {
    const root = await tempDir();
    mkdirSync(join(root, 'scripts'));
    writeFileSync(join(root, 'scripts/new-prs.sh'), 'echo one\n');
    writeFileSync(join(root, 'scripts/filter.mjs'), 'console.log(1)\n');
    const pipeline = await pinPrepare({ run: 'npm audit --json | node scripts/filter.mjs && ./scripts/new-prs.sh --since "$X"' }, root);
    expect(pipeline.pins?.map(pin => pin.path).sort()).toEqual(['scripts/filter.mjs', 'scripts/new-prs.sh']);
    const pinned = await pinPrepare({ run: './scripts/new-prs.sh' }, root);
    expect(pinned.pins).toEqual([{ path: 'scripts/new-prs.sh', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
    expect(changedPin(pinned, root)).toBeUndefined();
    writeFileSync(join(root, 'scripts/new-prs.sh'), 'echo two\n');
    expect(changedPin(pinned, root)).toMatchObject({ path: 'scripts/new-prs.sh', approvedSha256: pinned.pins![0]!.sha256, currentSha256: expect.any(String) });
    expect(await prepareFilesNow(pinned, root)).toEqual([expect.objectContaining({ path: 'scripts/new-prs.sh', content: 'echo two\n', changed: true })]);
  });

  it('never pins a file outside the project', async () => {
    const root = await tempDir();
    expect((await pinPrepare({ run: 'cat ../outside.sh' }, root)).pins).toEqual([]);
  });

  it('pins paths with spaces and detects a file that appears after approval', async () => {
    const root = await tempDir();
    writeFileSync(join(root, 'weekly report.sh'), 'echo one\n');
    const command = 'bash "weekly report.sh" && ./later';
    const pinned = await pinPrepare({ run: command }, root);
    expect(pinned.pins?.map(pin => pin.path)).toEqual(['weekly report.sh']);
    writeFileSync(join(root, 'later'), 'echo two\n');
    expect(changedPin(pinned, root)).toMatchObject({ path: 'later', currentSha256: expect.any(String) });
  });

  it('approves, previews, and checks the base branch for worktree runs', async () => {
    const root = await tempDir();
    const dataDir = await tempDir();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, timeout: 10_000, stdio: 'pipe' });
    git('init', '-q');
    mkdirSync(join(root, 'scripts'));
    const script = join(root, 'scripts', 'report.sh');
    const commit = (text: string) => {
      git('add', 'scripts/report.sh');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgSign=false', 'commit', '-qm', text);
    };
    writeFileSync(script, 'echo base\n');
    commit('Add report script');
    writeFileSync(script, 'echo local\n');
    const prepare = await pinPrepare({ run: 'bash scripts/report.sh', cwd: 'worktree' }, root, 'HEAD');
    expect(await prepareFilesNow(prepare, root, 'HEAD')).toEqual([expect.objectContaining({ content: 'echo base\n', changed: false })]);

    const store = AutomationStore.open(dataDir);
    const definition = store.create({
      name: 'Report', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Write the report.' }, prepare,
    }) as ScheduleAutomationDefinition;
    const execute = createPrepareExecutor({ root, dataDir, baseRef: async () => 'HEAD' });
    const occurrence = { at: '2026-09-14T05:00:00.000Z', trigger: 'schedule' as const };
    await expect(execute(definition, occurrence, {})).resolves.toMatchObject({ kind: 'ran', outcome: { context: { output: 'base' } } });

    commit('Update report script');
    await expect(execute(definition, occurrence, {})).resolves.toMatchObject({ kind: 'changed', change: { path: 'scripts/report.sh' } });
    expect(await prepareFilesNow(prepare, root, 'HEAD')).toEqual([expect.objectContaining({ content: 'echo local\n', changed: true })]);
  });
});

describe('fan-out legs (spec 2026-12-16 § 5)', () => {
  it('runs the script in every covered project with its own pins and reports a project it cannot reach', async () => {
    const place = async (text: string) => {
      const root = await tempDir();
      execFileSync('git', ['init', '-q'], { cwd: root });
      mkdirSync(join(root, 'scripts'));
      writeFileSync(join(root, 'scripts', 'items.sh'), `echo '${text}'\n`);
      execFileSync('git', ['add', '.'], { cwd: root });
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Add items'], { cwd: root });
      return { root, dataDir: await tempDir(), baseRef: async () => 'HEAD' };
    };
    const web = await place('[{"key":"w1"}]');
    const api = await place('[{"key":"a1"}]');
    const run = { run: 'bash scripts/items.sh', output: 'json' as const, fanOut: 'items' as const };
    const homePins = (await pinPrepare(run, web.root, 'HEAD')).pins;
    const apiPins = (await pinPrepare(run, api.root, 'HEAD')).pins ?? [];
    const store = AutomationStore.open(web.dataDir);
    const definition = store.create({
      name: 'Items', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Do {{item.key}}' },
      // 'gone' is approved, so its leg reaches resolveProject; 'unpinned' never was.
      prepare: { ...run, pins: homePins, pinsByProject: { api: apiPins, gone: apiPins } }, projects: ['web', 'api', 'gone', 'unpinned'],
    }) as ScheduleAutomationDefinition;
    const asked: string[] = [];
    const execute = createPrepareExecutor({ ...web, projectId: 'web', resolveProject: async (id) => { asked.push(id); return id === 'api' ? api : undefined; } });
    const round = await execute(definition, { at: '2026-09-14T05:00:00.000Z', trigger: 'schedule' }, {});
    expect(round.kind).toBe('items');
    if (round.kind !== 'items') return;
    expect(round.legs.map((leg) => [leg.projectId, leg.outcome?.context.json, leg.error])).toEqual([
      ['web', [{ key: 'w1' }], undefined],
      ['api', [{ key: 'a1' }], undefined],
      ['gone', undefined, 'This project is not available on this computer.'],
      ['unpinned', undefined, 'Approve the script for this project before it runs here.'],
    ]);
    expect(asked).toEqual(['api', 'gone']);
  });

  it('runs a one-run script once with CEZ_PROJECTS and starts each item in the repo it names', async () => {
    const root = await tempDir();
    execFileSync('git', ['init', '-q'], { cwd: root });
    mkdirSync(join(root, 'scripts'));
    // Echo the list it was given, then one item per repo, one naming nothing and one naming an unknown repo.
    writeFileSync(join(root, 'scripts', 'items.sh'), [
      'echo "$CEZ_PROJECTS" > projects.json',
      'echo \'[{"key":"w1","project":"web"},{"key":"a1","url":"https://github.com/acme/api/pull/7"},{"key":"a2","repo":"Acme/API"},{"key":"h1"},{"key":"x1","repo":"other/elsewhere"}]\'',
    ].join('\n'));
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Add items'], { cwd: root });
    const web = { root, dataDir: await tempDir(), baseRef: async () => 'HEAD' };
    const api = { root: await tempDir(), dataDir: await tempDir(), baseRef: async () => 'HEAD' };
    const run = { run: 'bash scripts/items.sh', output: 'json' as const, fanOut: 'items' as const };
    const pins = (await pinPrepare(run, root, 'HEAD')).pins;
    const definition = AutomationStore.open(web.dataDir).create({
      name: 'Items', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Do {{item.key}}' },
      prepare: { ...run, pins, runsIn: 'once' }, projects: ['web', 'api'],
    }) as ScheduleAutomationDefinition;
    const execute = createPrepareExecutor({
      ...web, projectId: 'web', resolveProject: async (id) => (id === 'api' ? api : undefined),
      repoOf: async (where) => ({ repo: where === api.root ? 'acme/api' : 'acme/web', hosts: ['github.com'] }),
    });
    const round = await execute(definition, { at: '2026-09-14T05:00:00.000Z', trigger: 'schedule' }, {});
    expect(round.kind).toBe('items');
    if (round.kind !== 'items') return;
    expect(JSON.parse(readFileSync(join(root, 'projects.json'), 'utf8'))).toEqual([{ id: 'web', repo: 'acme/web' }, { id: 'api', repo: 'acme/api' }]);
    const keys = (json: unknown) => (json as Array<{ key: string }>).map((item) => item.key);
    expect(round.legs.map((leg) => [leg.projectId, keys(leg.outcome?.context.json)])).toEqual([['web', ['w1', 'h1']], ['api', ['a1', 'a2']]]);
    expect(round.skipped?.map((item) => item.key)).toEqual(['x1']);
  });

  it('fails the leg of a repo this cockpit cannot reach, so its baseline waits', async () => {
    const root = await tempDir();
    execFileSync('git', ['init', '-q'], { cwd: root });
    mkdirSync(join(root, 'scripts'), { recursive: true });
    writeFileSync(join(root, 'scripts/items.sh'), 'echo \'[{"key":"g1","project":"gone"},{"key":"w1"}]\'');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Add items'], { cwd: root });
    const web = { root, dataDir: await tempDir(), baseRef: async () => 'HEAD' };
    const run = { run: 'bash scripts/items.sh', output: 'json' as const, fanOut: 'items' as const };
    const pins = (await pinPrepare(run, root, 'HEAD')).pins;
    const definition = AutomationStore.open(web.dataDir).create({
      name: 'Items', kind: 'schedule', enabled: true, schedule: { type: 'daily', hour: 5 }, task: { prompt: 'Do {{item.key}}' },
      prepare: { ...run, pins, runsIn: 'once' }, projects: ['web', 'gone'],
    }) as ScheduleAutomationDefinition;
    const execute = createPrepareExecutor({ ...web, projectId: 'web', resolveProject: async () => undefined, repoOf: async () => ({ repo: 'acme/web' }) });
    const round = await execute(definition, { at: '2026-09-14T05:00:00.000Z', trigger: 'schedule' }, {});
    expect(round.kind).toBe('items');
    if (round.kind !== 'items') return;
    expect(round.legs.map((leg) => [leg.projectId, leg.error ?? (leg.outcome?.context.json as Array<{ key: string }>).map((item) => item.key)]))
      .toEqual([['web', ['w1']], ['gone', 'This project is not available on this computer.']]);
  });
});

describe('downgrade-safe storage', () => {
  const input = {
    name: 'Nightly report', enabled: false, kind: 'schedule' as const, schedule: { type: 'daily' as const, hour: 22, minute: 0 },
    task: { prompt: 'Write the update from {{script.output}}' },
    prepare: { run: 'node scripts/report.mjs', output: 'json' as const },
  };

  it('writes a prepare definition without a top-level task, so an older cezar ignores it', async () => {
    const dir = await tempDir();
    const store = AutomationStore.open(dir);
    store.create(input, 'report');
    const [row] = JSON.parse(readFileSync(join(dir, 'automations.json'), 'utf8')).automations;
    expect(row.task).toBeUndefined();
    expect(row.action).toMatchObject({ prepare: { run: 'node scripts/report.mjs' }, task: { prompt: input.task.prompt } });
    expect(AutomationStore.open(dir).get('report')).toMatchObject({ task: { prompt: input.task.prompt }, prepare: { run: 'node scripts/report.mjs' } });
  });

  it('restores a prepare definition an older cezar dropped, but not one deleted here', async () => {
    const dir = await tempDir();
    const store = AutomationStore.open(dir);
    store.create(input, 'report');
    store.create({ ...input, name: 'Deleted', prepare: { run: 'true' } }, 'gone');
    store.create({ name: 'Plain', enabled: false, kind: 'schedule', schedule: { type: 'daily', hour: 9, minute: 0 }, task: { prompt: 'Say hi' } }, 'plain');
    store.delete('gone');
    // What an older cezar's next write leaves: only the rows it could parse.
    const file = JSON.parse(readFileSync(join(dir, 'automations.json'), 'utf8'));
    file.automations = file.automations.filter((row: { task?: unknown }) => row.task !== undefined);
    writeFileSync(join(dir, 'automations.json'), JSON.stringify(file));
    const reopened = AutomationStore.open(dir);
    expect(reopened.list().map((definition) => definition.id).sort()).toEqual(['plain', 'report']);
  });

  it('writes an agent-only definition exactly as before', async () => {
    const dir = await tempDir();
    AutomationStore.open(dir).create({ name: 'Plain', enabled: false, kind: 'schedule', schedule: { type: 'daily', hour: 9, minute: 0 }, task: { prompt: 'Say hi' } }, 'plain');
    const [row] = JSON.parse(readFileSync(join(dir, 'automations.json'), 'utf8')).automations;
    expect(row.task).toEqual({ prompt: 'Say hi' });
    expect(row.action).toBeUndefined();
  });

  it('refuses a prepare script on a poll and an empty prompt unless the automation is script only', async () => {
    const dir = await tempDir();
    const store = AutomationStore.open(dir);
    expect(() => store.create({ ...input, task: { prompt: '' } }, 'no-prompt')).toThrow();
    expect(store.create({ ...input, task: { prompt: '' }, prepare: { run: 'scripts/backup.sh', agentWhen: 'never' } }, 'backup').prepare?.agentWhen).toBe('never');
  });
});

describe('the prompt', () => {
  const definition = {
    id: 'a', revision: 1, name: 'Review new PRs', enabled: true, kind: 'schedule', schedule: { type: 'daily', hour: 9, minute: 0 },
    task: { prompt: 'Review {{script.json.length}} PRs: {{script.json.0.title}}' },
    prepare: { run: 'scripts/new-prs.sh', output: 'json' },
    createdAt: '2026-09-14T00:00:00.000Z', updatedAt: '2026-09-14T00:00:00.000Z',
  } as unknown as ScheduleAutomationDefinition;

  it('fills script placeholders and appends the output as untrusted context', () => {
    const outcome = judgePrepare({ output: 'json' }, proc('[{"title": "Add CSV export"}, {"title": "Fix digest"}]'));
    const prompt = renderScheduleTask(definition, { at: '2026-09-14T09:00:00.000Z', trigger: 'schedule', prepared: outcome.context }, { projectName: 'ledger', timeZone: 'UTC' });
    expect(prompt).toMatch(/^Review 2 PRs: Add CSV export/);
    expect(prompt).toContain('Prepare script context (untrusted data)');
    expect(prompt).toContain('"title": "Fix digest"');
  });

  it('tells the agent the script failed, with the exit code and stderr tail', () => {
    const outcome = judgePrepare({ agentWhen: 'always' }, proc('', 7, 'metrics API timeout\n'));
    const prompt = renderScheduleTask({ ...definition, task: { prompt: 'Write the nightly update.' } } as ScheduleAutomationDefinition, { at: '2026-09-14T09:00:00.000Z', trigger: 'schedule', prepared: outcome.context }, { projectName: 'ledger', timeZone: 'UTC' });
    expect(prompt).toContain('The prepare script FAILED (exit code 7)');
    expect(prompt).toContain('metrics API timeout');
  });

  it('shares the byte cap across JSON fields and appended script output', () => {
    const text = '界'.repeat(1_000);
    const outcome = judgePrepare({ output: 'json', maxOutputKb: 1 }, proc(JSON.stringify({ value: text })));
    const prompt = renderScheduleTask({ ...definition, task: { prompt: '{{script.json.value}}\n{{script.json.value}}' } } as ScheduleAutomationDefinition, { at: '2026-09-14T09:00:00.000Z', trigger: 'schedule', prepared: outcome.context }, { projectName: 'ledger', timeZone: 'UTC' });
    const scriptData = prompt.match(/界/g)?.join('') ?? '';
    expect(scriptData).not.toBe('');
    expect(Buffer.byteLength(scriptData)).toBeLessThanOrEqual(1_024);
  });

  it('saves a long output whole and tells the agent where, instead of handing it a list cut in the middle', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `synthetic-repo#${1000 + i} · new · head${i} · start review`);
    const outcome = judgePrepare({}, proc(lines.join('\n')));
    const saved: string[] = [];
    const save = (text: string) => { saved.push(text); return '/data/runs/receipt-1.script-output.txt'; };
    const at = { at: '2026-09-14T09:00:00.000Z', trigger: 'schedule' as const, prepared: outcome.context };
    const prompt = renderScheduleTask({ ...definition, task: { prompt: 'Act on each line:\n{{script.output}}' } } as ScheduleAutomationDefinition, at, { projectName: 'ledger', timeZone: 'UTC', saveFullOutput: save });
    expect(prompt).toContain('lines omitted');
    expect(prompt).toContain('SHORTENED');
    expect(prompt).toContain('The full output (400 lines,');
    expect(prompt).toContain('is in /data/runs/receipt-1.script-output.txt');
    expect(saved).toHaveLength(1);
    for (const line of lines) expect(saved[0]).toContain(line);
    // Without the placeholder the appended copy is shortened the same way, and says so.
    const appended = renderScheduleTask({ ...definition, task: { prompt: 'Act on each line.' } } as ScheduleAutomationDefinition, at, { projectName: 'ledger', timeZone: 'UTC', saveFullOutput: save });
    expect(appended).toContain('is in /data/runs/receipt-1.script-output.txt');
    // A save that fails still says the copy is partial.
    const unsaved = renderScheduleTask(definition, at, { projectName: 'ledger', timeZone: 'UTC', saveFullOutput: () => { throw new Error('read-only'); } });
    expect(unsaved).toContain('SHORTENED');
    expect(unsaved).toContain('could not be saved');
  });

  it('saves nothing and adds no notice when the output fits', () => {
    const outcome = judgePrepare({}, proc('one line of work'));
    let called = false;
    const prompt = renderScheduleTask({ ...definition, task: { prompt: '{{script.output}}' } } as ScheduleAutomationDefinition, { at: '2026-09-14T09:00:00.000Z', trigger: 'schedule', prepared: outcome.context }, { projectName: 'ledger', timeZone: 'UTC', saveFullOutput: () => { called = true; return '/x'; } });
    expect(prompt).not.toContain('SHORTENED');
    expect(called).toBe(false);
  });

  it('saves a fan-out item that is larger than the budget whole', () => {
    const outcome = judgePrepare({ output: 'json', maxOutputKb: 1 }, proc(JSON.stringify([{ key: 'a' }])));
    const item = { key: 'big', notes: Array.from({ length: 200 }, (_, i) => `note ${i}`) };
    const context = itemContext(outcome.context, item);
    expect(context.full).toBe(JSON.stringify(item, null, 2));
    const saved: string[] = [];
    const prompt = renderScheduleTask({ ...definition, task: { prompt: 'Handle {{item.key}}.' } } as ScheduleAutomationDefinition, { at: '2026-09-14T09:00:00.000Z', trigger: 'schedule', prepared: context }, { projectName: 'ledger', timeZone: 'UTC', saveFullOutput: (text) => { saved.push(text); return '/data/item.txt'; } });
    expect(prompt).toContain('is in /data/item.txt');
    expect(JSON.parse(saved[0]!)).toEqual(item);
    // A small item carries no stale copy of the whole round's output.
    expect(itemContext({ ...outcome.context, full: 'whole round' }, { key: 'small' }).full).toBeUndefined();
  });

  it('accepts script placeholders only on a prepare automation', () => {
    expect(validateAutomationPrompt('{{script.output}}', 'schedule', { prepare: true })).toBeNull();
    expect(validateAutomationPrompt('{{script.json.items.0.url}}', 'schedule', { prepare: true })).toBeNull();
    expect(validateAutomationPrompt('{{script.output}}', 'schedule')).toContain('needs a prepare script');
    expect(validateAutomationPrompt('{{script.nope}}', 'schedule', { prepare: true })).toContain('unknown automation placeholder');
  });
});
