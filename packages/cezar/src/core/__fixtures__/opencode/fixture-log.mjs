import { appendFileSync } from 'node:fs';

// Each fixture process shares a fixed write budget across its optional logs.
export function createFixtureLogger() {
  let remaining = 128;
  return (file, line) => {
    if (!file || line === undefined || remaining === 0) return;
    remaining--;
    appendFileSync(file, `${line}\n`);
  };
}
