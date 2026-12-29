import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { RELEASE_PLAN, platformAssets, rollingAssets } from './desktop-release-gates.mjs'
import { parsePublicKey, verifySignature } from './updater-key.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const COMMIT = 'c'.repeat(40)
const TAG = 'desktop-v9.9.9'
const PAYLOADS = ['Cezar_aarch64.app.tar.gz', 'Cezar_x64.app.tar.gz', 'Cezar_9.9.9_x64-setup.exe', 'Cezar_9.9.9_amd64.AppImage', 'Cezar_9.9.9_amd64.deb']

// Throwaway minisign keys in the format `tauri signer` writes.
function keypair(id) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const raw = Buffer.concat([Buffer.from('Ed'), Buffer.from(id), publicKey.export({ format: 'der', type: 'spki' }).subarray(12)])
  return {
    pubkey: Buffer.from(`untrusted comment: test\n${raw.toString('base64')}\n`).toString('base64'),
    secret: JSON.stringify({ id, pem: privateKey.export({ format: 'pem', type: 'pkcs8' }) }),
  }
}
function minisign({ secret }, content) {
  const { id, pem } = JSON.parse(secret)
  const signature = sign(null, createHash('blake2b512').update(content).digest(), pem)
  const global = sign(null, Buffer.concat([signature, Buffer.from('test')]), pem)
  const line = Buffer.concat([Buffer.from('ED'), Buffer.from(id), signature]).toString('base64')
  return Buffer.from(`untrusted comment: test\n${line}\ntrusted comment: test\n${global.toString('base64')}\n`).toString('base64')
}
const OLD = keypair('old-key-')
const NEW = keypair('new-key-')
const sha = content => createHash('sha256').update(content).digest('hex')

const STUB = `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const home = process.env.STUB_HOME, args = process.argv.slice(2), tool = path.basename(process.argv[1])
fs.appendFileSync(home + '/log', [tool, ...args].join(' ') + '\\n')
const statePath = home + '/state.json', state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
const save = () => fs.writeFileSync(statePath, JSON.stringify(state))
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const die = message => { console.error(message); process.exit(1) }
if (tool === 'npm') process.exit(0)
if (tool === 'op') { if (!(args[2] in state.op)) die('no such item'); process.stdout.write(state.op[args[2]]); process.exit(0) }
if (tool === 'npx') {
  const file = args.at(-1), { id, pem } = JSON.parse(process.env.TAURI_SIGNING_PRIVATE_KEY)
  const signature = crypto.sign(null, crypto.createHash('blake2b512').update(fs.readFileSync(file)).digest(), pem)
  const global = crypto.sign(null, Buffer.concat([signature, Buffer.from('test')]), pem)
  const line = Buffer.concat([Buffer.from('ED'), Buffer.from(id), signature]).toString('base64')
  fs.writeFileSync(file + '.sig', Buffer.from('untrusted comment: test\\n' + line + '\\ntrusted comment: test\\n' + global.toString('base64') + '\\n').toString('base64'))
  if (state.swapWhileSigning) fs.writeFileSync(home + '/desktop-v9.9.9/' + state.swapWhileSigning, 'swapped')
  if (state.dropWhileSigning) fs.rmSync(home + '/desktop-v9.9.9/' + state.dropWhileSigning, { force: true })
  process.exit(0)
}
const [group, verb, target] = args, release = home + '/' + target
if (group === 'attestation') {
  if (!args.includes('--source-digest') || !state.attested.includes(sha(target))) die('no attestation')
} else if (group === 'api') {
  const url = args.find(arg => arg.startsWith('repos/'))
  if (url.includes('/compare/')) console.log(state.onMain ? 'behind' : 'diverged')
  else if (url.includes('/matching-refs/')) console.log(JSON.stringify(state.tagCommit ? [{ ref: 'refs/tags/desktop-v9.9.9' }] : []))
  else if (url.includes('/commits/')) console.log(state.tagCommit)
  else if (url.includes('/contents/')) console.log(JSON.stringify({ plugins: { updater: { pubkey: state.pubkeys[url.split('ref=')[1]] } } }))
  else die('unexpected ' + url)
} else if (verb === 'view') {
  const assets = fs.readdirSync(release).map(name => ({ name, digest: 'sha256:' + sha(release + '/' + name) }))
  console.log(JSON.stringify({ ...state.releases[target], assets }))
} else if (verb === 'download') {
  fs.cpSync(release, args[args.indexOf('--dir') + 1], { recursive: true })
} else if (verb === 'upload') {
  if (state.failUpload === target) die('HTTP 502')
  for (const file of args.slice(3, args.indexOf('--clobber'))) fs.copyFileSync(file, release + '/' + path.basename(file))
} else if (verb === 'edit') {
  if (args.includes('--draft=false')) Object.assign(state.releases[target], { isDraft: false, isPrerelease: args.includes('--prerelease') })
  if (args.includes('--title')) state.releases[target].name = args[args.indexOf('--title') + 1]
  save()
} else die('unexpected ' + args.join(' '))
`

