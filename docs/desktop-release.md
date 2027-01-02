# Releasing the desktop app

CI builds and code-signs the installers into a **draft** release. You sign the updater payloads and
publish, from your own machine. GitHub holds one secret for this, a 1Password integration key
behind an environment that the `open-mercato/deploy-admins` team approves, and never the updater key.

## Every release

1. Bump the version in `packages/desktop/package.json`, `packages/desktop/src-tauri/Cargo.toml` and
   `packages/desktop/src-tauri/tauri.conf.json`, and merge it.
2. Push the tag `desktop-v<version>` on that commit, or run **Actions → Desktop release** from `main`.
3. Approve the `desktop-release` deployment, after checking that the run's commit is on `main`.
4. When the run is green, on a machine with `gh` and `op` signed in and `main` checked out:

   ```sh
   node scripts/desktop-sign-release.mjs <version> --dry-run   # verifies the draft, changes nothing
   node scripts/desktop-sign-release.mjs <version>
   ```

5. Approve the `desktop-release` deployment of **Desktop Homebrew tap**, which publishing started.

The script downloads the draft and checks that every file was built by `desktop-release.yml` from a
commit on `main` (GitHub attestations). It then signs the updater payloads, checks each signature
against the public key installed apps trust, uploads the `.sig` files and `desktop-latest.json`,
publishes the release and moves `desktop-latest`. It stops at the first missing or changed file, and
it is safe to run again: a draft is signed afresh, a published release only gets `desktop-latest`
finished.

## 1Password

