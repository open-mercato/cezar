import { forgeTerms } from '@open-mercato/cezar-api-client'
import type { ForgeKind, ForgeTerms, GithubItem } from '@open-mercato/cezar-api-client'

type ItemRef = Pick<GithubItem, 'kind' | 'number' | 'url'>

/** An unscoped item can infer its forge from the URL. A resolved project wins. */
export const itemTerms = (item: Pick<GithubItem, 'url'>, forgeKind?: ForgeKind | null): ForgeTerms => {
  const kind = forgeKind === undefined ? (item.url.includes('/-/') ? 'gitlab' : 'github') : forgeKind
  return forgeTerms(kind ?? 'github') ?? forgeTerms('github')!
}

/** `#12`, or `!12` for a GitLab merge request. */
export const itemRef = (item: ItemRef, forgeKind?: ForgeKind | null): string => {
  const terms = itemTerms(item, forgeKind)
  return `${item.kind === 'pr' ? terms.changeRef : terms.issueRef}${item.number}`
}

/** `PR`, `MR` or `issue`. */
export const itemKindShort = (item: ItemRef, forgeKind?: ForgeKind | null): string =>
  item.kind === 'pr' ? itemTerms(item, forgeKind).changeShort : 'issue'

export const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)