const homes = []
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

function draft({ plan = {}, omit = [], ...overrides } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'desktop-sign-test-'))
  homes.push(home)
  const bin = path.join(home, 'bin')
  for (const dir of [bin, path.join(home, TAG), path.join(home, 'desktop-latest')]) mkdirSync(dir)
  for (const tool of ['gh', 'op', 'npx', 'npm']) writeFileSync(path.join(bin, tool), STUB, { mode: 0o755 })
  const assets = { [RELEASE_PLAN]: JSON.stringify({ version: '9.9.9', commit: COMMIT, stable: true, excluded: [], ...plan }) }
  for (const name of [...PAYLOADS, ...rollingAssets()]) assets[name] = `bytes of ${name}`
  for (const name of rollingAssets()) assets[`${name}.sha256`] = `${sha(assets[name])}  ${name}\n`
  for (const name of omit) delete assets[name]
  for (const [name, content] of Object.entries(assets)) writeFileSync(path.join(home, TAG, name), content)
  const state = {
    releases: { [TAG]: { isDraft: true, isPrerelease: false, targetCommitish: COMMIT }, 'desktop-latest': { name: 'cezar desktop (latest: v9.9.8)' } },
    attested: Object.values(assets).map(sha),
    onMain: true,
    pubkeys: { [COMMIT]: NEW.pubkey, 'desktop-v9.9.8': NEW.pubkey },
    op: { 'op://cezar-updater/tauri-updater/private-key': NEW.secret, 'op://cezar-updater/tauri-updater/password': 'hunter2', 'op://cezar-updater/tauri-updater-old/private-key': OLD.secret },
    ...overrides,
  }
  const statePath = path.join(home, 'state.json')
  writeFileSync(statePath, JSON.stringify(state))
  writeFileSync(path.join(home, 'log'), '')
  return {
    dir: name => path.join(home, name),
    read: (release, name) => readFileSync(path.join(home, release, name), 'utf8'),
    write: (name, content) => writeFileSync(path.join(home, TAG, name), content),
    state: () => JSON.parse(readFileSync(statePath, 'utf8')),
    patch: change => writeFileSync(statePath, JSON.stringify({ ...JSON.parse(readFileSync(statePath, 'utf8')), ...change })),
    run(...args) {
      writeFileSync(path.join(home, 'log'), '')
      const result = spawnSync(process.execPath, [path.join(root, 'scripts/desktop-sign-release.mjs'), '9.9.9', ...args], {
        encoding: 'utf8',
        env: { PATH: `${bin}:/usr/bin:/bin`, STUB_HOME: home, TMPDIR: home },
      })
      return { ...result, log: readFileSync(path.join(home, 'log'), 'utf8') }
    },
  }
}

function expectRefused(release, message, ...args) {
  const result = release.run(...args)
  expect(result.stderr).toMatch(message)
  expect(result.status).toBe(1)
  expect(result.log).not.toContain('gh release edit')
  expect(release.state().releases[TAG].isDraft).toBe(true)
  return result
}

