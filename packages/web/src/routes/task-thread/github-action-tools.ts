import {
  githubActionJobSchema,
  githubActionRepoSchema,
  githubActionRunParamsSchema,
  githubActionRunSchema,
  githubActionStateSchema,
  type GithubActionJob,
  type UiToolItem,
} from '@open-mercato/cezar-api-client'
import { z } from 'zod'

interface RunRef {
  id: string
  repo?: string
  workflow?: string
  url?: string
}

export interface ActionObservation extends RunRef {
  kind: 'dispatch' | 'watch' | 'view'
  result?: ActionResult
}

export interface ThreadActionRun extends RunRef {
  tools: UiToolItem[]
  watching: boolean
  result?: ActionResult
}

export function collectThreadActionRuns(items: readonly UiToolItem[]) {
  const tools = new Set<string>()
  const byId = new Map<string, ThreadActionRun[]>()
  const runs: ThreadActionRun[] = []
  for (const item of items) {
    for (const observation of githubActionObservations(item)) {
      const { id, workflow, url, result } = observation
      const repo = observation.repo?.toLowerCase().replace(/^github\.com\//, '')
      const matches = byId.get(id) ?? []
      let run = matches.find((candidate) => candidate.repo === repo)
      if (!run && matches.length === 1 && (!repo || !matches[0]!.repo)) run = matches[0]
      if (!run) {
        run = { id, repo, tools: [], watching: false }
        matches.push(run)
        byId.set(id, matches)
        runs.push(run)
      }
      run.repo ??= repo
      run.workflow ??= workflow
      run.url ??= url
      if (result) run.result = { ...run.result, ...result }
      if (observation.kind === 'watch' && (item.status === 'running' || item.status === 'pending')) run.watching = true
      if (run.tools.at(-1) !== item) run.tools.push(item)
      tools.add(item.id)
    }
  }
  return { runs, tools }
}

const recordedJob = githubActionJobSchema.partial({ status: true, conclusion: true })
const recordedResult = githubActionRunSchema.pick({
  databaseId: true, number: true, workflowName: true, status: true, conclusion: true,
  startedAt: true, updatedAt: true, url: true,
}).partial().extend({ jobs: z.array(recordedJob).nullish() })

export type ActionResult = z.infer<typeof recordedResult>

const projectedJobs = z.array(z.tuple([z.string(), githubActionStateSchema.nullable()]))
const dispatchUrl = /^https:\/\/github\.com\/([a-z0-9_-]+\/[a-z0-9_.-]+)\/actions\/runs\/([1-9]\d{0,19})\/?$/i

/** This is a recognizer for literal CLI invocations, not a shell evaluator. */
function commands(item: UiToolItem): string[][] {
  const input = item.input as { command?: unknown } | undefined | null
  const raw = input?.command ?? (item.title.startsWith('Ran ') ? item.title.slice(4) : undefined)
  if (Array.isArray(raw) && raw.every((argument): argument is string => typeof argument === 'string')) {
    if (raw.length !== 3 || !/(?:^|\/)(?:bash|zsh|sh)$/.test(raw[0]!) || !/^-[a-z]*c$/.test(raw[1]!)) return [raw]
    return splitCommands(raw[2]!)
  }
  return typeof raw === 'string' ? splitCommands(raw) : []
}

function splitCommands(command: string): string[][] {
  const shell = /^(?:\/[\w./-]+\/)?(?:bash|zsh|sh) -[a-z]*c (['"])([\s\S]*)\1$/.exec(command)
  const source = shell?.[2] ?? command
  if (!/\bgh\b/.test(source) || source.includes('<<') || source.length > 16_384) return []
  const statements: string[][] = []
  let statement: string[] = []
  // Treat quotes and shell comments as opaque so prose cannot introduce a fake command.
  const tokens = source.matchAll(/#[^\n]*|"(?:\\.|[^"\\])*"|'[^']*'|&&|\|\||[;|\n]|(?<![><])&|(?:\\.|[^\s"';&|])+/g)
  for (const [token] of tokens) {
    if (token.startsWith('#')) continue
    if (['&&', '||', ';', '|', '&', '\n'].includes(token)) {
      if (statement.length) statements.push(statement)
      statement = []
    } else {
      statement.push(/^(['"])[\s\S]*\1$/.test(token) ? token.slice(1, -1) : token)
    }
  }
  if (statement.length) statements.push(statement)
  return statements
}

function recordedView(args: string[], output: string | undefined, id: string): ActionResult | undefined {
  if (!output || output.length > 128 * 1024) return undefined
  const jsonArg = args.findIndex((arg) => arg === '--json')
  if (jsonArg === -1) return undefined
  try {
    const jq = args.findIndex((arg) => arg === '-q' || arg === '--jq')
    if (jq !== -1) {
      const fields = args[jsonArg + 1]?.split(',')
      if (!fields?.includes('conclusion') || !fields.includes('jobs')) return undefined
      if (args[jq + 1]?.replace(/\s/g, '') !== '.conclusion,[.jobs[]|[.name,.conclusion]]') return undefined
      const [first, ...lines] = output.split(/\r?\n/)
      const conclusion = githubActionStateSchema.parse(first?.trim() ?? '')
      const jobs = projectedJobs.parse(JSON.parse(lines.join('\n'))).map(([name, result]) => ({ name, conclusion: result }))
      return { conclusion, jobs }
    }
    const value = recordedResult.parse(JSON.parse(output))
    return value.databaseId === undefined || String(value.databaseId) === id ? value : undefined
  } catch {
    return undefined
  }
}

function recordedWatch(item: UiToolItem, args: string[], id: string, standalone: boolean): ActionResult | undefined {
  const output = (item.output ?? '').slice(-16_384).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
  const ending = [...output.matchAll(/(?:^|\n)[^\n]*?\bRun (.+?) \(([1-9]\d*)\) (?:has already )?completed with '([a-z_]+)'(?=\s|$)/g)]
    .filter((match) => match[2] === id).at(-1)
  if (ending) return { workflowName: ending[1]!, status: 'completed', conclusion: ending[3]! }
  // For a compound command, its exit code belongs to the shell, not to gh run watch.
  if (standalone && item.exitCode === 0 && args.includes('--exit-status')) {
    return { status: 'completed', conclusion: 'success' }
  }
  return undefined
}

export function githubActionObservations(item: UiToolItem): ActionObservation[] {
  if (item.toolKind !== 'execute' || item.status === 'declined') return []
  const statements = commands(item)
  const invocations = statements.filter(([program, group]) => program === 'gh' && (group === 'run' || group === 'workflow'))
  const views = invocations.filter((argv) => argv[1] === 'run' && argv[2] === 'view')
  const settled = item.status === 'completed' || item.status === 'failed'
  const observations: ActionObservation[] = []
  for (const [, group, operation, ...args] of invocations) {
    if (args.includes('--help')) continue
    const repoArg = args.findIndex((arg) => /^(?:-R|--repo)(?:=|$)/.test(arg))
    const repo = repoArg < 0 ? undefined : args[repoArg]!.split('=')[1] ?? args[repoArg + 1]
    if (repoArg >= 0 && !githubActionRepoSchema.safeParse(repo).success) continue
    const argument = repoArg === 0 ? args[args[0]!.includes('=') ? 1 : 2] : args[0]
    if (group === 'run' && (operation === 'watch' || operation === 'view')) {
      if (args.some((arg) => /^(?:-a|--attempt|-j|--job)(?:=|$)/.test(arg))) continue
      if (!githubActionRunParamsSchema.safeParse({ runId: argument }).success || !argument) continue
      let result
      if (settled && operation === 'view' && views.length === 1) result = recordedView(args, item.output, argument)
      if (settled && operation === 'watch') result = recordedWatch(item, args, argument, statements.length === 1)
      observations.push({ kind: operation, id: argument, repo, result })
    } else if (group === 'workflow' && operation === 'run' && item.status === 'completed') {
      // Older gh/Enterprise may acknowledge dispatch without identifying the run.
      const links = (item.output ?? '').slice(-4096).trim().split(/\r?\n/).map((line) => line.trim())
        .filter((line) => dispatchUrl.test(line))
      if (links.length === 1) {
        const url = links[0]!
        const [, dispatchedRepo, id] = dispatchUrl.exec(url)!
        if (!repo || [dispatchedRepo, 'github.com/' + dispatchedRepo].some((name) => name?.toLowerCase() === repo.toLowerCase())) {
          observations.push({ kind: 'dispatch', id: id!, repo: dispatchedRepo, url, workflow: argument?.startsWith('-') ? undefined : argument })
        }
      }
    }
  }
  return observations
}

export type DisplayActionJob = GithubActionJob | z.infer<typeof recordedJob>
