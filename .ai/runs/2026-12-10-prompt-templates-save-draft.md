# Execution Plan: Save pending new prompt template directly

## Goal
Allow users in Settings → Prompt templates to save a newly typed template directly with **Save** without having to click **Add template** first, while keeping **Add template** for staging multiple templates or assigning skills before saving.

## Scope
- `packages/web/src/routes/settings/prompt-templates-section.tsx`
- `packages/web/src/routes/settings/prompt-templates-section.test.tsx`

## Non-goals
- Changing the `ui-state` HTTP API or contract schemas.
- Changing how `PromptTemplateMenu`, `TemplateSkillsPicker`, or existing template rows behave.

## Implementation Plan

### Phase 1: Update form dirty/validation/save logic and unit tests
- **1.1** Update `PromptTemplatesForm` in `packages/web/src/routes/settings/prompt-templates-section.tsx` so:
  - A complete draft in `newLabel` + `newText` (both `.trim()` non-empty) marks the form `dirty` and enables **Save**.
  - A half-filled draft (only one of `newLabel.trim()` / `newText.trim()` non-empty) marks the form `invalid` and surfaces the validation message, preventing silent drop of a partial draft on **Save**.
  - Clicking **Save** commits `templates` plus the pending complete draft (appended with `makeTemplateId()`, trimmed `label` and `text`), and clears `newLabel` / `newText` on success (or updates local `templates` state so `dirty` resets cleanly).
  - **Add template** continues to stage a draft into `templates` and clear `newLabel` / `newText` so multiple templates can be staged or skills can be assigned before saving.
- **1.2** Add and update unit tests in `packages/web/src/routes/settings/prompt-templates-section.test.tsx` covering:
  - Filling both new template fields enables **Save** directly and **Save** persists the new template and clears the draft inputs.
  - Filling only one of the new template fields keeps **Save** disabled and shows the validation message (including when another template was edited).
  - Multi-template staging via **Add template** followed by **Save** still works as before.

### Phase 2: Validation & Review
- **2.1** Run the full validation gate (`npm run typecheck`, `npm test`, `npm run test:unit`, `npm run build`, `npm run test:package`).

## Risks
- If **Save** clears `newLabel`/`newText` before the mutation succeeds and the request fails, the user could lose their typed draft. Clearing `newLabel`/`newText` and updating `templates` in `onSuccess` (or keeping them until `onSuccess`) avoids data loss on error.
- After `save.mutate` succeeds, `initial` (from `uiState.data.promptTemplates`) updates via `queryClient.setQueryData(queryKeys.uiState, merged)`, so `templates` in local state must match the saved array (with the newly added template's `id`) so `dirty` becomes `false`.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.
PR: #2742

### Phase 1: Update form dirty/validation/save logic and unit tests

- [x] 1.1 Update PromptTemplatesForm dirty, validation, and save handling — 2932e1c22
- [x] 1.2 Add unit tests for direct Save, partial draft validation, and multi-add — 2932e1c22

### Phase 2: Validation & Review

- [x] 2.1 Run full validation gate — 023202a05