// Each run spawns a stub per `gh` call.
describe.skipIf(process.platform === 'win32')('desktop-sign-release', { timeout: 60_000 }, () => {
  it('signs every payload, publishes, and moves desktop-latest, without printing the key', () => {
    const release = draft()
    const result = release.run()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)

    const manifest = JSON.parse(release.read('desktop-latest', 'desktop-latest.json'))
    expect(release.read(TAG, 'desktop-latest.json')).toBe(release.read('desktop-latest', 'desktop-latest.json'))
    expect(manifest.platforms['windows-x86_64'].url).toBe(`https://github.com/open-mercato/cezar/releases/download/${TAG}/Cezar_9.9.9_x64-setup.exe`)
    for (const name of PAYLOADS) {
      const signature = release.read(TAG, `${name}.sig`)
      verifySignature(NEW.pubkey, signature, Buffer.from(`bytes of ${name}`))
      expect(Object.values(manifest.platforms).some(entry => entry.signature === signature)).toBe(true)
    }
    expect(release.state().releases[TAG].isDraft).toBe(false)
    expect(release.state().releases['desktop-latest'].name).toBe('cezar desktop (latest: v9.9.9)')
    expect(readdirSync(release.dir('desktop-latest')).sort()).toEqual([...rollingAssets(), 'desktop-latest.json'].sort())
    for (const secret of ['hunter2', 'PRIVATE KEY']) expect(result.stdout + result.log).not.toContain(secret)
    // Nothing is left behind on the maintainer's disk.
    expect(readdirSync(release.dir('')).filter(name => name.startsWith('cezar-desktop-sign-'))).toEqual([])
  })

  it('signs with the old key while installed shells still trust it, unless told otherwise', () => {
    const pubkeys = { [COMMIT]: NEW.pubkey, 'desktop-v9.9.8': OLD.pubkey }
    const bridge = draft({ pubkeys })
    expect(bridge.run().status).toBe(0)
    verifySignature(OLD.pubkey, bridge.read(TAG, `${PAYLOADS[0]}.sig`), Buffer.from(`bytes of ${PAYLOADS[0]}`))

    const forced = draft({ pubkeys })
    expect(forced.run('--new-key').status).toBe(0)
    verifySignature(NEW.pubkey, forced.read(TAG, `${PAYLOADS[0]}.sig`), Buffer.from(`bytes of ${PAYLOADS[0]}`))
  })

  it('changes nothing and reads no key in a dry run', () => {
    const release = draft()
    const result = release.run('--dry-run')
    expect(result.status).toBe(0)
    expect(result.log).not.toMatch(/^op |^npx |release (edit|upload)/m)
    expect(result.stdout).toContain('nothing signed, uploaded or published')
  })

  it('refuses a draft with a missing, swapped, unattested or foreign file, before reading a key', () => {
    const cases = [
      [draft({ omit: [RELEASE_PLAN] }), /did not finish, or refused/],
      [draft({ omit: ['Cezar_x64.app.tar.gz'] }), /missing darwin-x86_64/],
      [draft({ omit: ['cezar-linux-x86_64.pkg.tar.zst'] }), /cezar-linux-x86_64\.pkg\.tar\.zst is missing/],
      [draft({ plan: { version: '9.9.8' } }), /plan is for v9\.9\.8/],
      [draft({ plan: { excluded: ['windows'] } }), /windows is left out of this release, but/],
      [draft({ onMain: false }), /is not on main/],
      [draft({ tagCommit: 'd'.repeat(40) }), /points at d{40}/],
    ]
    const swapped = draft()
    swapped.write('Cezar_aarch64.app.tar.gz', 'malware')
    cases.push([swapped, /attestation/])
    const checksum = draft()
    checksum.write('cezar-macos-aarch64.dmg.sha256', `${'0'.repeat(64)}  x`)
    cases.push([checksum, /sha256 does not match/])
    for (const [release, message] of cases) expect(expectRefused(release, message).log).not.toMatch(/^op /m)
  })

  it('refuses a placeholder public key, a key installed shells do not trust, and a file swapped or removed meanwhile', () => {
    expect(expectRefused(draft({ pubkeys: { [COMMIT]: 'PASTE_ME', 'desktop-v9.9.8': OLD.pubkey } }), /not a Tauri updater public key/).log).not.toMatch(/^op /m)
    expectRefused(draft({ pubkeys: { [COMMIT]: OLD.pubkey, 'desktop-v9.9.8': OLD.pubkey } }), /signed with key/)
    expectRefused(draft({ swapWhileSigning: 'cezar-macos-aarch64.dmg' }), /cezar-macos-aarch64\.dmg on desktop-v9\.9\.9 changed/)
    expectRefused(draft({ dropWhileSigning: 'cezar-macos-aarch64.dmg' }), /cezar-macos-aarch64\.dmg disappeared from desktop-v9\.9\.9/)
  })

  it('ships without a left-out platform, whose rolling installer stays', () => {
    const windows = [...PAYLOADS, ...rollingAssets(), ...rollingAssets().map(name => `${name}.sha256`)].filter(name => new RegExp(platformAssets('windows')).test(name))
    const release = draft({ plan: { excluded: ['windows'] }, omit: windows })
    writeFileSync(path.join(release.dir('desktop-latest'), 'cezar-windows-x86_64-setup.exe'), 'previous')
    expect(release.run().status).toBe(0)
    expect(release.read('desktop-latest', 'cezar-windows-x86_64-setup.exe')).toBe('previous')
    expect(release.read('desktop-latest', 'desktop-latest.json')).not.toContain('windows')
  })

  it('finishes desktop-latest on a second run, without signing again', () => {
    const release = draft({ failUpload: 'desktop-latest' })
    expect(release.run().status).toBe(1)
    expect(release.state().releases[TAG].isDraft).toBe(false)
    const manifest = release.read(TAG, 'desktop-latest.json')

    release.patch({ failUpload: null })
    const again = release.run()
    expect(again.status).toBe(0)
    expect(again.log).not.toMatch(/^op |^npx /m)
    expect(release.read('desktop-latest', 'desktop-latest.json')).toBe(manifest)
  })

  it('publishes an untrusted build as a prerelease only, and never moves desktop-latest back', () => {
    const untrusted = draft({ plan: { stable: false } })
    expect(untrusted.run().status).toBe(0)
    expect(untrusted.state().releases[TAG]).toMatchObject({ isDraft: false, isPrerelease: true })
    expect(existsSync(path.join(untrusted.dir(TAG), 'desktop-latest.json'))).toBe(false)
    expect(readdirSync(untrusted.dir('desktop-latest'))).toEqual([])

    const older = draft({ pubkeys: { [COMMIT]: NEW.pubkey, 'desktop-v10.0.0': NEW.pubkey } })
    older.patch({ releases: { ...older.state().releases, 'desktop-latest': { name: 'cezar desktop (latest: v10.0.0)' } } })
    expect(older.run().status).toBe(0)
    expect(readdirSync(older.dir('desktop-latest'))).toEqual([])
  })
})

