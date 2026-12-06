# Design Mode on a hosted cockpit — the picker delivered by the host

Brief: `.ai/specs/briefs/2026-11-28-hosted-design-mode.md`. Builds on `.ai/specs/2026-10-09-design-mode.md`.

**Status:** implemented in full (phases 1 and 2) in #2555, 2026-12-02. The Problem Statement
describes the code before that PR: `designModeEnabled` is now derived from `designPicker()`
(`server/capabilities.ts`). The "host contract fixture" test planned under Testing was not written
in that form; the picker is tested directly (`packages/web/src/routes/task-preview/design-picker.test.ts`).

## 📝 TLDR

People who run cezar **hosted** (`CEZ_REMOTE=1`) behind an ingress that already authenticates and
rewrites the task's app can see that app in the Preview tab, but cannot use Design Mode on it.
Today it is off by construction. This spec proposes an opt-in **host-picker mode**
(`CEZ_DESIGN_MODE=hosted`):

- the host's ingress injects cezar's picker into the app's HTML and serves the script from a new cockpit route,
- the Preview frames the app's public address directly,
- Design Mode becomes a pure `postMessage` switch: no mirror listener, no frame swap, no reload.

## 📝 Resolved assumptions (autonomous defaults)

| # | Question | Default | Rationale |
|---|---|---|---|
| Q1 | Should a hosted cockpit support opt-in Design Mode? | Owner-approved 2026-12-02 in PR #2555. Require both `CEZ_REMOTE=1` and `CEZ_DESIGN_MODE=hosted`, with the host supplying trusted parent origins. | Hosted Design Mode stays off by default. |
| Q2 | New env var or a new value of the existing one? | New value `hosted` of `CEZ_DESIGN_MODE`. | One switch for one feature. `docs/reference.md` currently says "there is no `=1`"; `hosted` is not `1`, and the doc line changes with it. |
| Q3 | Where do the picker's parent origins come from? | From the host: the route takes `parent` query parameters (1–4 http(s) origins). Cezar validates them and adds no configuration. The host contract requires `parent` to come from the host's own routing configuration (sandbox id plus configured domain), never from client-supplied headers. | Zero config: the ingress already knows every hostname the cockpit answers on (e.g. `cezar-<id>` and `4321-<id>`); cezar cannot discover them. In this mode the host is the trust root (it already decides what the browser sees). A cezar-side allowlist env was considered and rejected: it duplicates the host's knowledge as configuration. |
| Q4 | Restrict `upstream` to a host pattern? | No pattern. Validate it as an http(s) origin with no credentials and no path, and refuse the cockpit's own origins plus loopback and link-local hosts. | Nothing is proxied in this mode. The route only prints a script, so a pattern would be configuration with no protected asset. A loopback upstream is meaningless on a hosted cockpit, so it is refused rather than reported. |
| Q5 | Keep `POST /preview/design-proxy` on a hosted cockpit? | Do not call it. The route keeps answering 409 when the capability is not `mirror`. | No listener exists to open. Calling it would only add an API round trip before every load. |
| Q6 | What if the page never announces a picker? | After 5 s with the switch on and no `ready`, toast "Design Mode is not available on this page" and switch off. | An older host, a non-HTML page or a visitor without owner access otherwise leaves a dead toggle. |
| Q7 | Split into separate specs? | No: one spec with two independently shippable phases. Phase 1 is the host contract, Phase 2 the Preview. | The host-side work lives in another repository. Inside cezar, Phase 1 is useful on its own (hosts integrate against it), and Phase 2 is the only consumer of Phase 1. |

## 📝 Problem Statement

Design Mode (spec 2026-10-09) needs a script inside the framed page, because the page is
cross-origin to the cockpit. Locally a **mirror** listener on `127.0.0.1:<random>` re-serves the dev
server with the picker injected (`server/preview/design-proxy.ts`). On a hosted cockpit that port
reaches nobody, so `designModeEnabled` is `CEZ_DESIGN_MODE !== '0' && localHandoffEnabled(...)`
(`server/capabilities.ts:207`). The Preview's toggle is disabled with "Design Mode needs a local
cockpit" (`web/src/routes/task-preview/browser-view.tsx:212-216`).

