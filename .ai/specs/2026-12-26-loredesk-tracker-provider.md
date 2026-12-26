# Loredesk as an issue-tracker provider

Extends: .ai/specs/2026-09-18-jira-linear-tracker-browsing.md
Extends: .ai/specs/2026-09-19-project-tracker-connections.md

Companion: `.ai/specs/2026-12-26-loredesk-plan-execution.md` builds on this provider. It covers running ready tasks
automatically and writing `done` back when a PR merges.

## 📝 TLDR

Teams that plan work in [Loredesk](https://github.com/loredesk/loredesk) (epic → story → task, `depends_on`, a ready
queue, versioned knowledge) cannot see that plan from cezar today. **Proposed:** Loredesk becomes a third compiled-in
tracker provider beside Jira and Linear. With it, cezar can:
- connect a desk per project;
- browse and search a desk project's tasks;
- launch a workflow from one of those tasks;
- give the run the same mediated comment/transition access as Jira and Linear runs.

This spec makes no unattended writes. Those belong to the companion spec.

## 📝 Problem Statement

- Cezar has no hierarchy and no ordering between tasks. A goal is a flat list of `taskRefs`, per
  `2026-12-17-goal-checklist-removal.md`.
- Loredesk 0.3.0 has both, plus a headless REST/SSE API. This was verified live on 2026-12-19 with
  `loredesk@0.3.0 --headless --auth token`. The checks covered:
  - creating a project, epic, story and two tasks with a dependency;
  - `ready:false` on the dependent task until its dependency was `done`;
  - `task.done` followed by `task.ready` on `GET /events/stream`.
- The tracker seam (`docs/adding-issue-tracker.md`) is already the place for "plan lives elsewhere, execution lives in
  cezar". Loredesk fits it with one adapter and no new route family.

## Resolved assumptions (autonomous defaults)

| # | Question | Applied default | Why | Confirm? |
|---|----------|-----------------|-----|----------|
| Q1 | Should the whole integration ship as one spec? | **No: two specs.** This one is the provider (browse and mediated access). The companion is plan execution (the ready automation, claim/lease and done-on-merge). Agent access to Loredesk *knowledge* through MCP is a non-goal of both, because Settings → Agent config can already add the Loredesk MCP server. | Each capability works without the others, and only the companion adds unattended writes. | reversible |
| Q2 | The default local desk is `http://127.0.0.1:4747`, but every tracker URL in the contract must be HTTPS. | Allow `http:` **only** for a loopback origin (`127.0.0.0/8`, `localhost`, `[::1]`) and only for `kind: 'loredesk'`. Every other origin must be HTTPS. | Without this, the zero-setup local desk cannot connect. Loopback traffic never leaves the host. | ⚠ NEEDS HUMAN CONFIRMATION (widens a validated URL rule) |
| Q3 | Which identity does cezar use on the desk? | A dedicated agent actor token, issued by `loredesk connect agent:cezar --url <desk>` and pasted into Settings. Cezar never asks for or stores `LOREDESK_ADMIN_TOKEN`. | Least privilege, and Loredesk path-prefix ACL can bound what cezar sees. | reversible |
| Q4 | Item URL for a desk running `--headless`, which has no web UI | `<origin>/api/v1/concepts/<id>`. The tracker view links it as "Open in desk API". When `/health` reports the UI, the link uses the desk's task page instead. | The contract requires a URL. A resolvable API URL is honest, while a dead UI link is not. | reversible |

## 📝 Proposed Solution

Implement `TrackerProvider` (`packages/cezar/src/server/tracker/types.ts`) for `loredesk`, following every step of
`docs/adding-issue-tracker.md`. The generic routes, Settings, browsing UI, composer and `cez tracker` stay unchanged.
They become exhaustive over the new `TrackerKind`.

