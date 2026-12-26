import type { ModelOption, RunnerModelCatalogResult } from './runner-model-catalog.ts';

/**
 * Antigravity has no effort flag: `agy models` lists one id per effort variant
 * (`gemini-4-neon-low`, `-medium`, `-high`, `-xhigh`). An effort is applied by picking the
 * variant of the chosen model family from the DISCOVERED list, never a hardcoded one.
 */

/** Effort variant suffixes, lowest to highest. */
const VARIANTS = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;

export interface AntigravityVariant {
  family: string;
  variant: string;
}

/** `gemini-4-neon-high` → `{ family: 'gemini-4-neon', variant: 'high' }`; undefined for an id with no effort suffix. */
export function antigravityVariantOf(id: string): AntigravityVariant | undefined {
  const match = /^(.+)-([a-z]+)$/.exec(id);
  if (!match || !(VARIANTS as readonly string[]).includes(match[2]!)) return undefined;
  return { family: match[1]!, variant: match[2]! };
}

const rank = (variant: string): number => (VARIANTS as readonly string[]).indexOf(variant);

/** A name that is itself a listed family stays one; otherwise its variant suffix is stripped. */
function familyOf(id: string, models: readonly string[]): string {
  return models.some((other) => antigravityVariantOf(other)?.family === id) ? id : antigravityVariantOf(id)?.family ?? id;
}

/** The family's listed variants, lowest effort first. */
function variantsOf(family: string, models: readonly string[]): Array<{ id: string; parsed: AntigravityVariant }> {
  return models
    .map((id) => ({ id, parsed: antigravityVariantOf(id) }))
    .filter((entry): entry is { id: string; parsed: AntigravityVariant } => entry.parsed?.family === family)
    .sort((a, b) => rank(a.parsed.variant) - rank(b.parsed.variant));
}

export type AntigravityEffortResolution = { model: string; note: string } | { error: string };

/**
 * The model id that carries `effort` on antigravity. `model` is an explicit `--model` (a family,
 * or a full id whose variant must agree); `defaultModel` names the family otherwise. `max` takes
 * the family's highest listed variant. Refuses rather than guesses.
 */
export function resolveAntigravityEffort(input: {
  effort: string;
  model?: string | undefined;
  defaultModel?: string | undefined;
  /** Model ids from `agy models`; undefined when discovery failed. */
  models?: readonly string[] | undefined;
}): AntigravityEffortResolution {
  const { effort } = input;
  const models = input.models ?? [];
  const explicit = input.model;
  const base = explicit ?? input.defaultModel;
  if (!base) {
    return { error: `antigravity sets effort through the model id, and no model is chosen: pass --model <family> with --effort ${effort}${familyHint(models)}` };
  }
  const family = familyOf(base, models);
  const variants = variantsOf(family, models);
  const carried = explicit && family !== explicit ? antigravityVariantOf(explicit) : undefined;
  if (variants.length === 0) {
    // No list to pick from: a full id that already names this effort is still unambiguous.
    if (carried && carried.variant === effort) return { model: explicit!, note: `effort ${effort} -> ${explicit}` };
    if (models.length === 0) {
      return { error: `antigravity model list is unavailable, so --effort ${effort} cannot be mapped to a variant of '${family}': pass the full model id (e.g. --model ${family}-${effort === 'max' ? 'high' : effort}) without --effort` };
    }
    return { error: `antigravity model '${family}' has no effort variants, so --effort ${effort} cannot apply. Drop --effort, or pick a model family with variants${familyHint(models)}` };
  }
  const target = effort === 'max' ? variants[variants.length - 1]! : variants.find((entry) => entry.parsed.variant === effort);
  const choices = `Valid for ${family}: ${variants.map((entry) => entry.id).join(', ')} (--effort ${[...variants.map((entry) => entry.parsed.variant), 'max'].join(', ')})`;
  if (carried && (!target || carried.variant !== target.parsed.variant)) {
    return { error: `--model ${explicit} already sets effort '${carried.variant}', which conflicts with --effort ${effort}. Pass the family (--model ${family}) with --effort, or drop --effort. ${choices}` };
  }
  if (!target) return { error: `antigravity has no '${effort}' variant of ${family}. ${choices}` };
  return { model: target.id, note: `effort ${effort} -> ${target.id}` };
}

/** A listed antigravity model or model family (`gemini-4-neon`); what makes a `--model` an explicit antigravity request. */
export function isAntigravityModel(model: string, models: readonly string[]): boolean {
  return models.includes(model) || models.some((id) => antigravityVariantOf(id)?.family === model);
}