Evidence it matters: Open Mercato runs cezar hosted in every sandbox, behind `sandbox-gateway`.
The gateway already does all of the following:

- owner authentication,
- `frame-ancestors` rewriting,
- HTML script injection (its own navigation bridge),
- WebSocket splicing for HMR.

It is the proxy Design Mode needs, minus the picker. Without that, a hosted user can look at the
app (`https://3000-<id>.apps.<zone>/…`) but has to describe elements in words.

## 📝 Proposed Solution

**Host-picker mode.** When `CEZ_REMOTE=1` and `CEZ_DESIGN_MODE=hosted`:

1. The host injects `<script src="/__cezar_design__/picker.js" data-cezar-design></script>` into
   owner-authenticated HTML of the app it fronts. It answers that path on the **app's own origin**,
   so a strict `script-src 'self'` allows it. The body comes from cezar's
   `GET /api/v1/preview/picker.js?upstream=<app origin>&parent=<cockpit origin>[&parent=…]`, which the
   host calls server-side.
2. The Preview frames the public address as typed, with no mirror. For an `http(s)` target, the
   origin it exchanges messages with (`mirror` in `browser-view.tsx`) **is the target's own origin**,
   and it is set whenever Design Mode is allowed, not only while the switch is on. The picker
   announces `ready` at page load, before any click.
3. The switch sends `set-active` / `set-marks` exactly as today. The picker, the note popup, the
   marks, Esc and ⌥D are unchanged.

**Alternatives considered:**

- **A fixed-port mirror exposed by the ingress.** Rejected: it is a second proxy behind one that
  already does the work. `DesignProxies` keys listeners per target, so one fixed port needs path or
  host multiplexing. The host also needs a new exposed port and access role.
- **SSH-forwarded loopback ports.** Rejected: the mirror port is random per open. That is not a
  product for a browser-only user.
- **Build nothing.** Rejected: the host already ships preview-only framing. This spec exists to add the picker.

Prior art: Vercel's Toolbar and Netlify's Drawer are injected by the hosting edge into preview
deployments, not by the app or its dev server. That is the same division of labour: the host
injects, the product owns the script and protocol. Neither runs a per-user mirror.

## 📝 Architecture

```mermaid
flowchart LR
  B[Browser: cockpit page<br/>cezar-id.apps] -- "iframe src = app URL" --> G[Host ingress<br/>existing, gains injection]
  G -- "HTML + script tag (new)" --> B
  G -- "GET /__cezar_design__/picker.js → GET /api/v1/preview/picker.js (new route)" --> C[cezar server]
  G -- "everything else (existing)" --> A[task's app]
  B <-- "postMessage cezar-design / cezar-design-host (existing protocol)" --> B
```

Takeaway: cezar gains one read-only route and one capability value. Proxying, auth and injection
live in the host, and the message protocol does not change.

| Area | Change |
|---|---|
| `server/capabilities.ts` | New `designPicker(env, bindHost): 'mirror' \| 'host' \| null`: `mirror` is today's local rule, `host` is `CEZ_REMOTE=1` + `CEZ_DESIGN_MODE=hosted`. `designModeEnabled` becomes true for `host` only in Phase 2, together with the Preview change, so no shipped client ever sees `designMode: true` without a host branch. |
| `contract/src/health.ts` | Additive optional `capabilities.designPicker?: 'mirror' \| 'host'`. `designMode` keeps its meaning: available or not. |
| `server/server.ts` `previewRoutes` | New `GET /preview/picker.js`. `POST /preview/design-proxy` answers 409 unless `designPicker === 'mirror'`. |
| `server/preview/picker-script.ts`, `location-reporter.ts` | The picker core already supports `parentOrigins` (`PickerConfig`, used by `artifactPickerScript`). The only change is the `pickerScript` wrapper signature and `locationReporterScript`, which takes one origin today and will post to each origin in a list. |
| `web/.../browser-view.tsx` | Host-picker branch: `designOrigin` accepts http(s) targets; `mirror = targetOrigin` without `openDesignProxy`; `ready` timeout; unavailable reasons. |
| Docs | AGENTS.md § Zero config (amend the 2026-10-17 exception), `.env.example`, `docs/reference.md` `CEZ_DESIGN_MODE`, `BACKWARD_COMPATIBILITY.md` (new route, new capability field). |