Two vaults. The split is the point: what is in `cezar-release` is copied to the 1Password Environments CI
reads ([Credential Broker](#credential-broker)), and the updater key must never be there.

**`cezar-release`**, the originals of what CI uses:

| Reference | Value |
| --- | --- |
| `op://cezar-release/apple-developer-id/certificate` | Developer ID Application `.p12`, base64 |
| `op://cezar-release/apple-developer-id/certificate-password` | its password |
| `op://cezar-release/apple-developer-id/signing-identity` | `Developer ID Application: …` |
| `op://cezar-release/apple-notarization/apple-id` | Apple ID email |
| `op://cezar-release/apple-notarization/password` | app-specific password |
| `op://cezar-release/apple-notarization/team-id` | Apple team ID (also used by the iOS release) |
| `op://cezar-release/app-store-connect/private-key` | the whole `.p8`, BEGIN and END lines included |
| `op://cezar-release/app-store-connect/key-id` | its key ID |
| `op://cezar-release/app-store-connect/issuer-id` | the issuer ID |
| `op://cezar-release/signpath/api-token` | SignPath API token |
| `op://cezar-release/signpath/organization-id` | SignPath organization ID |
| `op://cezar-release/telemetry/service` | `CEZ_TELEMETRY_SERVICE`, compiled into the app |
| `op://cezar-release/release-app/client-id` | the release GitHub App's Client ID (`Iv23…`) |
| `op://cezar-release/release-app/private-key` | the release GitHub App's `.pem` |

**`cezar-updater`**, read only by you:

| Reference | Value |
| --- | --- |
| `op://cezar-updater/tauri-updater/private-key` | the new updater key (contents of the key file) |
| `op://cezar-updater/tauri-updater/password` | its password |
| `op://cezar-updater/tauri-updater-old/private-key` | the key apps up to 0.1.18 trust (it has no password); delete it after the bridge release below |

## One-time setup

1. **Vaults.** Create both vaults and fill in the items above. Rotate a credential that was ever a
   repository secret instead of copying it.
2. **1Password Environment.** Create `cezar-desktop-release` and fill it with the secrets listed under
   [Credential Broker](#credential-broker).
3. **Environment.** GitHub → Settings → Environments → `desktop-release`:
   - Required reviewers: the `open-mercato/deploy-admins` team, never individual people. With
     "Prevent self-review" on, another member of the team has to approve a release you start. Turn "Allow administrators to bypass" off.
   - Deployment branches and tags → Selected: branch `main`, tags `desktop-v*` and `mobile-v*` (the
     iOS release uses the same environment).
   - Environment secret `OP_INTEGRATION_KEY` and the variables `OP_WORKLOAD_ID` and `OP_ENVIRONMENT_ID`.

   Set the reviewers and the refs **before** connecting 1Password to it.
4. **Tag ruleset.** Limit who can create `desktop-v*` and `mobile-v*` tags.
5. **Updater key.** On your machine:

   ```sh
   cd packages/desktop && npm ci && npx tauri signer generate -w /tmp/cezar-updater.key
   ```

   Store the private key and password in `cezar-updater`, put the contents of
   `/tmp/cezar-updater.key.pub` into `plugins.updater.pubkey` in
   `packages/desktop/src-tauri/tauri.conf.json` (the workflow refuses to release unless it is a valid
   key), and delete both files.

### Delete these repository secrets

GitHub → Settings → Secrets and variables → Actions, once the vault and the environment work:

- `TAURI_SIGNING_PRIVATE_KEY` (and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if it exists). GitHub
  never shows a secret again, so first store your own copy (`~/.tauri/cezar-desktop.key`) as
  `tauri-updater-old`.
- `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`,
  `APPLE_PASSWORD`, `APPLE_TEAM_ID`
- `ASC_KEY_P8`, `ASC_KEY_ID`, `ASC_ISSUER_ID`
- `SIGNPATH_API_TOKEN`, `SIGNPATH_ORGANIZATION_ID`
- `NPM_TOKEN`, if it still exists
- `CEZ_TELEMETRY_SERVICE` and `RELEASE_APP_PRIVATE_KEY`, environment secrets of `release-automation`,
  `production` and `nightly`, only after the next stable release worked through Credential Broker:
  until then they are the fallback

## Credential Broker

[1Password Credential Broker](https://www.1password.dev/brokered-access.md) (public preview, 1Password
Business) gives every release workflow its secrets. A job asks GitHub for an identity token
(`id-token: write`), 1Password checks its repository and GitHub environment, and the job gets the secrets
of one **1Password Environment** as masked step outputs. There is no access token to renew or leak.

| GitHub environment | 1Password Environment | Secrets in it |
| --- | --- | --- |
| `release-automation` (*Backport*, *Release*, *Release cut*) | `cezar-release-automation` | `RELEASE_APP_CLIENT_ID`, `RELEASE_APP_PRIVATE_KEY` |
| `nightly` | `cezar-nightly` | `CEZ_TELEMETRY_SERVICE` |
| `production` (*Release publish*) | `cezar-production` | `RELEASE_APP_CLIENT_ID`, `RELEASE_APP_PRIVATE_KEY`, `CEZ_TELEMETRY_SERVICE` |
| `desktop-release` (*Desktop release*, *Desktop Homebrew tap*, iOS) | `cezar-desktop-release` | `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`, `SIGNPATH_API_TOKEN`, `SIGNPATH_ORGANIZATION_ID`, `ASC_KEY_P8`, `ASC_KEY_ID`, `ASC_ISSUER_ID`, `CEZ_TELEMETRY_SERVICE`, `RELEASE_APP_CLIENT_ID`, `RELEASE_APP_PRIVATE_KEY` |

- The action loads **every** secret of the 1Password Environment, so keep only what those jobs need in it.
- A secret missing from it is an empty output, not a failed load. *Desktop release* fails the leg when
  a secret it signs or stamps with is empty; the others fail where the empty value is used.
- Connect it to the repository `open-mercato/cezar` **and** the GitHub environment. GitHub names the
  environment in the identity token only after its branch, tag and reviewer rules passed.
- Each GitHub environment holds the variables `OP_WORKLOAD_ID` and `OP_ENVIRONMENT_ID` and the secret
  `OP_INTEGRATION_KEY`. The key only decrypts: without a matching run it opens nothing.
- **Rotating a secret means updating it twice:** in the vault `cezar-release` and in every 1Password
  Environment that holds a copy. To copy it without printing it:

  ```sh
  op read --no-newline op://cezar-release/release-app/private-key | jq -Rs '{value: .}' |
    op environment secret edit RELEASE_APP_PRIVATE_KEY - --environment <environment id>
  ```

## Changing the updater key: the bridge release

An installed app accepts only updates signed with the public key it was built with. The first release
that carries the new public key therefore has to be signed with the **old** key: installed apps take
it, and trust the new key from then on. The script sees the difference between the two versions and
picks the old key by itself.

- Ship the bridge soon, and leave some time before the release after it. An app that never ran the
  bridge refuses everything later and has to be reinstalled by hand.
- A platform left out of the bridge (Windows, while SignPath is on `test-signing`) is not moved, and
  has to be reinstalled by hand too.
- If the old key is lost or must not be used, `--new-key` signs with the new one. Then **every**
  installed app has to be reinstalled by hand.
