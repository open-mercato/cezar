// Builds `desktop-latest.json` from the updater payloads' signatures, once, for scripts/desktop-sign-release.mjs.
// tauri-action's own `latest.json` is read-merge-replaced by every build leg in parallel and
// races (desktop-v0.1.12: one leg 404'd, the manifest lost darwin-x86_64).
import { ROLLING_ASSETS } from './desktop-release-gates.mjs'

// The keys tauri-action wrote for these bundles, so an installed shell resolves the same entry.
const BUNDLES = [
  { test: /_aarch64\.app\.tar\.gz$/, keys: ['darwin-aarch64', 'darwin-aarch64-app'] },
  { test: /_x64\.app\.tar\.gz$/, keys: ['darwin-x86_64', 'darwin-x86_64-app'] },
  { test: /-setup\.exe$/, keys: ['windows-x86_64', 'windows-x86_64-nsis'] },
  { test: /\.AppImage$/, keys: ['linux-x86_64', 'linux-x86_64-appimage'] },
  { test: /\.deb$/, keys: ['linux-x86_64-deb'] },
]

export const REQUIRED_PLATFORMS = ['darwin-aarch64', 'darwin-x86_64', 'windows-x86_64', 'linux-x86_64']

// A platform `skip_untrusted_platforms` left out of the release (desktop-release-gates.mjs) has no
// entry at all: its installed shells find no update for their target and stay where they are.
const OMITTABLE = { windows: 'windows-', macos: 'darwin-' }

/** The release assets an installed shell updates from: the versioned bundles, not their versionless copies. */
export function updaterPayloads(assets) {
  const versionless = Object.values(ROLLING_ASSETS).flat()
  return assets.filter(asset => !versionless.includes(asset) && BUNDLES.some(item => item.test.test(asset)))
}

/** signatures: { [assetName]: signature } — the asset each `.sig` belongs to. */
export function buildUpdaterManifest({ version, downloadBase, signatures, omit = [], pubDate = new Date().toISOString(), log = () => {} }) {
  for (const platform of omit) {
    if (!OMITTABLE[platform]) throw new Error(`cannot omit ${JSON.stringify(platform)} from the updater manifest`)
  }
  const omitted = key => omit.some(platform => key.startsWith(OMITTABLE[platform]))
  const platforms = {}
  for (const [asset, signature] of Object.entries(signatures).sort(([a], [b]) => a.localeCompare(b))) {
    const bundle = BUNDLES.find(item => item.test.test(asset))
    if (!bundle) {
      log(`ignoring ${asset}.sig: not an updater bundle`)
      continue
    }
    if (bundle.keys.some(omitted)) {
      log(`ignoring ${asset}.sig: its platform is left out of this release`)
      continue
    }
    for (const key of bundle.keys) {
      if (platforms[key]) throw new Error(`two updater bundles claim ${key}: ${asset} and ${platforms[key].asset}`)
      platforms[key] = { asset, signature: signature.trim(), url: `${downloadBase.replace(/\/$/, '')}/${encodeURIComponent(asset)}` }
    }
  }
  const missing = REQUIRED_PLATFORMS.filter(key => !omitted(key) && !platforms[key])
  if (missing.length > 0) throw new Error(`updater manifest is missing ${missing.join(', ')}`)
  return {
    version,
    notes: '',
    pub_date: pubDate,
    platforms: Object.fromEntries(Object.entries(platforms).map(([key, { signature, url }]) => [key, { signature, url }])),
  }
}