Current consumers: the web Preview is the only consumer of `designMode`, and it ships with the
server. Mobile and desktop do not render Design Mode. Because `designMode` turns true on a
hosted cockpit only in the same change as the Preview's host branch (Phase 2, step 7), no shipped
client sees `designMode: true` without knowing `designPicker`. The one exception is a stale
cached bundle; there the mirror route answers 409 and the toggle toasts.

## 📝 API Contracts

`GET /api/v1/preview/picker.js` (single-mount, like `POST /preview/design-proxy`)

- Query: `upstream` is one http(s) origin (scheme + host[:port]; no path, query, credentials or
  fragment). `parent` is 1–4 http(s) origins, repeated parameter.
- `200 application/javascript; charset=utf-8`, `cache-control: no-store`,
  `x-content-type-options: nosniff`. The body is `pickerScript({ parentOrigins, upstreamOrigin })`
  plus the location reporter for the same list.
- `400 {error}` for any of:
  - an invalid origin,
  - more than 4 `parent` values,
  - a loopback or link-local `upstream`,
  - an `upstream` equal to one of the `parent` origins or to the request's own `Host`. Cezar is
    never pointed at itself, the 2026-10-09 rule.
- `409 {error}` when `designPicker !== 'host'`.
- No body, no state, no secrets. GET, so the request-origin guard on mutations does not apply. It
  needs no session: on a hosted cockpit the ingress owns authentication, the same as for every other route.

`GET /api/v1/health`: additive `capabilities.designPicker?: 'mirror' | 'host'`. It is absent when
`designMode` is false, and optional so an older server still parses.

## 📝 UI/UX

- **Toggle.** In host-picker mode it is offered for `http(s)` targets that are not loopback. A
  loopback target on a hosted cockpit keeps today's tunnel screen; the toggle is disabled there with
  "Design Mode needs the app's public address on this cockpit". The toggle still starts OFF each time
  the Preview opens (the owner decision of 2026-10-17 stands).
- **Switching on or off.** Nothing reloads. The frame keeps its document and app state; only
  `set-active` is sent. This is better than local mode, which reloads through the mirror.
- **Picker readiness.** In host-picker mode `ready` usually arrives at page load, before the switch
  goes on. It is recorded per document: the existing `pickerReady`, reset on every `frameKey`
  change. Switching on with `pickerReady` already true sends `set-active` at once. Switching on
  without it starts a 5 s timer, which a later `ready` clears (`ready` → `set-active`). When the
  timer runs out, the toast "Design Mode is not available on this page" appears and the switch goes
  off. After every navigation the new document's `ready` re-sends `set-active` and `set-marks`, as today.
- **Message acceptance.** In host-picker mode, while the switch is off, the cockpit accepts only
  `ready` and `location` from the frame. Picks, mark clicks and rects count only while it is on. A
  third-party site typed into the bar therefore cannot inject notes while the user is just browsing.
- **Address bar.** The location reporter now runs inside directly framed hosted pages, so the bar
  follows in-page moves there too (spec 2026-10-09 §7d).
- No visual change to the toolbar. This spec adds no new screens, so it has no mockups.

## 📝 Edge Cases & Failure Scenarios

| Case | Behaviour |
|---|---|
| Host does not inject (older host, setting off) | No `ready` → the 5 s toast; Preview itself unaffected. |
| Cockpit restarted, page still open | Picker keeps running; messages resume after the restart, and the next `ready` re-syncs marks. |
| Cockpit opened on a hostname missing from `parent` | Picker posts to every listed origin; the browser drops mismatches silently → no `ready` → toast. The host's job is to list every hostname. |
| App sends a strict CSP | Script is same-origin (`'self'`) via the host path; a `script-src` without `'self'` blocks it → toast. Documented host requirement. |
| Hostile app page posts fake `cezar-design` messages | It is the framed window itself, so `event.source` matches. It can forge picks about its own page, which is the same trust level as locally (spec 2026-10-09 §4). |
| A different page frames the app and drives the picker | The picker obeys only `parentOrigins` and only `window.parent`, and the host's `frame-ancestors` limits who can frame. |
| `picker.js` route abused to mint scripts with arbitrary parents | It prints a static script. The browser runs it only if a host serves it into a page, and the host chooses the parents. No escalation inside cezar. |
| Picker loaded on a page viewed through a share link | Host requirement: inject for owner-authenticated responses only. If it did inject anyway, the picker idles without a matching parent. |

