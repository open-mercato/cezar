# Execution Plan: Flat relevance-ranked search in skill pickers

## Goal

When a user types a search query in any grouped skill picker (`SourcePill`, `SkillsPicker`, `PromptTemplateSkillsPicker`), hide the "Most used" section and category headings and display a flat relevance-ranked list of matching items, while preventing scattered character-subsequence matches in long skill descriptions from keeping unrelated skills visible.

## Scope

- `packages/web/src/lib/skills.ts` — disable character-subsequence fallback (`fuzzyMatch`) on descriptions in `queryScore` while keeping it on names; add `searchPickerSources` for flat relevance ranking of skills, workflows, and "No skill".
- `packages/web/src/components/source-pill.tsx` — keep grouped tiers (`No skill` → `Most used` → `Project skills` → `Workflows` → `Global`) when the search input is empty; switch to a flat relevance-ranked list when searching.
- `packages/web/src/components/agent-task-pickers.tsx` (`SkillsPicker`) and `packages/web/src/routes/settings/prompt-templates-section.tsx` (`PromptTemplateSkillsPicker`) — same browse-vs-search split so all grouped skill pickers stay consistent.
- `packages/web/src/lib/skills.test.ts` and `packages/web/src/components/source-pill.test.tsx` — unit and component regression tests.

### Non-goals

- Changing browse-mode grouping or the `MOST_USED_LIMIT` (5) when the search box is empty.
- Changing `/` slash-command autocomplete behavior in the prompt composer (already flat and relevance-ranked).
- Backend API or storage changes.

## Implementation Plan

### Phase 1: Search scoring and flat picker search mode

1. Restrict `fuzzyMatch` subsequence fallback in `queryScore` to names only and add `searchPickerSources` in `packages/web/src/lib/skills.ts`.
2. Switch `SourcePill`, `SkillsPicker`, and `PromptTemplateSkillsPicker` to render a flat relevance-ranked list when `search.trim() !== ''`, preserving grouped tiers (`Most used` first) on an empty query.
3. Add regression tests in `packages/web/src/lib/skills.test.ts` and `packages/web/src/components/source-pill.test.tsx`.

### Phase 2: Validation

1. Run the full configured validation gate (`npm run typecheck`, `npm test`, `npm run test:unit`, `npm run build`, `npm run test:package`).

## Risks

- Existing tests asserting `SourcePill` browse-mode headings or `PromptTemplateSkillsPicker` query filtering must remain green.
- Removing subsequence matching on descriptions must not break literal substring matching on descriptions or subsequence matching on skill names (e.g. `omfx` → `om-fix-issue`).

## Progress
PR: #2718

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Search scoring and flat picker search mode

- [x] 1.1 Restrict description subsequence matching and add `searchPickerSources` — f9a57d44f
- [x] 1.2 Switch grouped skill pickers to flat relevance-ranked search mode — f9a57d44f
- [x] 1.3 Add unit and component regression tests — f9a57d44f

### Phase 2: Validation

- [x] 2.1 Run full validation gate — verified (`typecheck`, `test:unit`, `build`, `test:package`, and all skill/picker web suites pass)
