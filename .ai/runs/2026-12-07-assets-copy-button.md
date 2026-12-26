# Execution Plan: Copy button for text assets in Assets view

## Goal

Add a one-click `Copy` button to the task Assets view toolbar for text assets (`markdown` and `json`) so users on web and mobile can copy the raw content (e.g. prompts, drafts, JSON) to the clipboard without downloading or manually selecting text.

## Scope

- `packages/web/src/routes/task-assets/assets-view.tsx`:
  - Lift `useRunArtifactText` for text assets (`markdown` / `json`) into `AssetsView` (or share its cached query data cleanly) so clicking `Copy` calls `writeClipboard(text)` synchronously inside the click handler (required for iOS Safari / WKWebView).
  - Add a `Copy` toolbar button (`data-action="assets-copy"`) before `Open in new tab` for `markdown` and `json` assets, disabled while text is loading or unavailable, showing `CopyIcon` → `CheckIcon` + `Copied` for ~1.5s and a toast (`Copied to clipboard` / error toast on failure).
  - Hide the desktop-only `Focus` sidebar-rail toggle on `max-sm` so narrow mobile viewports have comfortable room for the switcher and icon actions.
  - Reset the copied state when switching assets or reloading.
- `packages/web/src/routes/task-assets/assets-view.test.tsx`:
  - Unit tests covering Copy button visibility (`markdown` & `json` only; hidden for `html`, `image`, `other`), copying raw Markdown/JSON text, `Copied` feedback + toast, clipboard failure toast, and disabled state while loading.

### Non-goals

- No new backend API endpoints or contract changes (`useRunArtifactText` already fetches the raw text).
- No Copy button for binary/image/HTML assets.
- No changes to the project-wide `/assets` table route.

## Implementation Plan

### Phase 1: Assets Copy button

- Step 1.1: Lift text-asset query and add `Copy` action button to `AssetsView` toolbar (desktop + mobile responsive).
- Step 1.2: Add unit tests for `AssetsView` copy behavior, feedback, error handling, and kind gating.

### Phase 2: Validation & Review

- Step 2.1: Run the full validation gate (`typecheck`, `test`, `test:unit`, `build`, `test:package`).
- Step 2.2: Run `om-auto-review-pr` and address any findings.

## Risks

- Calling `writeClipboard` asynchronously after a network fetch fails on iOS Safari / WKWebView; avoided by reading already-loaded `useRunArtifactText` data synchronously in the click handler.
- Reloading an asset must also refetch text when `Reload` is clicked (or keep `TextAsset` in sync with `AssetsView`).

## Progress

PR: #2717

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Assets Copy button

- [x] 1.1 Lift text-asset query and add Copy action button to AssetsView toolbar — c93193cdc
- [x] 1.2 Add unit tests for AssetsView copy behavior and kind gating — c93193cdc

### Phase 2: Validation & Review

- [x] 2.1 Run full validation gate — c93193cdc
- [x] 2.2 Run om-auto-review-pr and apply fixes — 864901ea7
- [x] Post-review fix: guard CopyAssetButton timer after unmount — 864901ea7
