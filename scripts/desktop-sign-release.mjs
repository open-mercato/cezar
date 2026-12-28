#!/usr/bin/env node
// Signs and publishes the desktop release desktop-release.yml left as a draft (docs/desktop-release.md).
// Runs on the maintainer's machine, because the updater key never goes to GitHub:
//
//   node scripts/desktop-sign-release.mjs <version> [--dry-run] [--new-key]
//
//   --dry-run   verify the draft and say what would happen: reads no key, changes nothing
//   --new-key   sign with the new key even when installed shells still trust the old one; they will
//               refuse the update and need a manual reinstall
//
// Needs `gh` and `op` signed in. Safe to run again: a draft is signed afresh, and a release that is
// already published only gets desktop-latest finished.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { buildUpdaterManifest, updaterPayloads } from '../packages/desktop/scripts/build-updater-manifest.mjs'
import { RELEASE_PLAN, platformAssets, releasePlan, rollingAssets, rollingDecision, rollingTitle, rollingVersion } from '../packages/desktop/scripts/desktop-release-gates.mjs'
import { parsePublicKey, verifySignature } from '../packages/desktop/scripts/updater-key.mjs'

const REPO = 'open-mercato/cezar'
const WORKFLOW = `${REPO}/.github/workflows/desktop-release.yml`
const MANIFEST = 'desktop-latest.json'
const CONFIG = 'packages/desktop/src-tauri/tauri.conf.json'
const DESKTOP_DIR = fileURLToPath(new URL('../packages/desktop', import.meta.url))

// Not the `cezar-release` vault: the token GitHub holds can read that one.
const NEW_KEY = { privateKey: 'op://cezar-updater/tauri-updater/private-key', password: 'op://cezar-updater/tauri-updater/password' }
// The key every shell up to 0.1.18 trusts. It was generated without a password.
const OLD_KEY = { privateKey: 'op://cezar-updater/tauri-updater-old/private-key', password: null }