describe('updater-key', () => {
  const content = Buffer.from('payload')

  it('accepts only the signature of that key over that content', () => {
    const signature = minisign(NEW, content)
    expect(() => verifySignature(NEW.pubkey, signature, content)).not.toThrow()
    expect(() => verifySignature(NEW.pubkey, signature, Buffer.from('other'))).toThrow(/does not match/)
    expect(() => verifySignature(OLD.pubkey, signature, content)).toThrow(/signed with key/)
    expect(() => verifySignature(NEW.pubkey, 'garbage', content)).toThrow(/not a Tauri updater signature/)
  })

  it('fails the check on a placeholder', () => {
    expect(() => parsePublicKey('PASTE_THE_NEW_UPDATER_PUBLIC_KEY_HERE')).toThrow(/not a Tauri updater public key/)
    const config = path.join(mkdtempSync(path.join(tmpdir(), 'desktop-sign-test-')), 'tauri.conf.json')
    homes.push(path.dirname(config))
    const check = pubkey => {
      writeFileSync(config, JSON.stringify({ plugins: { updater: { pubkey } } }))
      return spawnSync(process.execPath, [path.join(root, 'packages/desktop/scripts/updater-key.mjs'), 'check', config], { encoding: 'utf8' })
    }
    expect(check('PASTE_THE_NEW_UPDATER_PUBLIC_KEY_HERE').status).toBe(1)
    expect(check(NEW.pubkey).status).toBe(0)
  })
})
