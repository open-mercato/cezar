import { existsSync } from 'node:fs';
import type { z } from 'zod';
import { readHarnessFsEntry } from '../fs-read.js';

export const HARNESS_JSON_ARTIFACT_MAX_BYTES = 2_000_000;

export function readHarnessArtifactText(
  path: string,
  maxBytes = HARNESS_JSON_ARTIFACT_MAX_BYTES,
): string {
  const entry = readHarnessFsEntry(path, maxBytes);
  if (entry.kind !== 'file') throw new Error(`artifact is not a regular file: ${path}`);
  if (entry.content === null) {
    throw new Error(`artifact is ${entry.stat.size} bytes, exceeding the ${maxBytes}-byte safety limit`);
  }
  return entry.content.toString('utf8');
}

// Run 0fe16fb7 wrapped valid review JSON in prose. Count each starting brace,
// including incomplete objects, so malformed text cannot cause unbounded rescans.
const salvageJson = <S extends z.ZodTypeAny>(schema: S, raw: string): z.infer<S> | null => {
  let candidates = 0;
  for (let start = raw.indexOf('{'); start >= 0 && candidates < 20; start = raw.indexOf('{', start + 1)) {
    candidates += 1;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let index = start; index < raw.length; index += 1) {
      const char = raw[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
        continue;
      }
      if (char === '"') quoted = true;
      else if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed = schema.safeParse(JSON.parse(raw.slice(start, index + 1)));
            if (parsed.success) return parsed.data;
          } catch {
          }
          break;
        }
      }
    }
  }
  return null;
};

export const readContractResult = <S extends z.ZodTypeAny>(
  schema: S,
  resultPath: string,
): { result: z.infer<S> | null; failure: string | null; salvaged: boolean } => {
  let text: string;
  try {
    text = readHarnessArtifactText(resultPath);
  } catch (error) {
    return {
      result: null,
      failure: existsSync(resultPath)
        ? `wrote an unsafe result artifact (${
            error instanceof Error ? error.message : String(error)
          })`
        : 'ended without writing its result file',
      salvaged: false,
    };
  }
  if (text.trim().length === 0) {
    return { result: null, failure: 'ended with an empty result file', salvaged: false };
  }
  let schemaIssues: string | null = null;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    if (parsed.success) return { result: parsed.data, failure: null, salvaged: false };
    schemaIssues = parsed.error.issues
      .slice(0, 3)
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
  } catch {
  }
  const salvaged = salvageJson(schema, text);
  if (salvaged !== null) return { result: salvaged, failure: null, salvaged: true };
  return {
    result: null,
    failure: schemaIssues
      ? `wrote JSON that does not match the result contract (${schemaIssues})`
      : `wrote ${text.length} characters that do not contain the contracted JSON object (starts: ${JSON.stringify(
          text.slice(0, 80),
        )})`,
    salvaged: false,
  };
};