const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024, ...options })
const gh = (...args) => run('gh', args)
const viewRelease = (tag, fields) => JSON.parse(gh('release', 'view', tag, '--repo', REPO, '--json', fields))
const pubkeyAt = ref =>
  JSON.parse(gh('api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${REPO}/contents/${CONFIG}?ref=${ref}`)).plugins.updater.pubkey

function fail(message) {
  throw new Error(message)
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { 'dry-run': { type: 'boolean', default: false }, 'new-key': { type: 'boolean', default: false } },
  })
  const version = positionals[0]
  if (positionals.length !== 1 || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
    fail('usage: node scripts/desktop-sign-release.mjs <version> [--dry-run] [--new-key]')
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'cezar-desktop-sign-'))
  try {
    signRelease(version, dir, values)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function signRelease(version, dir, { 'dry-run': dryRun, 'new-key': forceNewKey }) {
  const tag = `desktop-v${version}`
  const release = viewRelease(tag, 'isDraft,isPrerelease,targetCommitish,assets')
  const names = release.assets.map(asset => asset.name)
  if (!names.includes(RELEASE_PLAN)) fail(`${tag} has no ${RELEASE_PLAN}: the Desktop release workflow did not finish, or refused its installers. Read its summary.`)

  console.log(`Downloading ${names.length} assets of ${tag}…`)
  const assets = path.join(dir, 'assets')
  mkdirSync(assets)
  gh('release', 'download', tag, '--repo', REPO, '--dir', assets)
  const file = name => path.join(assets, name)
  for (const name of names) if (!existsSync(file(name))) fail(`${name} did not download`)

  const plan = verifyDraft({ tag, version, release, names, file })
  if (!release.isDraft && release.isPrerelease !== !plan.stable) fail(`${tag} is published, but not as its release plan says`)

  if (!plan.stable) {
    if (dryRun) return console.log(`Dry run: ${tag} would be published as a prerelease, without an updater manifest.`)
    if (release.isDraft) publish(tag, release, file, ['--prerelease'])
    return console.log(`${tag} is a prerelease. Installed shells and the download links stay where they are.`)
  }

  const currentTitle = viewRelease('desktop-latest', 'name').name
  const decision = rollingDecision(version, currentTitle)

  if (release.isDraft) {
    const downloadBase = `https://github.com/${REPO}/releases/download/${tag}`
    const payloads = updaterPayloads(names)
    const manifest = signatures => buildUpdaterManifest({ version, downloadBase, signatures, omit: plan.excluded })
    // Throws on a missing or doubled payload before any key is read.
    manifest(Object.fromEntries(payloads.map(name => [name, 'unsigned'])))

    const shipped = pubkeyAt(plan.commit)
    const installed = pubkeyAt(`desktop-v${rollingVersion(currentTitle)}`)
    const bridge = parsePublicKey(shipped).id !== parsePublicKey(installed).id && !forceNewKey
    const trusted = bridge ? installed : shipped
    console.log(`Signing ${payloads.length} updater payloads with key ${parsePublicKey(trusted).id}${bridge ? `, the OLD key: installed shells still trust it, and this release moves them to ${parsePublicKey(shipped).id}` : ''}:`)
    for (const name of payloads) console.log(`  ${name}`)
    if (dryRun) return console.log('Dry run: nothing signed, uploaded or published.')

    const signatures = sign(payloads, version, file, bridge ? OLD_KEY : NEW_KEY, trusted)
    writeFileSync(file(MANIFEST), `${JSON.stringify(manifest(signatures), null, 2)}\n`)
    gh('release', 'upload', tag, ...payloads.map(name => file(`${name}.sig`)), file(MANIFEST), '--clobber', '--repo', REPO)
    publish(tag, release, file, [])
  } else {
    if (!names.includes(MANIFEST)) fail(`${tag} is published without ${MANIFEST}; ship a new version`)
    console.log(`${tag} is already published.`)
    if (dryRun) return console.log(`Dry run: desktop-latest: ${decision}.`)
  }

  if (decision !== 'update') return console.log(`desktop-latest stays where it is (${currentTitle}): v${version} is older.`)
  refreshRolling(tag, version, plan.excluded, file)
  console.log(`\nv${version} is out: https://github.com/${REPO}/releases/tag/${tag}`)
  console.log('Approve the Desktop Homebrew tap run in GitHub Actions to update the cask.')
}

/** Everything on the draft must be a file CI built from a commit on `main`: anyone with write access can swap an asset. */
function verifyDraft({ tag, version, release, names, file }) {
  const plan = releasePlan(JSON.parse(readFileSync(file(RELEASE_PLAN), 'utf8')))
  if (plan.version !== version) fail(`the release plan is for v${plan.version}, not v${version}`)
  const position = gh('api', `repos/${REPO}/compare/main...${plan.commit}`, '--jq', '.status').trim()
  if (position !== 'identical' && position !== 'behind') fail(`${plan.commit} is not on main (${position})`)
  // An existing tag wins over the draft's target when the draft is published.
  const tags = JSON.parse(gh('api', `repos/${REPO}/git/matching-refs/tags/${tag}`)).map(ref => ref.ref)
  const commit = tags.includes(`refs/tags/${tag}`) ? gh('api', `repos/${REPO}/commits/${tag}`, '--jq', '.sha').trim() : release.targetCommitish
  if (commit !== plan.commit) fail(`${tag} points at ${commit}, but its installers were built from ${plan.commit}`)

  for (const platform of plan.excluded) {
    const left = names.filter(name => new RegExp(platformAssets(platform)).test(name))
    if (left.length > 0) fail(`${platform} is left out of this release, but ${left.join(', ')} is on it`)
  }
  for (const name of rollingAssets(plan.excluded)) {
    for (const needed of [name, `${name}.sha256`]) if (!names.includes(needed)) fail(`${needed} is missing from ${tag}`)
  }
  const verified = new Set()
  for (const name of names) {
    if (name === MANIFEST || name.endsWith('.sig')) continue
    if (name.endsWith('.sha256')) {
      const original = name.slice(0, -'.sha256'.length)
      if (!names.includes(original) || readFileSync(file(name), 'utf8').split(/\s/)[0] !== sha256(file(original))) fail(`${name} does not match its file`)
      continue
    }
    const digest = sha256(file(name))
    if (verified.has(digest)) continue
    gh('attestation', 'verify', file(name), '--repo', REPO, '--signer-workflow', WORKFLOW, '--source-digest', plan.commit, '--deny-self-hosted-runners')
    verified.add(digest)
    console.log(`  verified ${name}`)
  }
  return plan
}

function sign(payloads, version, file, key, pubkey) {
  if (!existsSync(path.join(DESKTOP_DIR, 'node_modules/@tauri-apps/cli'))) {
    run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: DESKTOP_DIR })
  }
  const read = reference => run('op', ['read', '--no-newline', reference])
  const env = { ...process.env, TAURI_SIGNING_PRIVATE_KEY: read(key.privateKey), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: key.password ? read(key.password) : '' }
  delete env.TAURI_SIGNING_PRIVATE_KEY_PATH
  const signatures = {}
  for (const name of payloads) {
    rmSync(file(`${name}.sig`), { force: true })
    run('npx', ['--no-install', 'tauri', 'signer', 'sign', '--app-version', version, file(name)], { cwd: DESKTOP_DIR, env })
    signatures[name] = readFileSync(file(`${name}.sig`), 'utf8')
    // A signature installed shells cannot verify is an update none of them will take.
    verifySignature(pubkey, signatures[name], readFileSync(file(name)))
    console.log(`  signed ${name}`)
  }
  return signatures
}