## 📝 Risks & Impact Review

- **Product direction:** the owner approved the opt-in hosted exception in Q1. The host becomes the
  trust root for the picker's allowed parent origins, and hosted Design Mode stays off by default.
- **New public surface:** one GET route and one optional health field, both additive per
  `BACKWARD_COMPATIBILITY.md` §2. Removing them later would be breaking, so add them to the protected list.
- **Contract with hosts:** the path `/__cezar_design__/picker.js`, the tag attribute
  `data-cezar-design`, and the query shape become an integration contract. Document them in
  `docs/reference.md` beside `CEZ_DESIGN_MODE`.
- **Rollback:** unset `CEZ_DESIGN_MODE`. The capability goes false, the route answers 409, and any
  still-injected picker idles because nobody sends `set-active`. The host should also stop injecting
  the tag; until it does, the browser sees a failed script load on owner pages, with no effect on the app.

## 📋 Phasing

- **Phase 1 — host contract.** Server capability value, picker route and a list-aware location
  reporter. Health reports `designPicker: 'host'`, but `designMode` stays false on a hosted
  cockpit, so the shipped Preview keeps its disabled toggle and nothing toasts. Hosts can integrate
  against the route.
- **Phase 2 — Preview.** Host-picker branch, readiness timer and message gating. In the same change
  `designModeEnabled` turns true for `host`, together with the docs. Design Mode works end to end
  with a conforming host.

## 📋 Implementation Plan

**Phase 1 — host contract**

1. `capabilities.ts`: `designPicker()`, plus `capabilities.designPicker` in the health contract.
   `designModeEnabled` is still local-only. Tests: the `CEZ_REMOTE` × `CEZ_DESIGN_MODE` matrix
   (`unset`, `0`, `hosted`, `1`); `hosted` without `CEZ_REMOTE=1` is treated as unset; hosted
   `designMode` stays false.
2. `locationReporterScript` takes a list and `pickerScript` passes `parentOrigins`. The local mirror
   passes a one-element list. Tests: the reporter posts to each origin; existing mirror tests unchanged.
3. `server.ts`: `GET /preview/picker.js` with zod query validation (contract in
   `contract/src/preview.ts`). The mirror route answers 409 outside `mirror`. Tests: the 200 body
   carries the config; 400 for each invalid input (self-mirror, loopback or link-local upstream, a
   bad origin, more than 4 parents); 409 off-mode; `no-store` and `nosniff` headers. Also add a
   **host contract fixture test**: the script fetched for a fixed query, run in jsdom inside a
   framed document, announces `ready` to the listed parent and obeys `set-active` from it only.
4. Docs: `docs/reference.md` gets a host-contract section covering the path, the tag attribute,
   the query shape, owner-only injection and statically derived `parent` values.
   `BACKWARD_COMPATIBILITY.md` §2 gets the new route and the health field.

**Phase 2 — Preview**

5. `browser-view.tsx`: when `designPicker === 'host'`, `designOrigin` accepts http(s) targets that
   are not loopback; `mirror = targetOrigin` whenever Design Mode is allowed; skip
   `openDesignProxy`; `awaitingProxy` is never true. Tests in `browser-view-hosted.test.tsx`: the
   toggle is enabled for an `https://` target; `set-active` is posted to the target origin after
   `ready`; the frame `src` is unchanged by toggling; the loopback target keeps the tunnel screen
   and the disabled reason.
6. Readiness and gating: switching on with `pickerReady` sends `set-active` at once; without it,
   a 5 s timer runs, which `ready` or switch-off clears, and on expiry a toast appears and the
   switch goes off. While the switch is off, only `ready` and `location` are accepted. Tests use
   fake timers and forged messages.
7. `designModeEnabled` turns true for `host`. Add the `CEZ_DESIGN_MODE=hosted` doc and
   `.env.example` entry, and amend AGENTS.md § Zero config (after ratification). Copy for the
   host-picker unavailable reasons. Regression in `browser-view-design.test.tsx`: the local mirror
   flow is unchanged.

Validation gate per step: `npm run typecheck`, `npm test`, `npm run test:unit`.
