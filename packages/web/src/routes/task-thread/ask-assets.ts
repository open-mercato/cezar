import type { QuestionAbout, QuestionAsset, RunArtifact } from '@open-mercato/cezar-api-client'

/**
 * What a question card asks about, for its asset row (design `question-card-asset-link.html`,
 * Variant A): the asset the card names, else one inferred from the task it is about, else the
 * changes of the pull request it is about.
 */
export interface AskAssetCard {
  questions: ReadonlyArray<{ question: string; asset?: number | undefined }>
  assets?: readonly QuestionAsset[] | undefined
  about?: QuestionAbout | undefined
  /** When the card was asked: an inferred asset was written before it. */
  askedAt?: string | undefined
}

export interface AskTaskRef {
  projectId: string
  runId: string
}

export type AskAssetTarget =
  | {
    kind: 'asset'
    task: AskTaskRef
    file: string
    label?: string | undefined
    /** Inferred, not named by the card: the row says so, and options get no View. */
    guessed?: boolean
  }
  | { kind: 'pr'; number: number; task?: AskTaskRef | undefined }

export function parseTaskRef(ref: string | undefined): AskTaskRef | undefined {
  const [projectId, runId, extra] = ref?.split('/') ?? []
  return projectId && runId && extra === undefined ? { projectId, runId } : undefined
}

/** The task a card's unnamed asset belongs to: the task that asked, else the first it is about. */
export function cardTask(card: AskAssetCard, askingTask: string | undefined): AskTaskRef | undefined {
  const own = parseTaskRef(askingTask)
  if (own) return own
  for (const ref of card.about ?? []) if ('task' in ref) return parseTaskRef(ref.task)
  return undefined
}

/** The asset the card names for question `index`: its own `asset` index, else the first. `0` or an
 *  index past the list names none (a merged card's question from a card without that asset). */
export function declaredAsset(card: AskAssetCard, index: number, askingTask: string | undefined): AskAssetTarget | undefined {
  const assets = card.assets
  if (!assets?.length) return undefined
  const wanted = card.questions[index]?.asset
  const asset = wanted === undefined ? assets[0]! : assets[wanted - 1]
  if (!asset) return undefined
  const task = parseTaskRef(asset.task) ?? cardTask(card, askingTask)
  return task ? { kind: 'asset', task, file: asset.file, ...(asset.label ? { label: asset.label } : {}) } : undefined
}

/**
 * An unnamed asset: an HTML or other listed file the question text names, else the task's newest
 * HTML page written before the question was asked (guessed).
 */
export function inferredAsset(
  artifacts: readonly Pick<RunArtifact, 'name' | 'kind' | 'updatedAt'>[],
  questionText: string,
  askedAt: string | undefined,
): { file: string; guessed: boolean } | undefined {
  const named = [...artifacts]
    .sort((a, b) => b.name.length - a.name.length)
    .find((artifact) => containsName(questionText, artifact.name))
  if (named) return { file: named.name, guessed: false }
  const asked = askedAt ? Date.parse(askedAt) : Number.NaN
  const newest = artifacts
    .filter((artifact) => artifact.kind === 'html' && (Number.isNaN(asked) || Date.parse(artifact.updatedAt) <= asked))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0]
  return newest ? { file: newest.name, guessed: true } : undefined
}

/** A whole file name in the text, not a longer name that ends with it. */
function containsName(text: string, name: string): boolean {
  let at = text.indexOf(name)
  while (at >= 0) {
    const before = text[at - 1]
    const after = text[at + name.length]
    if ((before === undefined || !/[\w./-]/.test(before)) && (after === undefined || !/[\w/-]/.test(after) || (after === '.' && !/\w/.test(text[at + name.length + 1] ?? '')))) return true
    at = text.indexOf(name, at + 1)
  }
  return false
}

/** The first pull request the card is about: its row links that PR's changes. */
export function cardPr(card: AskAssetCard): number | undefined {
  for (const ref of card.about ?? []) if ('pr' in ref) return ref.pr
  return undefined
}

/** `/p/<project>/tasks/<run>` — the task's own route, from any scope. */
export function taskRoute(task: AskTaskRef): string {
  return `/p/${encodeURIComponent(task.projectId)}/tasks/${encodeURIComponent(task.runId)}`
}

export const sameTarget = (a: AskAssetTarget | undefined, b: AskAssetTarget | undefined): boolean =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