/** Publishes only when the draft still holds exactly the files verified or written here. */
function publish(tag, release, file, flags) {
  const now = viewRelease(tag, 'isDraft,targetCommitish,assets')
  if (!now.isDraft || now.targetCommitish !== release.targetCommitish) fail(`${tag} changed while it was being signed; run this again`)
  for (const { name, digest } of now.assets) {
    if (!existsSync(file(name)) || digest !== `sha256:${sha256(file(name))}`) fail(`${name} on ${tag} changed while it was being signed; run this again`)
  }
  const present = new Set(now.assets.map(asset => asset.name))
  for (const name of readdirSync(file(''))) if (!present.has(name)) fail(`${name} disappeared from ${tag} while it was being signed; run this again`)
  gh('release', 'edit', tag, '--draft=false', ...flags, '--latest=false', '--repo', REPO)
  console.log(`Published ${tag}.`)
}

/** `desktop-latest` serves the permanent download links and the manifest installed shells poll. Its tag never moves. */
function refreshRolling(tag, version, excluded, file) {
  // An older release must not win when another one was rolled out meanwhile.
  if (rollingDecision(version, viewRelease('desktop-latest', 'name').name) !== 'update') return
  gh('release', 'edit', 'desktop-latest', '--repo', REPO, '--title', rollingTitle(version), '--latest=false',
    '--notes', `Rolling pointer to the newest desktop release, [${tag}](https://github.com/${REPO}/releases/tag/${tag}). Download links on this page never change.`)
  gh('release', 'upload', 'desktop-latest', ...rollingAssets(excluded).map(file), '--clobber', '--repo', REPO)
  gh('release', 'upload', 'desktop-latest', file(MANIFEST), '--clobber', '--repo', REPO)
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

try {
  main()
} catch (error) {
  // A failed command's own stderr is already on the terminal; its arguments never hold a secret.
  console.error(`desktop-sign-release: ${error.message.split('\n')[0]}`)
  process.exitCode = 1
}
