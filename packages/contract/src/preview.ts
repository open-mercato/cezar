import { z } from 'zod';

/**
 * `POST /api/v1/preview/design-proxy` — Design Mode for the task's Preview tab (spec
 * `.ai/specs/2026-10-09-design-mode.md`).
 *
 * A framed dev server is cross-origin to the cockpit, so the cockpit cannot see which element
 * the user points at. The server answers with a second loopback origin that re-serves the same
 * app with a small picker script injected; the Preview tab frames THAT, and the picker
 * reports the clicked element back over `postMessage`.
 *
 * `target` is an ORIGIN, never a page: the proxy mirrors a whole dev server, and the tab
 * appends the path itself. `parentOrigin` is the cockpit's own origin — the one window the
 * picker will talk to and listen to. Both must be loopback; the route refuses anything else.
 */
export const designProxyRequestSchema = z.object({
  target: z.string().min(1).max(2048),
  parentOrigin: z.string().min(1).max(512),
});
export type DesignProxyRequest = z.infer<typeof designProxyRequestSchema>;

/** `origin` has no trailing slash and no path, so `origin + pathname` is a loadable address. */
export const designProxyResponseSchema = z.object({
  origin: z.string(),
});
export type DesignProxyResponse = z.infer<typeof designProxyResponseSchema>;

/**
 * One http(s) origin in canonical form: lowercase scheme and host[:port], with no path, query,
 * fragment or credentials. A regex, not `new URL`: this package has no DOM or Node lib.
 */
const originString = z
  .string()
  .max(512)
  .regex(
    /^https?:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::[1-9][0-9]{0,4})?$/,
    'must be an http(s) origin without a path',
  );

/**
 * `GET /api/v1/preview/picker.js` — the Design Mode picker for a hosted cockpit (spec
 * `.ai/specs/2026-11-28-hosted-design-mode.md`). The host's ingress calls it server-side and serves
 * the body on the app's own origin. `upstream` is the app's public origin; `parent` repeats, 1–4
 * cockpit origins the picker will talk to and obey. A single `parent` arrives as a string.
 */
export const pickerScriptQuerySchema = z.object({
  upstream: originString,
  parent: z.preprocess((v) => (typeof v === 'string' ? [v] : v), z.array(originString).min(1).max(4)),
});
export type PickerScriptQuery = z.infer<typeof pickerScriptQuerySchema>;

/**
 * `POST /api/v1/preview/heartbeat` — the task Preview tab is showing `url`, a loopback `http://`
 * address. The idle process stop spares the server on that port of task `runId` while heartbeats
 * keep arriving (PR #2657 review, finding 2); without `runId` (an older cockpit) it spares that port
 * for every task. Fire-and-forget: the answer carries nothing.
 */
export const previewHeartbeatRequestSchema = z.object({
  url: z.string().min(1).max(2048),
  runId: z.string().min(1).max(128).optional(),
});
export type PreviewHeartbeatRequest = z.infer<typeof previewHeartbeatRequestSchema>;

export const previewHeartbeatResponseSchema = z.object({
  ok: z.literal(true),
});
export type PreviewHeartbeatResponse = z.infer<typeof previewHeartbeatResponseSchema>;
