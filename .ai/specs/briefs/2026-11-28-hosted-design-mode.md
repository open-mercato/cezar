# Design Mode on a hosted cockpit, with the picker delivered by the host's ingress

- Date: 2026-11-28
- Category: feature
- Priority signal: medium — hosted sandboxes (Open Mercato) can preview the task's app but cannot point at an element of it
- Risk signal: medium — it reverses the owner decision "Design Mode is always off on a hosted cockpit" and adds a cockpit route a host calls
- Routing: om-auto-write-spec "Design Mode in hosted mode (host-provided picker) — brief: .ai/specs/briefs/2026-11-28-hosted-design-mode.md"

## Problem

On a hosted cockpit (`CEZ_REMOTE=1`) the Preview tab can frame the task's app at its public
address, e.g. `https://3000-<sandbox>.apps.<zone>/start`, but Design Mode is off by construction.
Its mirror listens on `127.0.0.1:<random>`, which the viewer's browser cannot reach and no
ingress can route. Open Mercato sandboxes run Cezar hosted behind `sandbox-gateway`, which already:

- authenticates the owner,
- rewrites `frame-ancestors`,
- injects its own script into the app's HTML,
- splices WebSockets (HMR).

The gateway is therefore already the proxy Design Mode needs. Only the picker is missing.

## Agreed direction

On a hosted cockpit that opts in, the **host's ingress does the mirror's job**:

- it injects `<script src="/__cezar_design__/picker.js" data-cezar-design>` into the app's HTML,
- it answers that path on the app's own origin with a script Cezar generates.

Cezar opens no listener. The Preview frames the public address directly. Toggling Design Mode
sends `set-active` to that frame; it does not switch the frame to a mirror. The picker source and the
`postMessage` protocol stay entirely in Cezar.

Rejected:
- **A Cezar mirror on a fixed, ingress-exposed port.** It is a second proxy behind one that already
  does the same work. It needs one listener per target on a fixed port, a new exposed port and a new access role.
- **Forwarding `localhost` ports over SSH.** The random mirror port changes per open; it is not a
  product for a browser-only user.
- **Build nothing (preview only, no Design Mode).** Acceptable as stage 1 on the host side, but the
  user asked for Design Mode in sandboxes.

## Resolved unknowns

| Question | Answer (from the conversation) |
|----------|--------------------------------|
| Who injects the picker on a hosted cockpit? | The host's ingress (Open Mercato's `sandbox-gateway`), on owner-authenticated HTML responses of app ports only; never for share-link or password visitors. |
| Does the frame switch to another origin when Design Mode turns on? | No. The frame stays on the public app address; toggling only sends `set-active`/`set-marks`. No reload, so app state survives. |
| Is `POST /preview/design-proxy` used on a hosted cockpit? | No. In host-picker mode the Preview treats the target origin as the "mirror" origin itself. |
| Where does the picker script come from? | A cockpit route that returns `pickerScript(...)` for a given upstream origin and parent origins; the host fetches it server-side and serves it at `/__cezar_design__/picker.js` on the app origin, so the app's `script-src 'self'` allows it. |
| Which parent origins does the picker obey? | A list (the cockpit is reachable under several hostnames: `cezar-<id>` and `4321-<id>`). `PickerConfig.parentOrigins` already exists for artifacts. The host passes the list it knows; Cezar validates it as http(s) origins. |
| How is it switched on? | A deliberate opt-in env value on the hosted cockpit, e.g. `CEZ_DESIGN_MODE=hosted`. Unset keeps today's behaviour (off on hosted). The user's toggle still starts OFF each time. |
| What if the page has no picker (an older host, non-HTML, a page visited without owner access)? | The cockpit times out waiting for `ready` and says Design Mode is not available on this page, switching it off. |
| Which repo owns what? | This spec covers Cezar only. The gateway side (frame-ancestors for the cockpit origin, tag injection, path forwarding) lives in Open Mercato's sandbox repo. |

## Non-goals

- Changing the local cockpit's mirror (`design-proxy.ts`) or the picker's behaviour (hover, click, marks, Esc, ⌥D).
- Implementing the host side (sandbox-gateway) in this repo.
- Mapping `localhost:N` to a public address on a hosted cockpit. A possible follow-up, not this spec.
- Making Design Mode default-on on hosted cockpits.

## Affected areas (if known)

- `packages/cezar/src/server/capabilities.ts` — `designModeEnabled` (today `CEZ_DESIGN_MODE !== '0' && localHandoffEnabled`)
- `packages/cezar/src/server/server.ts` — `previewRoutes` (`POST /preview/design-proxy`)
- `packages/cezar/src/server/preview/picker-script.ts`, `location-reporter.ts` — `parentOrigins`
- `packages/contract/src/preview.ts`, `health.ts` — capability shape and the new route's contract
- `packages/web/src/routes/task-preview/browser-view.tsx` and `browser-view-hosted.test.tsx`
- `AGENTS.md` § Zero config (owner exception 2026-10-17), `.env.example`, `docs/reference.md` (`CEZ_DESIGN_MODE`)