| Seam concept | Loredesk mapping |
|---|---|
| Credentials | `{ kind: 'loredesk', origin, token }`: origin is HTTPS or loopback HTTP (Q2), with no path, query or userinfo |
| Source (`source.id`) | The desk's opaque `desk_id` from `GET /api/v1/health`, which stays stable when the database file moves |
| Candidates / scope (`externalId`) | `GET /api/v1/projects` returns ids `projects/<slug>` |
| Item | `id` is `tasks/t-…`; `status` is the task state (`open`, `claimed`, `blocked`, `done`, `cancelled`); `labels` are the tags plus a synthetic `kind:<kind>`; `body` is Markdown |
| List, active filter | `GET /api/v1/tasks?project=…`, paginated. "Active" means a state other than `done` or `cancelled` |
| Search | `GET /api/v1/search?q=…&type=Task`; each hit is re-checked against `task.project` before it is returned |
| `context(id)` | `GET /concepts/{id}` plus the task's `task.commented` events, bounded through `boundedContext` |
| `act` comment | `PATCH /tasks/{id} {comment}` |
| `act` transition | Read the task, refuse a stale `expectedStatusId`, then `PATCH /tasks/{id} {state}`. `done` always carries a `result` (Loredesk requires one), set to `Completed in cezar run <id8>` |

**Alternatives that lost:**
- **A Loredesk MCP server alone.** Agents could plan and claim by themselves, but cezar would not launch, budget or
  review that work.
- **Mirroring desk tasks into cezar goals.** This means two sources of truth and a sync job, which the tracker seam
  rules out explicitly ("background synchronization are separate design changes").
- **A sidecar that cezar spawns.** It is a daemon to manage. The user runs the desk, or points cezar at a remote one.

## 📝 Delta

### Capability: tracker-providers

**ADDED — Loredesk connection.**
- WHEN a user saves Loredesk credentials for a project, THEN cezar verifies them with `GET /api/v1/health` and
  `GET /api/v1/projects`. A desk older than 0.3.0 is refused with a readable reason. The credentials are stored only as
  an encrypted `TrackerConnections` record and never enter `process.env` or an agent environment.
- WHEN no Loredesk connection exists, THEN cezar makes no request to any desk (on boot, health, the project list or
  dry-run).

**ADDED — Browsing and launch.**
- WHEN a project is associated with a desk project `projects/<slug>`, THEN the tracker view lists and searches that
  project's tasks with state, tags and `kind:<kind>`. Launching a task uses the existing composer handoff
  (`tracker ticket [tasks/t-…]`).

**ADDED — Mediated access.**
- WHEN a run started from a desk task calls `cez tracker read|comment|transition`, THEN the calls go through `context`
  and `act` with the existing operation ledger semantics (`completed` / `rejected` / `unknown`).

**MODIFIED — Tracker URL validation.**
- Every source and item URL used to be HTTPS-only. Loopback `http:` is now accepted for `kind: 'loredesk'` only.
- Frozen by: the existing `contract.test.ts` HTTPS cases for Jira and Linear, which must keep rejecting `http:`.

## 📝 Architecture

- **Primary module:** `packages/cezar/src/server/tracker/loredesk.ts` (new). It uses `transport.ts` for deadlines,
  response caps, cooldown on 429 and no redirects.
- **Contract (`packages/contract/src/tracker.ts`):**
  - `trackerKindSchema` gains `'loredesk'`.
  - The credential and connection-input unions gain a Loredesk member.
  - The loopback-HTTP rule lives in one helper used for both the origin and the URLs.
- **Outside the contract:** `packages/cezar/src/webhooks/source.ts` widens its `automationTracker.provider` enum.
- **Exhaustive tables to extend:**
  - `connection-env.ts` (record and fingerprint)
  - the `createTrackerService` factory
  - the `dry-run.ts` fixtures and `dry-run.test.ts`
  - `TRACKER_PROVIDERS` in `packages/web/src/lib/tracker-providers.ts`
  - the Settings credential fields
- **Remote mode:** a cockpit with `CEZ_REMOTE=1` resolves "loopback" on its own host, which is the cockpit's own trust
  boundary.
- **Not touched:** GitHub forge behaviour; the Jira and Linear adapters (only their exhaustive switches change); goals;
  dispatch; automations, which the companion spec covers.

