import { useMemo } from 'react'

import { forgeTerms } from '@open-mercato/cezar-api-client'
import type { BackendCheck, ForgeInfo, ForgeTerms, HealthResponse, ProjectsResponse } from '@open-mercato/cezar-api-client'
import { useHealth, useProjects } from '@/api/queries'
import { useActiveProjectId } from '@/lib/project-router'

/** The host CLI health probes for each forge kind. GitLab has none: its sign-in is per server, so
 *  the project's own Code host check answers it. A kind this build does not know has none either. */
export function cliFor(kind: ForgeInfo['kind']): BackendCheck['name'] | undefined {
  const cli = forgeTerms(kind)?.cli
  return cli === 'glab' ? undefined : cli
}

/** Shown for a non-boot project while the host check for its forge's CLI fails. */
export function forgeCliUnavailableReason(cli: string): string {
  return `the ${cli} CLI is not installed or not logged in — run \`${cli} auth login\``
}

/**
 * The forge of the project the cockpit is standing in (#1410).
 *
 * `/api/health` describes the BOOT folder only, so its `forge` answers for the active project only
 * when that project is the boot one. Any other project is classified from its registry entry's
 * `forge` field (#698) — the field the grouped sidebar already gates on — and its availability
 * comes from health's host-wide check for that forge's CLI (`cliFor`), the one probe that is not
 * about the boot folder.
 * The GitHub tab only needs a recognized remote; availability gates the PR list and Create PR,
 * and a per-repo failure (no access to that repository) is reported by the GitHub page and by
 * Create PR itself.
 *
 * `undefined` = neither health nor the registry identifies the forge; `null` = no forge remote.
 */
export function activeForgeOf(
  health: HealthResponse | undefined,
  registry: ProjectsResponse | undefined,
  projectId: string | null,
): ForgeInfo | null | undefined {
  const bootProjectId = registry?.bootProject ?? health?.bootProject ?? null
  // `default` is the API's reserved alias for the boot project.
  const isBoot = projectId === null || projectId === 'default' || projectId === bootProjectId
  if (isBoot && health?.forge !== undefined) return health.forge
  // Optional-chained past the contract: the task header must not crash on a partial answer.
  const entry = registry?.projects?.find((project) => project.id === (isBoot ? bootProjectId : projectId))
  if (!entry) return undefined
  if (!entry.forge) return null
  const cli = cliFor(entry.forge)
  if (cli && !health) return { kind: entry.forge, reason: 'checking the code host…' }
  const check = cli ? health?.checks?.find((candidate) => candidate.name === cli) : undefined
  // No probe for this forge's CLI (an older server, or a kind with no CLI known here): the kind is
  // known, the availability is not — never borrow another forge's answer.
  if (!cli || !check) return { kind: entry.forge }
  return check.available
    ? { kind: entry.forge, available: true }
    : { kind: entry.forge, available: false, reason: forgeCliUnavailableReason(cli) }
}

/** `activeForgeOf` for the URL's project, from the shell's cached health and registry. */
export function useActiveForge(): ForgeInfo | null | undefined {
  const health = useHealth().data
  const registry = useProjects().data
  const projectId = useActiveProjectId()
  return useMemo(() => activeForgeOf(health, registry, projectId), [health, registry, projectId])
}

/** What the active project's code host calls things. GitHub's words until the host is known. */
export function useForgeTerms(): ForgeTerms {
  const kind = useActiveForge()?.kind
  return (kind && forgeTerms(kind)) ?? forgeTerms('github')!
}

/** The forge a pull request can be opened on. GitLab is read-only for now, so its projects get the
 *  plain git actions a project without a code host gets. */
export function writableForge(forge: ForgeInfo | null | undefined): ForgeInfo | null {
  return forge && forge.kind !== 'gitlab' ? forge : null
}
