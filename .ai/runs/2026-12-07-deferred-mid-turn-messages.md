# Hold mid-turn messages for runners that cannot steer

## Goal

A message sent while Antigravity, Gemini, Copilot, Kimi or Junie is mid-turn becomes the next turn instead of being killed by the previous turn's `CEZ:DONE` (live run 4efc9111).

## Scope

- The five runners expose `acceptsMessages`; `RunManager` holds refused messages and flushes them at turn end, before any close or park.
- `deferredMessages` preview on the run record and contract.

Non-goals: cockpit rendering of the preview; steering runners; Cursor's redeliver path.

## Risks

- Until the cockpit renders `deferredMessages`, a held message has no bubble before it is delivered.
- The held buffer stays in memory; a restart drops it with a lifecycle note, as before.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Implementation

- [ ] 1.1 Runner `acceptsMessages` gating
- [ ] 1.2 Turn-end flush in `RunManager`
- [ ] 1.3 `deferredMessages` on record and contract

### Phase 2: Verification

- [ ] 2.1 Runner and workflow regression tests
- [ ] 2.2 Full validation gate