## 📝 Data Model

The credential record gains the Loredesk member `{ kind:'loredesk', origin, token }`. Nothing else changes: no new
state file and no migration.

## 📝 API Contracts

No new cezar route. The existing `/tracker/*` family and `cez tracker` widen through the contract enums.
`contract-parity*.test.ts` and `typed-bodies.test.ts` cover the new union members.

The Loredesk calls cezar makes (0.3.0, `Authorization: Bearer`):
- reads: `GET /health`, `/projects`, `/tasks`, `/search`, `/concepts/{id}`, `/events`;
- writes, only through mediated `act`: `PATCH /tasks/{id}`.

Every response is zod-validated at the boundary.

## 📝 UI/UX

- **Settings → Issue tracker:**
  - the provider picker gains **Loredesk** with two fields, *Desk URL* and *Agent token*;
  - the token field is write-only and is cleared on save, error, cancel and project change;
  - the hint reads: `loredesk connect agent:cezar --url <desk URL>`.
- **Tracker view:**
  - the scope term is "Project";
  - labels show the tags and `kind:<kind>`, and the status shows the task state;
  - the link reads "Open in desk" (Q4).
- **Mockups:** skipped. The run was started with `--no-mockup`, and the changes are rows inside screens that already
  exist. Implementation must capture before/after design sheets for the Settings section.

## 📝 Edge Cases & Failure Scenarios

| Scenario | Behaviour |
|---|---|
| Desk down or unreachable | Views return `{ available: false, reason }`; other providers and projects are unaffected |
| Token rotated or actor deleted | The connection test and reads return 401, and the connection shows unavailable |
| ACL hides a task from `agent:cezar` | The task is never listed, which is not an error. A direct lookup returns not-found |
| Desk replaced (`desk_id` changed) | The association no longer matches its source, so reads refuse, as when a Jira site changes |
| Transition to `done` on a task that is not claimed | Loredesk returns `INVALID_TRANSITION`. The ledger records `rejected` and the agent sees the message |

## 📝 Risks & Impact Review

- **Contract widening (Q2):** this is a deliberate, one-kind exception to HTTPS-only, kept in one helper and pinned by
  tests.
- **Version coupling:** the adapter targets `/api/v1` of 0.3.0 and refuses older desks at connection time.
- **Rollback:** dropping the enum value is enough. Associations of an unknown kind already degrade to "not connected",
  and vault records left behind are inert.

## 📋 Phasing

1. **Browse:** connection, discovery, list, search, detail and dry-run fixtures.
2. **Mediated task access:** `context` and `act`.

## 📋 Implementation Plan

### Phase 1 — Browse

1.1 Add `'loredesk'` to `trackerKindSchema` and the credential/connection-input unions, together with the loopback-HTTP
    helper. Extend `contract.test.ts`; the frozen Jira and Linear HTTPS rejections must stay green.
1.2 Add `loredesk.ts` with `listCandidates`, `resolveAssociation`, `listIssues`, `searchItems` and `getItem`. Tests use
    schema-valid fixtures captured from 0.3.0 and cover pagination past page one, a cross-project lookup being refused,
    and the unavailable, empty and not-found cases.
1.3 Wire up `connection-env.ts`, `createTrackerService`, `dry-run.ts` and `dry-run.test.ts`, plus
    `project-isolation.test.ts` fixtures.
1.4 Add the `TRACKER_PROVIDERS` entry and the Settings fields, with `tracker-section.test.tsx` and before/after design
    sheets.
1.5 Update the docs: `docs/issue-trackers.md`, the README and the docs-site tracker page.

### Phase 2 — Mediated task access

2.1 Add `context(id)` with a scope check and bounded comment pages, plus tests.
2.2 Add the `act` comment and transition: re-read, then the `expectedStatusId` check, then `beforeWrite`, then exactly
    one write. Test the split between rejected and unknown.
2.3 Archive step: once both phases land, move this spec to `.ai/specs/implemented/`.
