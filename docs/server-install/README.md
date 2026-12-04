# Remote access — host cezar on a server

By default the cezar cockpit runs on `localhost`. To reach it from another
machine — a shared team box, a VPS, your phone — put an **authenticated public
front** in front of it. cezar ships an interactive, dependency-free installer
that does exactly that, modularized by **platform strategy**.

The wizard never escalates silently: **every privileged command is printed and
verified**, and you choose to run it via `sudo` or paste it into a root shell
yourself. It's idempotent and resumable, and it ends with a real
**authenticated end-to-end check** — so "complete" means the cockpit actually
works behind its login.

```bash
npx cezar-run server-install   --platform <id>   # install
npx cezar-run server-deploy    --platform <id>   # redeploy a new version (reload the service)
npx cezar-run server-uninstall --platform <id>   # reverse it
```

## Available providers

| Provider | `--platform` | Public front | Identity | Autostart | Guide |
|----------|--------------|--------------|----------|-----------|-------|
| **Ubuntu / Debian VPS** | `ubuntu-vps` | nginx + Let's Encrypt (HTTPS) | HTTP Basic-Auth (htpasswd) | systemd | [Step-by-step →](./ubuntu-vps.md) |
| **macOS + ngrok** | `macosx-ngrok` | ngrok tunnel (HTTPS) | ngrok `--basic-auth` | launchd | [Step-by-step →](./macosx-ngrok.md) |

From a phone, add the cockpit to your home screen to open it like an app. See
[Run Cezar on a server](../site/content/docs/03-features/settings-and-projects/remote.mdx).

Same engine, different steps — each strategy is a small registry entry, so new
platforms slot in without touching the engine.

> **Several domains on one box?** `ubuntu-vps` can host multiple independent
> cockpits — add `--domain <host>` to install/deploy/uninstall a separate
> instance (its own port, nginx site, login and service). A new `--domain` never
> resumes the first install. See
> [Hosting several cockpits on one box](./ubuntu-vps.md#hosting-several-cockpits-on-one-box-multiple-domains).

## How it works (all providers)

1. **Dependencies** — detect the agent CLIs (`claude`/`codex`/`opencode`),
   `gh`, `git`; offer to install what's missing. (Tools in `~/.local/bin` / nvm
   are found via your login-shell PATH.)
2. **Public front** — stand up the reverse proxy / tunnel that terminates
   TLS and challenges every request for a login.
3. **Identity** — a username + password (type your own or auto-generate a
   strong one). cezar stores only a hash; the app stays bound to loopback.
4. **Autostart** — a service (systemd / launchd) that starts cezar now and
   keeps it up across reboots.
5. **Verify** — confirm an anonymous request is challenged **and** an
   authenticated one reaches cezar.

## One unit, every project

The autostart service runs cezar as one unix user, and a cockpit serves that
user's **whole workspace** (`~/.cezar/config.json`), not only the repo you
installed from. Hosting several repos therefore no longer needs one unit per
repo: install once, then add the rest — **Settings → Projects** in the cockpit,
or straight from an ssh session:

```bash
cezar projects                     # what this host serves
cezar projects add /srv/other-repo # register another checkout
cezar projects remove other-repo   # registry entry only — the checkout stays
```

The CLI edits the registry file directly, so it works whether or not the
service is running; the cockpit picks the change up on the next page load.

Need **disjoint** project sets on one box — one cockpit per customer, say? Give
each instance its own home with `CEZ_HOME` (an `Environment=CEZ_HOME=/srv/cezar-homes/shop`
line in its systemd unit / launchd plist). Each home carries its own registry,
global config and server state, so instances share nothing — and `--domain`
already gives them separate ports, nginx sites and logins.

## Redeploying a new version

`npx cezar-run server-deploy --platform <id>` is the standardized, per-strategy way to
roll out a new cezar: it restarts the service and re-verifies. See each guide's
**Updating / redeploying** section for the checkout-vs-npx details.

To test an unreleased build on a server, pin a preview version
(see [Preview builds](../publishing.md)) — for example roll a box to a PR's
exact snapshot with `npx cezar-run@<version> server-deploy --platform <id>`,
or track a branch with `npx cezar-run@develop server-deploy --platform <id>`.

---

Guides: **[Ubuntu / Debian VPS](./ubuntu-vps.md)** · **[macOS + ngrok](./macosx-ngrok.md)**

## Review approvals through an authenticated proxy

The desktop sidecar and encrypted phone relay verify review approval on their own.
For a hosted HTTP cockpit, the proxy can attest the caller's existing sign-in, including a
phone using that hosted cockpit. Set `CEZ_REVIEW_INGRESS_SECRET` on the cockpit service to a
random 32-byte value encoded as lowercase hex. Keep the upstream private. Configure the
trusted ingress to discard any incoming `X-Cezar-Ingress-Review` and set that header to the
same secret only after it has authenticated the current request. Never return the value to
a browser. Restrict it to the workspace manager and goal `review-receipts` POST routes.

With nginx, apply the header on the authenticated proxy location for those routes using
`proxy_set_header X-Cezar-Ingress-Review "<private secret>";`. Keep that file readable only by
the nginx operator. With a tunnel or external proxy, apply the equivalent header transform
after its auth policy. Deployments that forward requests without a verified assertion can
read the card and its receipts. [nginx header directives](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header), [ngrok request header actions](https://ngrok.com/docs/gateway/traffic-policy/actions/add-headers).
