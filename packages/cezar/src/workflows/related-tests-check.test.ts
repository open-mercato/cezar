import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { splitQuestionText } from '@open-mercato/cezar-contract';
import { worktreeDiffBase } from '../git-worktree.ts';
import { npmTestRunner, packageScriptReader } from './check-instructions.ts';
import { spawnCheck } from './check-process.ts';
import { BUILT_IN_GRAPH_WORKFLOWS, IMPLEMENT_AND_VERIFY, IMPLEMENT_REVIEW_PR, RELATED_TESTS_COMMAND } from './templates.ts';

/** The built-in `Run tests` check runs the agent's recorded related-tests command, else the suite. */
describe('built-in related-tests check', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cez-related-tests-'));
    file = join(dir, '.test-command');
    // The "whole suite" of this fake repo: `npm test` prints a marker we can look for.
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', private: true, scripts: { test: 'echo WHOLE-SUITE' } }));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const runCheck = (env: Record<string, string | undefined>) =>
    new Promise<{ code: number | null; output: string }>((resolve) => {
      const base = { ...process.env };
      delete base.CEZ_TEST_COMMAND_FILE;
      const child = spawnCheck(RELATED_TESTS_COMMAND, dir, { ...base, ...env });
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
      child.on('close', (code) => resolve({ code, output }));
    });

  it('runs the recorded command instead of the whole suite', async () => {
    writeFileSync(file, 'echo RELATED-ONLY\n');
    const { code, output } = await runCheck({ CEZ_TEST_COMMAND_FILE: file });
    expect(code).toBe(0);
    expect(output).toContain('RELATED-ONLY');
    expect(output).not.toContain('WHOLE-SUITE');
  }, 20_000);

  it('fails with the recorded command, so the fixer loop still runs on red', async () => {
    writeFileSync(file, 'exit 3\n');
    expect((await runCheck({ CEZ_TEST_COMMAND_FILE: file })).code).toBe(3);
  }, 20_000);

  it('fails when any line of a multi-line record fails, not only the last', async () => {
    writeFileSync(file, 'false\necho after\n');
    expect((await runCheck({ CEZ_TEST_COMMAND_FILE: file })).code).not.toBe(0);
  }, 20_000);

  // A recorded `… 2>&1 | tail -40` must not exit with `tail`'s status (review of #2519).
  it('fails when a stage of a recorded pipeline fails', async () => {
    writeFileSync(file, 'false | cat\n');
    expect((await runCheck({ CEZ_TEST_COMMAND_FILE: file })).code).not.toBe(0);
  }, 20_000);

  it('prints the recorded command before running it, so a reviewer sees what ran', async () => {
    writeFileSync(file, 'echo RELATED-ONLY\n');
    const { output } = await runCheck({ CEZ_TEST_COMMAND_FILE: file });
    expect(output).toContain(`Related-tests command recorded by the agent (${file}):\n  | echo RELATED-ONLY`);
  }, 20_000);

  it('names the variable, not an empty path, when it falls back', async () => {
    const { output } = await runCheck({});
    expect(output).toContain('No related-tests command recorded in $CEZ_TEST_COMMAND_FILE.');
    expect(output).toContain('No related-tests mapping for this project: running the whole suite (npm test).');
  }, 20_000);

  it.each([
    ['the file is absent', () => ({ CEZ_TEST_COMMAND_FILE: join(dir, 'missing') })],
    ['the file is empty', () => (writeFileSync(file, ''), { CEZ_TEST_COMMAND_FILE: file })],
    ['the file holds only blank lines', () => (writeFileSync(file, '\n  \n\t\n'), { CEZ_TEST_COMMAND_FILE: file })],
    ['the file holds only comments', () => (writeFileSync(file, '# npm test -- a.test.ts\n  # nothing\n'), { CEZ_TEST_COMMAND_FILE: file })],
    ['the variable is unset', () => ({})],
  ])('falls back to the whole suite when %s', async (_label, setup) => {
    const { code, output } = await runCheck(setup());
    expect(code).toBe(0);
    expect(output).toContain('WHOLE-SUITE');
  }, 20_000);

  describe('with no record, in a git repo forked from main', () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', encoding: 'utf8' }).trim();
    const repoWith = (test: string) => {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'x', private: true, scripts: { test } }));
      git('init', '-q', '-b', 'main');
      git('add', 'package.json');
      git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'base');
      const base = git('rev-parse', 'HEAD');
      git('checkout', '-q', '-b', 'task');
      git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'work');
      return base;
    };
    /** A `$CEZ_BIN` stand-in: logs the `heavy` call, then runs its one-string command. */
    const fakeBin = () => {
      const bin = join(dir, 'fake-cez.mjs');
      writeFileSync(bin, [
        "import { spawnSync } from 'node:child_process';",
        "const args = process.argv.slice(2);",
        "if (args[1] === '--probe') process.exit(0);",
        "console.log('HEAVY ' + JSON.stringify(args));",
        "process.exit(spawnSync(args[args.length - 1], { shell: true, stdio: 'inherit' }).status ?? 1);",
      ].join('\n'));
      return bin;
    };

    it('anchors at the task diff base cezar resolves, and finds no runner in a compound test script', async () => {
      const base = repoWith('vitest run && playwright test');
      expect(await worktreeDiffBase(dir, 'main', { taskBranch: 'task' })).toBe(base);
      expect(npmTestRunner(packageScriptReader(dir))).toBeUndefined();
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
      expect(npmTestRunner(packageScriptReader(dir))).toBe('vitest');
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'jest --ci' } }));
      expect(npmTestRunner(packageScriptReader(dir))).toBe('jest');
      // A one-line package.json no longer matches on any mention of a runner.
      writeFileSync(join(dir, 'package.json'), '{"scripts":{"test":"node --test","lint":"eslint && vitest"}}');
      expect(npmTestRunner(packageScriptReader(dir))).toBeUndefined();
    }, 20_000);

    it('runs only the tests vitest relates to the diff since the fork point', async () => {
      const base = repoWith('echo vitest-run');
      const { code, output } = await runCheck({ CEZ_DIFF_BASE: base, CEZ_TEST_RUNNER: 'vitest' });
      expect(code).toBe(0);
      expect(output).toContain(`vitest-run --changed ${base} --passWithNoTests`);
      expect(output).not.toContain('whole suite');
    }, 20_000);

    // A test that reads a fixture or `.env.example` through fs is not in the import graph `--changed` follows.
    it('runs the whole suite through heavy when the diff also changes a file no import graph traces', async () => {
      const base = repoWith('echo vitest-run');
      writeFileSync(join(dir, 'widget.ts'), 'export const widget = 1;\n');
      git('add', 'widget.ts');
      git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'code');
      writeFileSync(join(dir, '.env.example'), 'ACME_FLAG=1\n');
      const { code, output } = await runCheck({ CEZ_DIFF_BASE: base, CEZ_TEST_RUNNER: 'vitest', CEZ_BIN: fakeBin() });
      expect(code).toBe(0);
      expect(output).toContain(`The diff since ${base} changes files no import graph traces (.env.example): running the whole suite (npm test).`);
      expect(output).toContain('HEAVY ["heavy","test","--","npm test"]');
      expect(output).not.toContain('--changed');
    }, 20_000);

    it('keeps to the related tests when the diff also changes docs no test reads', async () => {
      const base = repoWith('echo vitest-run');
      writeFileSync(join(dir, 'widget.ts'), 'export const widget = 1;\n');
      mkdirSync(join(dir, '.ai/specs'), { recursive: true });
      writeFileSync(join(dir, '.ai/specs/2026-01-01-widget.md'), '# Widget\n');
      mkdirSync(join(dir, 'docs/site/content'), { recursive: true });
      writeFileSync(join(dir, 'docs/site/content/widget.mdx'), '# Widget\n');
      writeFileSync(join(dir, 'docs/site/meta.json'), '{}\n');
      git('add', '.');
      git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'code and docs');
      const { output } = await runCheck({ CEZ_DIFF_BASE: base, CEZ_TEST_RUNNER: 'vitest' });
      expect(output).toContain(`vitest-run --changed ${base} --passWithNoTests`);
      expect(output).not.toContain('whole suite');
    }, 20_000);

    it('runs the whole suite when a code diff also changes BACKWARD_COMPATIBILITY.md', async () => {
      const base = repoWith('echo WHOLE-SUITE');
      writeFileSync(join(dir, 'widget.ts'), 'export const widget = 1;\n');
      writeFileSync(join(dir, 'BACKWARD_COMPATIBILITY.md'), '# Compatibility\n');
      git('add', 'widget.ts', 'BACKWARD_COMPATIBILITY.md');
      git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'code and compatibility doc');
      const { code, output } = await runCheck({ CEZ_DIFF_BASE: base, CEZ_TEST_RUNNER: 'vitest', CEZ_BIN: fakeBin() });
      expect(code).toBe(0);
      expect(output).toContain('changes files no import graph traces (BACKWARD_COMPATIBILITY.md)');
      expect(output).toContain('HEAVY ["heavy","test","--","npm test"]');
      expect(output).toContain('WHOLE-SUITE');
      expect(output).not.toContain('--changed');
    }, 20_000);

    it('still runs the whole suite for a fixture or a .md inside packages/', async () => {
      const base = repoWith('echo vitest-run');
      writeFileSync(join(dir, 'widget.ts'), 'export const widget = 1;\n');
      mkdirSync(join(dir, 'packages/acme/fixtures'), { recursive: true });
      writeFileSync(join(dir, 'packages/acme/fixtures/widget.json'), '{}\n');
      writeFileSync(join(dir, 'packages/acme/README.md'), '# Acme\n');
      const { output } = await runCheck({ CEZ_DIFF_BASE: base, CEZ_TEST_RUNNER: 'vitest', CEZ_BIN: fakeBin() });
      expect(output).toContain('changes files no import graph traces (packages/acme/README.md packages/acme/fixtures/widget.json)');
      expect(output).toContain('HEAVY ["heavy","test","--","npm test"]');
    }, 20_000);

    it('keeps to the related tests when the diff changes only code, committed or not', async () => {
      const base = repoWith('echo vitest-run');
      writeFileSync(join(dir, 'widget.ts'), 'export const widget = 1;\n');
      git('add', 'widget.ts');
      git('-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'code');
      writeFileSync(join(dir, 'gadget.tsx'), 'export const gadget = 2;\n');
      const { output } = await runCheck({ CEZ_DIFF_BASE: base, CEZ_TEST_RUNNER: 'vitest' });
      expect(output).toContain(`vitest-run --changed ${base} --passWithNoTests`);
      expect(output).not.toContain('whole suite');
    }, 20_000);

    it('uses jest --changedSince for a jest project', async () => {
      const base = repoWith('echo jest-run');
      const { output } = await runCheck({ CEZ_DIFF_BASE: base, CEZ_TEST_RUNNER: 'jest' });
      expect(output).toContain(`jest-run --changedSince=${base} --passWithNoTests`);
    }, 20_000);

    it('fails when the related tests fail', async () => {
      const base = repoWith('exit 4');
      expect((await runCheck({ CEZ_DIFF_BASE: base, CEZ_TEST_RUNNER: 'vitest' })).code).not.toBe(0);
    }, 20_000);

    it('runs the whole suite through heavy when no test relates to the diff', async () => {
      const base = repoWith('echo "No test files found, exiting with code 0"; echo WHOLE-SUITE-$npm_config_argv');
      const { code, output } = await runCheck({ CEZ_DIFF_BASE: base, CEZ_TEST_RUNNER: 'vitest', CEZ_BIN: fakeBin() });
      expect(code).toBe(0);
      expect(output).toContain(`0 tests ran: none relate to the diff since ${base}. Running the whole suite instead (npm test).`);
      expect(output).toContain('HEAVY ["heavy","test","--","npm test"]');
    }, 20_000);

    it('runs the whole suite through heavy for a runner it cannot map, or without a diff base', async () => {
      const base = repoWith('echo WHOLE-SUITE');
      const mapped = await runCheck({ CEZ_DIFF_BASE: base, CEZ_BIN: fakeBin() });
      expect(mapped.output).toContain('No related-tests mapping for this project');
      expect(mapped.output).toContain('HEAVY ["heavy","test","--","npm test"]');
      expect(mapped.output).toContain('WHOLE-SUITE');
      const { output } = await runCheck({ CEZ_TEST_RUNNER: 'vitest' });
      expect(output).toContain('running the whole suite');
      expect(output).not.toContain('--changed');
    }, 20_000);

    it('falls back to plain npm test when $CEZ_BIN cannot load', async () => {
      repoWith('echo WHOLE-SUITE');
      const { code, output } = await runCheck({ CEZ_BIN: join(dir, 'missing-entry.ts') });
      expect(code).toBe(0);
      expect(output).toContain('WHOLE-SUITE');
      expect(output).not.toContain('HEAVY');
    }, 20_000);
  });

  it('is what both implement templates check with, and their agents are told to record the command', () => {
    for (const [workflow, agents] of [[IMPLEMENT_AND_VERIFY, ['implement', 'fix']], [IMPLEMENT_REVIEW_PR, ['implement', 'fix', 'address']]] as const) {
      const nodes = workflow.graph!.nodes;
      expect(nodes.find((n) => n.id === 'tests')).toMatchObject({ type: 'check', command: RELATED_TESTS_COMMAND });
      for (const id of agents) {
        expect((nodes.find((n) => n.id === id) as { prompt: string }).prompt).toContain('$CEZ_TEST_COMMAND_FILE');
      }
    }
  });

  it('shows the recorded command at the implement-review-pr gate', () => {
    const gate = IMPLEMENT_REVIEW_PR.graph!.nodes.find((n) => n.id === 'gate') as { message: string };
    expect(gate.message).toContain('{{nodes.tests.recordedTests}}');
    // The record is agent-written: a `---` in it must never fold the question away (#2477).
    expect(splitQuestionText(gate.message).details).toContain('{{nodes.tests.recordedTests}}');
  });

  it('leaves no built-in check running a bare whole-suite command', () => {
    for (const workflow of BUILT_IN_GRAPH_WORKFLOWS) {
      for (const node of workflow.graph!.nodes) {
        if (node.type === 'check') expect(node.command).toBe(RELATED_TESTS_COMMAND);
      }
    }
  });
});
