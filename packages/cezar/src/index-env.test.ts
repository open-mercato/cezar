import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it.each([true, false])('drops inherited endpoint auth at CLI entry (managed Claude: %s)', (managedClaude) => {
  const report = `process.once('exit', () => {
    console.log(JSON.stringify({
      endpoint: process.env.CEZAR_ENDPOINT_API_KEY !== undefined,
      managedClaude: process.env.CEZAR_MANAGED_ANTHROPIC_KEY !== undefined,
      anthropic: process.env.ANTHROPIC_AUTH_TOKEN !== undefined,
      author: process.env.GIT_AUTHOR_NAME,
    }));
  });`;
  const output = execFileSync(process.execPath, [
    '--import', 'tsx',
    '--import', `data:text/javascript,${encodeURIComponent(report)}`,
    fileURLToPath(new URL('./index.ts', import.meta.url)), '--help',
  ], {
    timeout: 15_000,
    encoding: 'utf8',
    env: {
      ...process.env,
      CEZAR_ENDPOINT_API_KEY: 'synthetic-endpoint-key',
      CEZAR_MANAGED_ANTHROPIC_KEY: managedClaude ? '1' : '',
      ANTHROPIC_AUTH_TOKEN: 'synthetic-claude-token',
      GIT_AUTHOR_NAME: 'Local author',
    },
  });
  expect(JSON.parse(output.trim().split('\n').at(-1)!)).toEqual({
    endpoint: false,
    managedClaude: false,
    anthropic: !managedClaude,
    author: 'Local author',
  });
}, 20_000);
