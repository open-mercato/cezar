import { describe, expect, it } from 'vitest';
import { INLINE_SHELL_BODY_MAX, inlineScriptIssue, proposalInlineScriptIssue } from './index.ts';

const inline = (command: string) => inlineScriptIssue(command) !== undefined;

describe('inlineScriptIssue', () => {
  it('refuses an interpreter running code from its arguments', () => {
    for (const command of [
      `node --input-type=module-typescript -e 'console.log("[]")'`,
      `node -pe '1 + 1'`,
      `node --eval='console.log(1)'`,
      `node --print 'process.version'`,
      `python3 -c 'print("[]")'`,
      `python3 -Ic 'print(1)'`,
      `python -Bc 'print(1)'`,
      `perl -ne 'print if /sample/' list.txt`,
      `perl -lne 'print' list.txt`,
      `ruby -ne 'puts $_' list.txt`,
      `deno eval 'console.log(1)'`,
      `osascript -e 'display dialog "sample"'`,
    ]) expect(inline(command), command).toBe(true);
  });

  it('refuses a program piped into an interpreter on stdin', () => {
    for (const command of ['printf "console.log(1)" | node', 'cat sample.py | python3', 'cat sample.sh | bash', 'echo x | node -']) {
      expect(inline(command), command).toBe(true);
    }
    expect(inline('gh pr list --json number | python3 -m json.tool')).toBe(false);
    expect(inline('gh pr list --json number | node scripts/format.mjs')).toBe(false);
  });

  it('measures a shell -c body against the limit, through options and combined flags', () => {
    const at = 'x'.repeat(INLINE_SHELL_BODY_MAX);
    expect(inline(`bash -c '${at}'`)).toBe(false);
    expect(inline(`bash -c '${at}x'`)).toBe(true);
    expect(inline(`bash -c 'echo one\necho two'`)).toBe(true);
    expect(inline(`bash -lc '${at}x'`)).toBe(true);
    expect(inline(`bash -o pipefail -c '${at}x'`)).toBe(true);
    expect(inline(`bash -euo pipefail -c '${at}x'`)).toBe(true);
    expect(inline(`bash -euo pipefail -c 'echo "[]"'`)).toBe(false);
    expect(inline(`sh -c 'gh pr list --json number'`)).toBe(false);
  });

  it('knows interpreters by path, version and .exe suffix', () => {
    for (const command of [`/usr/bin/node -e 'x'`, `node22 -e 'x'`, `python3.12 -c 'x'`, `node.exe -e 'x'`, `C:\\\\tools\\\\python.exe -c 'x'`, `bash5 -c '${'y'.repeat(300)}'`]) {
      expect(inline(command), command).toBe(true);
    }
  });

  it('looks only at the command word of each pipeline segment', () => {
    expect(inline('grep -e node -e deno sample.txt')).toBe(false);
    expect(inline('pgrep -f python -c')).toBe(false);
    expect(inline(`gh pr list --json number && node -e 'x'`)).toBe(true);
    expect(inline(`FOO=1 env BAR=2 node -e 'x'`)).toBe(true);
    expect(inline(`timeout 30 python3 -c 'x'`)).toBe(true);
    expect(inline(`echo "$(node -e 'x')"`)).toBe(false); // quoted text is data
    expect(inline(`out=$(node -e 'x'); echo "$out"`)).toBe(true);
  });

  it('refuses a heredoc but not arithmetic, a here-string or << in quoted programs', () => {
    expect(inline(`bash <<'EOF'\necho '[]'\nEOF`)).toBe(true);
    expect(inline('python3 <<-END\nprint(1)\nEND')).toBe(true);
    expect(inline('echo $((1<<bits))')).toBe(false);
    expect(inline('jq -n <<<"[]"')).toBe(false);
    expect(inline(`jq -c '.items | map(.n <<x)' data.json`)).toBe(false);
    expect(inline(`awk '{ print 1<<2 }' data.txt`)).toBe(false);
  });

  it('accepts a command that runs a file, a store path or a short pipeline', () => {
    for (const command of [
      'bash .ai/cezar/scripts/sample.sh',
      'node .ai/cezar/scripts/sample.ts --since "$CEZ_LAST_RUN_AT"',
      'python3 .ai/cezar/scripts/sample.py 2>&1 > /dev/null',
      'node "$CEZ_SCRIPTS_DIR/sample/check.ts"',
      'bash "$CEZ_SCRIPTS_DIR/sample/check.sh"',
      "gh pr list --json number,title | jq -c '[.[] | {key: .number}]'",
      'node --check scripts/sample.mjs',
      'set -e',
    ]) expect(inline(command), command).toBe(false);
  });

  it('does not crash on words that name Object.prototype members', () => {
    for (const command of ['grep -rn toString -i src', 'toString -e x', 'constructor -c x', '__proto__ -e x', 'hasOwnProperty --eval x']) {
      expect(() => inlineScriptIssue(command), command).not.toThrow();
      expect(inline(command), command).toBe(false);
    }
  });
});

describe('proposalInlineScriptIssue', () => {
  it('exempts a trim, which runs no script', () => {
    const change = { prepare: { run: `node -e 'x'` } };
    expect(proposalInlineScriptIssue({ choice: 'trim', change })).toBeUndefined();
    expect(proposalInlineScriptIssue({ choice: 'gate', change })).toBeDefined();
    expect(proposalInlineScriptIssue({ choice: 'script', change })).toBeDefined();
    expect(proposalInlineScriptIssue({ choice: 'gate' })).toBeUndefined();
  });
});

describe('inlineScriptIssue — PowerShell and package runners', () => {
  it('matches PowerShell options by whole name or prefix, never letter by letter', () => {
    for (const command of ['pwsh -NonInteractive -File check.ps1', 'powershell -ExecutionPolicy Bypass -File check.ps1', 'pwsh -NoProfile -File check.ps1']) {
      expect(inline(command), command).toBe(false);
    }
    for (const command of [`pwsh -c 'Get-Date'`, `pwsh -Command 'Get-Date'`, `pwsh -com 'Get-Date'`, `pwsh -NonInteractive -Command 'Get-Date'`, 'pwsh -EncodedCommand ZQBjAGgAbwA=', 'pwsh -ec ZQBjAGgAbwA=', 'pwsh -enc ZQBjAGgAbwA=']) {
      expect(inline(command), command).toBe(true);
    }
  });

  it('looks through npx, bunx, pnpm dlx, npm exec and xargs to the command they run', () => {
    for (const command of [`npx tsx -e 'console.log(1)'`, `npx -y tsx -e 'x'`, `bunx tsx -e 'x'`, `pnpm dlx tsx -e 'x'`, `npm exec -- ts-node -e 'x'`, `ls | xargs node -e 'x'`, `ls | xargs -I {} node -e 'x'`, `bun x tsx -e 'x'`]) {
      expect(inline(command), command).toBe(true);
    }
    for (const command of ['npx tsx .ai/cezar/scripts/sample.ts', 'pnpm dlx tsx scripts/sample.ts', 'ls | xargs -n 1 echo', `bun -e 'x'`]) {
      expect(inline(command), command).toBe(command === `bun -e 'x'`);
    }
  });
});
