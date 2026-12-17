# Mistral Vibe over ACP — golden fixtures and the verification record

Phase 2 of the runner seam (`.ai/specs/2026-09-19-runner-seam-native-backends.md`), the Vibe
counterpart of `__fixtures__/gemini/` (see its README for the layout this directory copies).

Every `*.ndjson` here is a **real** `vibe-acp` transcript, captured on 2026-12-17 against
`@mistralai/mistral-vibe` **3.2.4** (Vibe 3.2.4 ships the ACP endpoint as the `vibe-acp` binary,
installed alongside the CLI) by `capture-acp.mjs` in this directory, in a throwaway git repo, signed
in through a Mistral AI Studio account (`browser-auth`). Nothing was hand-authored. The only edits
are redactions: `MISTRAL_API_KEY` values become `<REDACTED>` (none appeared — the session was
account-authenticated).

File layout: line 1 is a `{"fixture": {…}}` header (source, CLI version, scenario, command line,
child exit). Every other line is `{"dir":"out"|"in","frame":<JSON-RPC message>}`, in wire order:
`out` is what cezar (the ACP client) wrote to the agent's stdin, `in` is what the agent wrote to
stdout. The mapper test replays exactly those frames through `mapVibeFrame`, the same way the runner
drives it. `.expected.json` is the EXACT `UiEvent` sequence the mapper must produce.

To re-verify on a newer CLI:
`node capture-acp.mjs <out.ndjson> main|cancel|load|controls|newonly <git-dir>` (`PROMPT1`,
`PROMPT2`, `LOAD_SID`, `CANCEL_AFTER_MS` in the env), then `node build-fixtures.mjs <transcripts…>`.

## What the captures verified on 3.2.4 (and where the assumptions did not hold)

| Question | Finding on 3.2.4 | Fixture |
|---|---|---|
| `vibe-acp` usable? | **Yes.** `initialize` → `protocolVersion 1`, `agentCapabilities.loadSession: true`, `promptCapabilities {image: true, audio: false, embeddedContext: true}`, `sessionCapabilities {list, delete, fork, resume, close}`, `auth.logout`. The binary takes **no ACP-mode CLI flags** — `buildVibeArgs` is empty. | all |
| `session/new` result | `sessionId`, `modes {currentModeId: 'accept-edits', availableModes: ask/accept-edits/smart-approve/auto-approve}`, **`configOptions`** (selects: `mode`, `model`, `thinking`). **No `models` object** — Gemini's `models.currentModelId` has no equivalent here. A `usage_update` session/update precedes the result. | all |
| Default mode | `accept-edits` — file edits auto-approved, tool executions prompt. An autonomous run must `session/set_mode` to `auto-approve`. | `newonly` |
| Model select | **`session/set_model` is Method-not-found** (−32601, like `session/unstable_setSessionModel` on Gemini). The model is `session/set_config_option {sessionId, configId: 'model', value}` — answered `{configOptions}` with the new `currentValue`. | `controls` |
| `session/set_mode` | Answers `{}`, and echoes the new state as a `config_option_update`. | `controls` |
| Unknown method / stale load | `session/cancel_nothing` → −32601 `Method not found` (data.method). `session/load` of an unknown id → −32602 `Session not found: <id>`. | `controls` |
| `session/load` replay | Replays `session_info_update`, `user_message_chunk`, `agent_thought_chunk`, `tool_call`, `agent_message_chunk`, `usage_update`, then answers — with **NO trailing `available_commands_update`**. The shared mapper's replay marker never fires on Vibe; the runner's bounded replay-wait fallback (5s) is what ends the load. | `load` |
| Thought frames | Standard `agent_thought_chunk` with `messageId: "reasoning-…"` — mapped to reasoning text. | `main` |
| Tool frames | `tool_call {toolCallId: "effect-<uuid>", title: "bash: …", kind, status, rawInput {command, …}, _meta}` then `tool_call_update {status, content, rawOutput {stdout, stderr, output, truncated}, _meta}`. **The `toolCallId` is opaque** — the tool name is `_meta.tool_name` (`bash`, `effect_kind: 'shell'`). `vibeToolName` falls back to the id prefix, then the title's leading word. | `main` |
| Permissions | In `accept-edits`, the bash effect asked `session/request_permission` (options allow_always/allow_once/reject_once) with the pending `toolCall {toolCallId}` only. `auto-approve` does not ask. | `main` |
| Usage `_meta` shape | On the `session/prompt` result: a flat standard **`usage {totalTokens, inputTokens, outputTokens, cachedReadTokens?}`** — `cachedReadTokens` is optional (absent on the resumed turn). Also streamed live as `usage_update {used, size, _meta {…}}` (not rendered — the shared mapper's default case). | `main`, `load` |
| Session commands | `available_commands_update` arrives **inside the first prompt turn** (not on `session/new`). | `main` |

## Mock parity

`scripts/mock-vibe-acp.mjs` reproduces every one of these shapes (including the set_model
Method-not-found and the marker-less load replay), so `CEZ_DRY_RUN=1` and the runner tests exercise
the dialect the real 3.2.4 speaks.