/**
 * The fallback form (a task that landed on antigravity only because earlier agents were out of
 * limits): never refuses. No exact variant takes the nearest one (the lower on a tie; `max` the
 * highest); a family without variants, or no model list, drops the effort. `model` undefined = keep
 * whatever model the task would run anyway. The note says what happened, for the task record.
 */
export function closestAntigravityEffort(input: {
  effort: string;
  /** The model this task would run on antigravity (row pin, Settings or native default); any variant is ignored. */
  model?: string | undefined;
  models?: readonly string[] | undefined;
}): { model?: string; note: string } {
  const { effort } = input;
  const models = input.models ?? [];
  const dropped = (why: string) => ({ note: `effort ${effort} dropped on antigravity: ${why}` });
  if (!input.model) return dropped('no model chosen to take a variant of');
  if (models.length === 0) return dropped('model list unavailable');
  const family = familyOf(input.model, models);
  const variants = variantsOf(family, models);
  if (variants.length === 0) return dropped(`${family} has no effort variants`);
  if (effort === 'max') {
    const top = variants[variants.length - 1]!;
    return { model: top.id, note: `effort max -> ${top.id}` };
  }
  const exact = variants.find((entry) => entry.parsed.variant === effort);
  if (exact) return { model: exact.id, note: `effort ${effort} -> ${exact.id}` };
  const wanted = rank(effort);
  if (wanted < 0) return dropped(`'${effort}' is not an effort level antigravity lists`);
  // Ascending order + strict < keeps the lower variant on a tie.
  let nearest = variants[0]!;
  for (const entry of variants) if (Math.abs(rank(entry.parsed.variant) - wanted) < Math.abs(rank(nearest.parsed.variant) - wanted)) nearest = entry;
  return { model: nearest.id, note: `effort ${effort}: no exact variant on antigravity, using ${nearest.id}` };
}

function familyHint(models: readonly string[]): string {
  const families = [...new Set(models.map((id) => antigravityVariantOf(id)?.family).filter((family): family is string => Boolean(family)))];
  return families.length > 0 ? `. Families: ${families.slice(0, 20).join(', ')}` : '';
}

/** The host catalog, set once by the server (as `setNamerModelCatalog`); absent in a headless `cezar run`. */
let catalog: { get(runner: 'antigravity'): Promise<RunnerModelCatalogResult> } | undefined;
export function setAntigravityEffortCatalog(next: typeof catalog): void {
  catalog = next;
}
export async function antigravityModelIds(): Promise<string[] | undefined> {
  const result = await catalog?.get('antigravity').catch(() => undefined);
  return result && result.models.length > 0 ? result.models.map((model) => model.id) : undefined;
}

/** The discovered `agy models` entries (id + display label); undefined when discovery failed. */
export async function antigravityModelOptions(): Promise<ModelOption[] | undefined> {
  const result = await catalog?.get('antigravity').catch(() => undefined);
  return result && result.models.length > 0 ? result.models : undefined;
}

/** Lowercase, drop version numbers and punctuation: `Gemini 4 Neon (High)` and `gemini-neon-high` both → `gemini neon high`. */
function modelKey(name: string): string {
  return name
    .toLowerCase()
    .split(/[^a-z0-9.]+/)
    .filter((token) => token !== '' && !/^\d+(\.\d+)*$/.test(token))
    .join(' ');
}

/**
 * agy renames models as new ones ship (`Gemini 4 Neon (High)` → `Gemini Neon (High)`) and refuses a
 * name it no longer lists (f2a5036b). With the list known, a saved model resolves to the listed id
 * it names (by id, label or version-less name); one that matches nothing is dropped, so agy uses
 * its own default. With no list, the model is passed as saved.
 */
export function reconcileAntigravityModel(
  model: string | undefined,
  options: readonly ModelOption[] | undefined,
): { model?: string; note?: string } {
  const wanted = model?.trim();
  if (!wanted || !options || options.length === 0) return model === undefined ? {} : { model };
  const lower = wanted.toLowerCase();
  if (options.some((option) => option.id === wanted)) return { model: wanted };
  const exact = options.find((option) => option.id.toLowerCase() === lower || option.label.toLowerCase() === lower);
  const key = modelKey(wanted);
  const versionless = options.filter((option) => modelKey(option.id) === key || modelKey(option.label) === key);
  const loose = exact ?? (versionless.length === 1 ? versionless[0] : undefined);
  if (loose) return { model: loose.id, ...(loose.id === wanted ? {} : { note: `antigravity model "${wanted}" -> ${loose.id}` }) };
  return { note: `antigravity no longer lists "${wanted}"; using agy's default model` };
}
