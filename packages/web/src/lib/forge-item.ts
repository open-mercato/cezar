import { forgeTerms } from '@open-mercato/cezar-api-client'
import type { ForgeTerms, GithubItem } from '@open-mercato/cezar-api-client'

type ItemRef = Pick<GithubItem, 'kind' | 'number' | 'url'>

/** GitLab puts `/-/` before every page of a project; GitHub has no such path. */
export const itemTerms = (item: Pick<GithubItem, 'url'>): ForgeTerms =>
  forgeTerms(item.url.includes('/-/') ? 'gitlab' : 'github')!

/** `#12`, or `!12` for a GitLab merge request. */
export const itemRef = (item: ItemRef): string =>
  `${item.kind === 'pr' ? itemTerms(item).changeRef : itemTerms(item).issueRef}${item.number}`

/** `PR`, `MR` or `issue`. */
export const itemKindShort = (item: ItemRef): string =>
  item.kind === 'pr' ? itemTerms(item).changeShort : 'issue'

export const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)
