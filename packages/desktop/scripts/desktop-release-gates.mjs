#!/usr/bin/env node
// The fail-closed decisions of desktop-release.yml, in one place a test can run (#2547).
//   node desktop-release-gates.mjs signpath-fallback <policy slug>        → true | false
//   node desktop-release-gates.mjs windows-state <signpath outcome> <authenticode status>
//   node desktop-release-gates.mjs macos-state <has apple> <codesign -dv file> <spctl file>
//   node desktop-release-gates.mjs publish-trust <windows> <macos aarch64> <macos x86_64>
//   node desktop-release-gates.mjs publish-plan <windows> <macos aarch64> <macos x86_64> <skip untrusted platforms>
//   node desktop-release-gates.mjs platform-assets <windows|macos>           → grep -E pattern
//   node desktop-release-gates.mjs release-plan <version> <commit> <stable> <excluded platforms>  → JSON
//   node desktop-release-gates.mjs rolling-assets [excluded platform ...]
//   node desktop-release-gates.mjs rolling-title <version>
//   node desktop-release-gates.mjs rolling-decision <version> <current desktop-latest title>
// Any unexpected input fails the command (exit 2) rather than answering "trusted" or "update".
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { isOlderVersion } from './bump-homebrew-cask.mjs'

// Exact and case-sensitive: GitHub's `==` ignores case, so this decision is never made there.
export const TEST_SIGNING_POLICY = 'test-signing'

export function signpathFallback(policy) {
  return policy === TEST_SIGNING_POLICY
}

// Trust is the signature Windows reports, never the policy slug.
export function windowsState(signpathOutcome, authenticodeStatus) {
  if (signpathOutcome !== 'success') return 'unsigned'
  return authenticodeStatus === 'Valid' ? 'trusted' : 'test-signed'
}

// Positive evidence only: a Developer ID Application authority AND Gatekeeper's notarized verdict.
export function macosState(hasApple, codesignInfo, gatekeeperInfo) {
  const developerId = /^Authority=Developer ID Application: /m.test(codesignInfo)
  const notarized = /^source=Notarized Developer ID$/m.test(gatekeeperInfo) && /: accepted$/m.test(gatekeeperInfo)
  return hasApple === 'true' && developerId && notarized ? 'developer-id' : 'ad-hoc'
}

export function publishTrusted(windows, macosAarch64, macosX86_64) {
  return windows === 'trusted' && macosAarch64 === 'developer-id' && macosX86_64 === 'developer-id'
}

// The platforms that carry a signing gate. Linux has none and always ships with a stable release.
// macOS is one platform: the cask and the landing page need both architectures.
export const GATED_PLATFORMS = ['windows', 'macos']

/**
 * `stable` (every gated platform trusted), `stable:<platform>` (skip_untrusted_platforms left
 * that one untrusted platform out), or `untrusted` (refused, or a prerelease under
 * allow_untrusted). At least one gated platform must be trusted for a partial stable release.
 */
export function publishPlan(windows, macosAarch64, macosX86_64, skipUntrusted) {
  const trusted = { windows: windows === 'trusted', macos: macosAarch64 === 'developer-id' && macosX86_64 === 'developer-id' }
  const excluded = GATED_PLATFORMS.filter(platform => !trusted[platform])
  if (excluded.length === 0) return 'stable'
  if (skipUntrusted === 'true' && excluded.length < GATED_PLATFORMS.length) return `stable:${excluded.join(' ')}`
  return 'untrusted'
}

// Every asset of a platform on the versioned release: installers, updater bundles, their
// `.sig` and the versionless copies with their `.sha256`.
const PLATFORM_ASSETS = {
  windows: '-setup\\.exe(\\.sig|\\.sha256)?$',
  macos: '(\\.dmg(\\.sha256)?|\\.app\\.tar\\.gz(\\.sig)?)$',
}

export function platformAssets(platform) {
  if (!PLATFORM_ASSETS[platform]) throw new Error(`not a gated platform: ${JSON.stringify(platform)}`)
  return PLATFORM_ASSETS[platform]
}

// What CI decided about a draft, for scripts/desktop-sign-release.mjs to act on.
export const RELEASE_PLAN = 'desktop-release-plan.json'

export function releasePlan({ version, commit, stable, excluded }) {
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`not a version: ${JSON.stringify(version)}`)
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`not a commit: ${JSON.stringify(commit)}`)
  if (typeof stable !== 'boolean') throw new Error(`stable must be true or false, not ${JSON.stringify(stable)}`)
  if (!Array.isArray(excluded)) throw new Error('excluded must be a list of platforms')
  for (const platform of excluded) platformAssets(platform)
  return { version, commit, stable, excluded }
}

// The versionless installers desktop-latest serves, by platform.
export const ROLLING_ASSETS = {
  macos: ['cezar-macos-aarch64.dmg', 'cezar-macos-x86_64.dmg'],
  windows: ['cezar-windows-x86_64-setup.exe'],
  linux: ['cezar-linux-x86_64.AppImage', 'cezar-linux-x86_64.deb', 'cezar-linux-x86_64.pkg.tar.zst'],
}

export function rollingAssets(excluded = []) {
  for (const platform of excluded) platformAssets(platform)
  return Object.entries(ROLLING_ASSETS).filter(([platform]) => !excluded.includes(platform)).flatMap(([, files]) => files)
}

export function rollingTitle(version) {
  return `cezar desktop (latest: v${version})`
}

export function rollingVersion(title) {
  return title.match(/^cezar desktop \(latest: v(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\)$/)?.[1]
}

// `skip` when the rolling release already points at a newer version. A title this script did
// not write throws: the guard must not switch itself off.
export function rollingDecision(version, currentTitle) {
  const current = rollingVersion(currentTitle)
  if (!current) throw new Error(`cannot read the version desktop-latest points at from its title: ${JSON.stringify(currentTitle)}`)
  return isOlderVersion(version, current) ? 'skip' : 'update'
}

const COMMANDS = {
  'signpath-fallback': ([policy = '']) => String(signpathFallback(policy)),
  'windows-state': ([outcome = '', status = '']) => windowsState(outcome, status),
  'macos-state': ([hasApple = '', codesignFile, gatekeeperFile]) =>
    macosState(hasApple, readFileSync(codesignFile, 'utf8'), readFileSync(gatekeeperFile, 'utf8')),
  'publish-trust': ([windows, arm, intel]) => String(publishTrusted(windows, arm, intel)),
  'publish-plan': ([windows, arm, intel, skip = 'false']) => publishPlan(windows, arm, intel, skip),
  'platform-assets': ([platform]) => platformAssets(platform),
  'release-plan': ([version = '', commit = '', stable = '', excluded = '']) =>
    JSON.stringify(releasePlan({ version, commit, stable: { true: true, false: false }[stable], excluded: excluded.split(' ').filter(Boolean) })),
  'rolling-assets': excluded => rollingAssets(excluded.flatMap(item => item.split(' ')).filter(Boolean)).join(' '),
  'rolling-title': ([version = '']) => rollingTitle(version),
  'rolling-decision': ([version = '', title = '']) => rollingDecision(version, title),
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2)
  try {
    if (!COMMANDS[command]) throw new Error(`unknown command: ${command}`)
    console.log(COMMANDS[command](args))
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(2)
  }
}
