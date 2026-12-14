// Scenario groups: an optional free-text `group` on each scenario (AGENTS.md § Design mode).
// Node-safe: the CLI, discovery and the Workbench all group the same way.

/** Where ungrouped scenarios go once a module groups any of them. */
export const OTHER_GROUP = 'Other'

export interface ScenarioGroup<S> {
  /** Slug of the label: the `?group=` value and the CLI's `--group`. */
  key: string
  label: string
  scenarios: S[]
}

/** `Loading & errors` → `loading-errors`. */
export function groupSlug(label: string): string {
  return label.toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

/**
 * Groups in the order each is first used, ungrouped scenarios under Other at the end. A module that
 * groups nothing returns no groups: it stays a flat list.
 */
export function groupScenarios<S extends { group?: string | undefined }>(scenarios: readonly S[]): ScenarioGroup<S>[] {
  if (!scenarios.some((s) => s.group?.trim())) return []
  const groups: ScenarioGroup<S>[] = []
  let other: ScenarioGroup<S> | undefined
  for (const s of scenarios) {
    const label = s.group?.trim()
    if (!label) {
      other ??= { key: groupSlug(OTHER_GROUP), label: OTHER_GROUP, scenarios: [] }
      other.scenarios.push(s)
      continue
    }
    const key = groupSlug(label)
    let g = groups.find((x) => x.key === key)
    if (!g) groups.push((g = { key, label, scenarios: [] }))
    g.scenarios.push(s)
  }
  return other ? [...groups, other] : groups
}

/** A group by its slug or label, case-insensitively. */
export function findGroup<S>(groups: readonly ScenarioGroup<S>[], name: string | undefined): ScenarioGroup<S> | undefined {
  if (!name) return undefined
  const key = groupSlug(name)
  return groups.find((g) => g.key === key)
}

/** Problems with a module's groups, empty when it is fine. */
export function groupIssues(scenarios: readonly { id: string; group?: string | undefined }[]): string[] {
  const groups = groupScenarios(scenarios)
  if (groups.length === 0) return []
  const issues: string[] = []
  // The first scenario is the everyday state (AGENTS.md), so it must open the first group.
  if (groups[0]!.scenarios[0] !== scenarios[0]) issues.push(`first scenario "${scenarios[0]!.id}" must be in the first group (it is ungrouped)`)
  const labels = new Map<string, string>()
  for (const s of scenarios) {
    const label = s.group?.trim()
    if (!label) continue
    const key = groupSlug(label)
    if (!key) issues.push(`group "${label}" of "${s.id}" has no letters or digits`)
    const seen = labels.get(key)
    if (seen !== undefined && seen !== label) issues.push(`groups "${seen}" and "${label}" share the slug "${key}"`)
    labels.set(key, label)
  }
  return [...new Set(issues)]
}
