import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parse } from 'yaml'
import { describe, expect, it } from 'vitest'

import {
  macosState,
  platformAssets,
  publishPlan,
  publishTrusted,
  releasePlan,
  rollingAssets,
  rollingDecision,
  rollingTitle,
  rollingVersion,
  signpathFallback,
  windowsState,
} from './desktop-release-gates.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const workflowPath = path.join(root, '.github/workflows/desktop-release.yml')
const homebrewPath = path.join(root, '.github/workflows/desktop-homebrew.yml')
const gatesPath = path.join(root, 'packages/desktop/scripts/desktop-release-gates.mjs')

function gate(...args) {
  return spawnSync(process.execPath, [gatesPath, ...args], { encoding: 'utf8' })
}

const DEVELOPER_ID_CODESIGN = [
  'Executable=/Applications/Cezar.app/Contents/MacOS/cezar',
  'Identifier=com.open-mercato.cezar',
  'Format=app bundle with Mach-O thin (arm64)',
  'Authority=Developer ID Application: Open Mercato (ABCDE12345)',
  'Authority=Developer ID Certification Authority',
  'Authority=Apple Root CA',
  'TeamIdentifier=ABCDE12345',
  'Sealed Resources version=2 rules=13 files=40',
].join('\n')
const ADHOC_CODESIGN = [
  'Executable=/Applications/Cezar.app/Contents/MacOS/cezar',
  'Signature=adhoc',
  'TeamIdentifier=not set',
].join('\n')
const NOTARIZED = 'Cezar.app: accepted\nsource=Notarized Developer ID\norigin=Developer ID Application: Open Mercato (ABCDE12345)'
const SIGNED_NOT_NOTARIZED = 'Cezar.app: rejected\nsource=Unnotarized Developer ID\norigin=Developer ID Application: Open Mercato (ABCDE12345)'

function workflow(file = workflowPath) {
  return parse(readFileSync(file, 'utf8'))
}

function step(steps, name) {
  const found = steps.find(item => item.name === name)
  if (!found) throw new Error(`missing workflow step: ${name}`)
  return found
}

describe('desktop release workflow signing path', () => {
  it('keeps SignPath disabled until credentials exist and uploads only in non-dry runs', () => {
    const doc = workflow()
    const buildSteps = doc.jobs.build.steps
    const signing = step(buildSteps, 'Signing status')
    const signPathStep = step(buildSteps, 'Sign the installer with SignPath')
    const replaceStep = step(buildSteps, 'Put the signed installer in place')

    expect(signing.env).toEqual({ HAS_OP: "${{ secrets.OP_SERVICE_ACCOUNT_TOKEN != '' }}" })
    expect(signPathStep.if).toBe("runner.os == 'Windows' && steps.signing.outputs.op == 'true'")
    expect(signPathStep.with['github-artifact-id']).toBe('${{ steps.unsigned.outputs.artifact-id }}')
    expect(replaceStep.env.DRY_RUN).toBe('${{ inputs.dry_run }}')
    expect(replaceStep.run).toContain('if [ "$DRY_RUN" != "true" ]; then')
    expect(doc.jobs.prepare.steps.some(item => item.name === 'Create the draft release' && item.if === '${{ !inputs.dry_run }}')).toBe(true)
    expect(doc.jobs.draft.if).toBe('${{ !inputs.dry_run }}')
  })

  it('rejects a missing or invalid signed installer before upload', () => {
    const replaceRun = step(workflow().jobs.build.steps, 'Put the signed installer in place').run

    const missingCheck = replaceRun.indexOf('test -f "signed/$NAME"')
    const copySigned = replaceRun.indexOf('cp "signed/$NAME" "$INSTALLER"')
    const authenticode = replaceRun.indexOf('$signature = Get-AuthenticodeSignature')
    const upload = replaceRun.indexOf('gh release upload "$TAG" "$INSTALLER" --clobber')

    expect(missingCheck).toBeGreaterThanOrEqual(0)
    expect(copySigned).toBeGreaterThan(missingCheck)
    expect(authenticode).toBeGreaterThan(copySigned)
    expect(replaceRun).toContain('$null -eq $signature.SignerCertificate')
    // The fallback decision comes from the gate module, never a case-insensitive slug comparison.
    expect(replaceRun).toContain("$env:SIGNPATH_FALLBACK -ne 'true' -and $signature.Status -ne 'Valid'")
    expect(replaceRun).not.toContain("'test-signing'")
    // The status is written before any exit, and published as the step's output.
    expect(replaceRun.indexOf('Set-Content -Path authenticode-status.txt')).toBeLessThan(replaceRun.indexOf('$null -eq $signature.SignerCertificate'))
    expect(replaceRun).toContain('echo "authenticode=$(cat authenticode-status.txt)" >> "$GITHUB_OUTPUT"')
    expect(replaceRun).toContain('$signature.Status -ne \'Valid\'')
    expect(replaceRun).toContain('The installer is signed but not trusted by Windows under policy')
    expect(upload).toBeGreaterThan(authenticode)
  })

  it('never sees the updater key, and leaves the release a draft', () => {
    const source = readFileSync(workflowPath, 'utf8')
    expect(source).not.toMatch(/TAURI_SIGNING|signer sign|--draft=false|createUpdaterArtifacts"/)
    expect(source).not.toMatch(/gh release (upload|edit|create) "?desktop-latest/)
    expect(source).not.toMatch(/desktop-latest\.json --clobber/)
  })

  it('loads each credential from 1Password in the step before the one that uses it, never into the job environment', () => {
    for (const file of [workflowPath, homebrewPath, path.join(root, '.github/workflows/mobile-release.yml')]) {
      const loads = Object.values(workflow(file).jobs).flatMap(job => job.steps).filter(item => item.uses?.startsWith('1password/'))
      expect(loads.length).toBeGreaterThan(0)
      for (const load of loads) {
        expect(load.uses).toMatch(/^1password\/load-secrets-action@[0-9a-f]{40}$/)
        expect(load.with).toEqual({ 'export-env': false, version: '2.44.0' })
        const { OP_SERVICE_ACCOUNT_TOKEN: token, ...references } = load.env
        expect(token).toBe('${{ secrets.OP_SERVICE_ACCOUNT_TOKEN }}')
        // Never the updater's vault: the token above must not be able to read it.
        for (const reference of Object.values(references)) expect(reference).toMatch(/^op:\/\/cezar-release\/[a-z-]+\/[a-z-]+$/)
      }
    }
    const { steps } = workflow().jobs.build
    const source = JSON.stringify(steps)
    expect(source).not.toMatch(/secrets\.(?!GITHUB_TOKEN|OP_SERVICE_ACCOUNT_TOKEN)/)
    const readers = output => steps.filter(item => JSON.stringify(item).includes(`steps.${output}.outputs`)).map(item => item.name)
    expect(readers('apple')).toEqual(['Build, notarize and upload with tauri-action (macOS)'])
    expect(readers('signpath_credentials')).toEqual(['Sign the installer with SignPath'])
  })

  it('builds macOS with exactly one of its two steps, from the same inputs', () => {
    const { steps } = workflow().jobs.build
    const plain = step(steps, 'Build and upload with tauri-action')
    const apple = step(steps, 'Build, notarize and upload with tauri-action (macOS)')
    expect(plain.if).toBe("runner.os != 'macOS' || steps.signing.outputs.op != 'true'")
    expect(apple.if).toBe("runner.os == 'macOS' && steps.signing.outputs.op == 'true'")
    expect(apple.uses).toBe(plain.uses)
    expect(apple.with).toEqual(plain.with)
    // An empty APPLE_CERTIFICATE fails the bundler.
    expect(Object.keys(plain.env).filter(name => name.startsWith('APPLE_'))).toEqual([])
  })

  it('attests every file it uploads, and packs the updater payload from the verified bundle', () => {
    const doc = workflow()
    const { steps } = doc.jobs.build
    const pack = step(steps, 'Pack the macOS updater payload')
    expect(steps.indexOf(pack)).toBeGreaterThan(steps.indexOf(step(steps, "Verify the macOS bundle's icons")))
    expect(pack.run).toContain('COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata')
    expect(pack.run.indexOf('codesign --verify')).toBeLessThan(pack.run.indexOf('gh release upload'))
    expect(doc.jobs.build.strategy.matrix.include.map(leg => leg.payload)).toEqual(['Cezar_aarch64.app.tar.gz', 'Cezar_x64.app.tar.gz', undefined, undefined])

    const attest = step(steps, 'Attest what this leg built')
    for (const file of ['matrix.stable', 'matrix.payload', 'cezar-linux-x86_64.deb']) expect(attest.with['subject-path']).toContain(file)
    for (const [id, name] of [['build', 'Attest what this leg built'], ['arch', 'Attest the package'], ['draft', 'Attest the release plan']]) {
      expect(doc.jobs[id].permissions).toEqual({ contents: 'write', 'id-token': 'write', attestations: 'write' })
      expect(step(doc.jobs[id].steps, name).uses).toMatch(/^actions\/attest@[0-9a-f]{40}$/)
    }
  })

  it('falls back to the unsigned installer only under the exact test-signing policy', () => {
    const buildSteps = workflow().jobs.build.steps
    const signPathStep = step(buildSteps, 'Sign the installer with SignPath')
    const fallback = step(buildSteps, 'Report the unsigned Windows fallback')
    const replaceStep = step(buildSteps, 'Put the signed installer in place')

    // v2's deprecated connector failed 2 of 3 desktop-v0.1.12 attempts ("Invalid URL for GitHub API").
    expect(signPathStep.uses).toMatch(/^signpath\/github-action-submit-signing-request@[0-9a-f]{40}$/)
    expect(readFileSync(workflowPath, 'utf8')).toMatch(/submit-signing-request@[0-9a-f]{40} # v3/)
    expect(signPathStep.with['connector-url']).toBeUndefined()
    // Decided by the gate module, case-sensitively, before the request: GitHub's `==` ignores case.
    const policy = step(buildSteps, 'Decide the SignPath fallback')
    expect(buildSteps.indexOf(policy)).toBeLessThan(buildSteps.indexOf(signPathStep))
    expect(policy.id).toBe('policy')
    expect(policy.run).toContain('node scripts/desktop-release-gates.mjs signpath-fallback "$SIGNPATH_SIGNING_POLICY"')
    expect(signPathStep['continue-on-error']).toBe("${{ steps.policy.outputs.fallback == 'true' }}")
    expect(replaceStep.env.SIGNPATH_FALLBACK).toBe('${{ steps.policy.outputs.fallback }}')
    expect(readFileSync(workflowPath, 'utf8')).not.toMatch(/==\s*'test-signing'/)
    expect(fallback.if).toContain("steps.signpath.outcome == 'failure'")
    expect(fallback.run).toContain('GITHUB_STEP_SUMMARY')
    expect(replaceStep.if).toContain("steps.signpath.outcome == 'success'")
  })

  it('uploads no updater manifest from the parallel build legs', () => {
    // Every leg read-merge-replaced the same latest.json: desktop-v0.1.12's Intel leg 404'd.
    expect(step(workflow().jobs.build.steps, 'Build and upload with tauri-action').with.includeUpdaterJson).toBe(false)
  })

  it('bumps the Homebrew tap only after a real publish, with a tap-scoped release-app token, and skips with a warning without one', () => {
    const doc = workflow(homebrewPath)
    const job = doc.jobs['homebrew-tap']
    const mint = step(job.steps, 'Mint the tap token')
    const status = step(job.steps, 'Homebrew tap status')
    const bump = step(job.steps, 'Bump Casks/cezar.rb')
    const releasePin = readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8').match(/uses: (actions\/create-github-app-token@\S+)/)[1]

    expect(doc.on).toEqual({ release: { types: ['published'] } })
    expect(job.environment).toBe('desktop-release')
    expect(job.if).toBe("${{ !github.event.repository.fork && startsWith(github.event.release.tag_name, 'desktop-v') && !github.event.release.prerelease && contains(github.event.release.assets.*.name, 'cezar-macos-aarch64.dmg') }}")
    expect(doc.permissions).toEqual({ contents: 'read' })
    expect(job.permissions).toBeUndefined()
    expect(mint.uses).toBe(releasePin)
    expect(mint['continue-on-error']).toBe(true)
    expect(mint.with).toEqual({
      'client-id': '${{ vars.RELEASE_APP_CLIENT_ID }}',
      'private-key': '${{ steps.release_app.outputs.RELEASE_APP_PRIVATE_KEY }}',
      owner: 'open-mercato',
      repositories: 'homebrew-tap',
      'permission-contents': 'write',
    })
    expect(status.env.MINTED).toBe("${{ steps.app-token.outputs.token != '' }}")
    expect(status.run).toContain('install the release app on open-mercato/homebrew-tap')
    for (const s of job.steps.slice(3)) expect(s.if).toBe("steps.tap.outputs.token == 'true'")
    expect(bump.env.TAP_TOKEN).toBe('${{ steps.app-token.outputs.token }}')
    expect(readFileSync(homebrewPath, 'utf8')).not.toContain('HOMEBREW_TAP_TOKEN')
    expect(bump.run).toContain('--branch main')
    expect(bump.run).toContain('open-mercato/homebrew-tap.git')
    expect(bump.run).toContain('node packages/desktop/scripts/bump-homebrew-cask.mjs tap/Casks/cezar.rb "$VERSION" "$ARM" "$INTEL" $BINARIES')
    expect(bump.run).toContain('[ -x packages/desktop/src-tauri/resources/bin/cez ] && BINARIES="--binaries"')
    expect(step(job.steps, 'Check out repository').with['sparse-checkout']).toContain('packages/desktop/src-tauri/resources/bin')
    expect(bump.run).toContain('git push origin HEAD:main')
  })

  it('records each leg\'s signing outcome under its own job output', () => {
    const build = workflow().jobs.build
    const trust = step(build.steps, 'Record the signing outcome')

    expect(build.outputs).toEqual({
      windows: '${{ steps.trust.outputs.windows }}',
      macos_aarch64: '${{ steps.trust.outputs.macos_aarch64 }}',
      macos_x86_64: '${{ steps.trust.outputs.macos_x86_64 }}',
    })
    expect(trust.id).toBe('trust')
    expect(trust.env.KEY).toContain("'windows'")
    expect(trust.env.KEY).toContain("'macos_aarch64'")
    expect(trust.env.KEY).toContain("'macos_x86_64'")
    expect(trust.env.SIGNPATH_OUTCOME).toBe('${{ steps.signpath.outcome }}')
    expect(trust.env.AUTHENTICODE).toBe('${{ steps.placed.outputs.authenticode }}')
    expect(trust.env.SIGNPATH_SIGNING_POLICY).toBeUndefined()
    expect(step(build.steps, 'Put the signed installer in place').id).toBe('placed')
    expect(trust.run).toContain('STATE=$(node scripts/desktop-release-gates.mjs windows-state "$SIGNPATH_OUTCOME" "$AUTHENTICODE")')
    // codesign and spctl are captured to files first: no pipe into `grep -q` under pipefail.
    expect(trust.run).toContain('codesign -dv --verbose=2 "${apps[0]}" > codesign-info.txt 2>&1')
    expect(trust.run).toContain('spctl -a -vv -t exec "${apps[0]}" > gatekeeper-info.txt 2>&1 || true')
    expect(trust.run).toContain('STATE=$(node scripts/desktop-release-gates.mjs macos-state "$HAS_APPLE" codesign-info.txt gatekeeper-info.txt)')
    expect(trust.run).not.toMatch(/\|\s*grep -q/)
    // After every check that can fail the leg.
    expect(build.steps.indexOf(trust)).toBeGreaterThan(build.steps.indexOf(step(build.steps, 'Put the signed installer in place')))
    expect(build.steps.indexOf(trust)).toBeGreaterThan(build.steps.indexOf(step(build.steps, "Verify the macOS bundle's signature")))
  })

  it('refuses to publish an untrusted build, and keeps an allowed one off every public surface', () => {
    const doc = workflow()
    const publish = doc.jobs.draft
    const trust = step(publish.steps, 'Check how every installer was signed')
    const release = step(publish.steps, 'Take left-out platforms off the draft and write the release plan')

    expect(doc.on.workflow_dispatch.inputs.allow_untrusted).toMatchObject({ type: 'boolean', default: false })
    expect(doc.on.workflow_dispatch.inputs.skip_untrusted_platforms).toMatchObject({ type: 'boolean', default: true })
    expect(publish.steps.indexOf(trust)).toBe(1)
    expect(trust.env).toMatchObject({
      WINDOWS: '${{ needs.build.outputs.windows }}',
      MACOS_AARCH64: '${{ needs.build.outputs.macos_aarch64 }}',
      MACOS_X86_64: '${{ needs.build.outputs.macos_x86_64 }}',
      ALLOW_UNTRUSTED: '${{ inputs.allow_untrusted }}',
      SKIP_UNTRUSTED: "${{ github.event_name == 'push' || inputs.skip_untrusted_platforms }}",
    })
    expect(trust.run).toContain('PLAN=$(node packages/desktop/scripts/desktop-release-gates.mjs publish-plan "$WINDOWS" "$MACOS_AARCH64" "$MACOS_X86_64" "$SKIP_UNTRUSTED")')
    // Only the gate's two stable answers mean a stable release; anything else is untrusted.
    expect(trust.run).toMatch(/stable\) TRUSTED=true ;;\n\s*stable:\*\) TRUSTED=true; EXCLUDED=\$\{PLAN#stable:\} ;;\n\s*\*\) TRUSTED=false ;;/)
    expect(trust.run).toContain('echo "excluded=$EXCLUDED" >> "$GITHUB_OUTPUT"')
    expect(trust.run).toContain('left out — not release-signed')
    expect(trust.run).toMatch(/else\n\s*echo "::error::refusing to publish[^\n]*\n[^\n]*\n\s*exit 1/)
    expect(trust.run).toContain('GITHUB_STEP_SUMMARY')
    expect(trust.run).toContain('| Windows | ${WINDOWS:-unknown} |')

    // The plan, the only thing the signing script publishes from, comes after the refusal.
    expect(publish.steps.indexOf(release)).toBeGreaterThan(publish.steps.indexOf(trust))
    expect(release.env.TRUSTED).toBe('${{ steps.trust.outputs.trusted }}')
    expect(release.env.EXCLUDED).toBe('${{ steps.trust.outputs.excluded }}')
    expect(release.run).toContain('release-plan "$VERSION" "$GITHUB_SHA" "$TRUSTED" "$EXCLUDED" > desktop-release-plan.json')
    const names = publish.steps.map(item => item.name)
    expect(names.slice(-3)).toEqual(['Attest the release plan', 'Upload the release plan', 'Write workflow summary'])
  })

  // The step's own script, run as Actions runs it (`bash -e`), against a stub `gh` on PATH.
  describe.skipIf(process.platform === 'win32')('removing a left-out platform (run, not matched)', () => {
    const GH_STUB = `#!/usr/bin/env bash
echo "gh $*" >> "$GH_LOG"
case "$1 $2" in
  "release view") [ -n "$GH_FAIL_VIEW" ] && { echo "HTTP 502: Bad Gateway" >&2; exit 1; }; cat "$GH_ASSETS" ;;
  "release delete-asset") [ "$4" = "$GH_STICKY" ] && exit 0
    grep -vxF "$4" "$GH_ASSETS" > "$GH_ASSETS.tmp" || true; mv "$GH_ASSETS.tmp" "$GH_ASSETS" ;;
esac
`
    const ASSETS = ['Cezar_9.9.9_x64-setup.exe', 'Cezar_9.9.9_x64-setup.exe.sig', 'cezar-windows-x86_64-setup.exe', 'cezar-windows-x86_64-setup.exe.sha256', 'Cezar_9.9.9_aarch64.dmg', 'cezar-macos-aarch64.dmg', 'Cezar_9.9.9_amd64.AppImage']

    function planStep({ failView = false, sticky = '', node } = {}) {
      const dir = mkdtempSync(path.join(tmpdir(), 'desktop-publish-'))
      try {
        const bin = path.join(dir, 'bin')
        mkdirSync(bin)
        writeFileSync(path.join(bin, 'gh'), GH_STUB, { mode: 0o755 })
        if (node) writeFileSync(path.join(bin, 'node'), node, { mode: 0o755 })
        writeFileSync(path.join(dir, 'assets'), `${ASSETS.join('\n')}\n`)
        writeFileSync(path.join(dir, 'log'), '')
        const script = path.join(dir, 'step.sh')
        writeFileSync(script, step(workflow().jobs.draft.steps, 'Take left-out platforms off the draft and write the release plan').run.replaceAll('desktop-release-plan.json', '"$PLAN"'))
        const result = spawnSync('bash', ['-e', script], {
          cwd: root,
          encoding: 'utf8',
          env: {
            PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
            GH_LOG: path.join(dir, 'log'), GH_ASSETS: path.join(dir, 'assets'), GH_STICKY: sticky, GH_FAIL_VIEW: failView ? '1' : '',
            TAG: 'desktop-v9.9.9', REPO: 'example/repo', VERSION: '9.9.9', GITHUB_SHA: 'c'.repeat(40), PLAN: path.join(dir, 'plan'), TRUSTED: 'true', EXCLUDED: 'windows',
          },
        })
        const left = readFileSync(path.join(dir, 'assets'), 'utf8').split('\n').filter(Boolean)
        const plan = result.status === 0 ? JSON.parse(readFileSync(path.join(dir, 'plan'), 'utf8')) : null
        return { ...result, left, plan }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }

    it('removes every Windows asset and then writes the plan', () => {
      const run = planStep()
      expect(run.status).toBe(0)
      expect(run.left).toEqual(['Cezar_9.9.9_aarch64.dmg', 'cezar-macos-aarch64.dmg', 'Cezar_9.9.9_amd64.AppImage'])
      expect(run.plan).toEqual({ version: '9.9.9', commit: 'c'.repeat(40), stable: true, excluded: ['windows'] })
    })

    it('stops without a plan when the asset listing fails', () => {
      const run = planStep({ failView: true })
      expect(run.status).not.toBe(0)
      expect(run.left).toEqual(ASSETS)
      expect(run.plan).toBeNull()
    })

    it('stops without a plan when an asset survives its deletion', () => {
      const run = planStep({ sticky: 'cezar-windows-x86_64-setup.exe' })
      expect(run.status).toBe(1)
      expect(run.stdout).toContain('::error::windows assets are still on desktop-v9.9.9 after removal (cezar-windows-x86_64-setup.exe)')
      expect(run.plan).toBeNull()
    })

    it('stops without a plan when grep fails on the pattern instead of reading it as no match', () => {
      const run = planStep({ node: "#!/usr/bin/env bash\necho '('\n" })
      expect(run.status).not.toBe(0)
      expect(run.left).toEqual(ASSETS)
      expect(run.plan).toBeNull()
    })
  })

  it('lets an explicit allow_untrusted win over the per-platform default: a prerelease, never stable', () => {
    const trust = step(workflow().jobs.draft.steps, 'Check how every installer was signed')
    const override = trust.run.indexOf('if [ "$PLAN" != "stable" ] && [ "$ALLOW_UNTRUSTED" = "true" ]; then PLAN=untrusted; fi')
    expect(override).toBeGreaterThan(trust.run.indexOf('PLAN=$(node'))
    expect(override).toBeLessThan(trust.run.indexOf('case "$PLAN" in'))

    const run = (allowUntrusted, windows = 'test-signed') => {
      const dir = mkdtempSync(path.join(tmpdir(), 'desktop-trust-'))
      try {
        const outputs = path.join(dir, 'outputs')
        const script = path.join(dir, 'step.sh')
        writeFileSync(script, trust.run)
        const result = spawnSync('bash', ['-e', script], {
          cwd: root,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH, GITHUB_OUTPUT: outputs, GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
            WINDOWS: windows, MACOS_AARCH64: 'developer-id', MACOS_X86_64: 'developer-id',
            ALLOW_UNTRUSTED: allowUntrusted, SKIP_UNTRUSTED: 'true',
          },
        })
        return { status: result.status, outputs: readFileSync(outputs, 'utf8') }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    // allow_untrusted with the default skip_untrusted_platforms: a prerelease that keeps every platform.
    expect(run('true')).toEqual({ status: 0, outputs: 'trusted=false\nexcluded=\n' })
    // Without it, the default ships the trusted platforms as the stable release.
    expect(run('false')).toEqual({ status: 0, outputs: 'trusted=true\nexcluded=windows\n' })
    // A fully trusted build stays stable whatever allow_untrusted says.
    expect(run('true', 'trusted')).toEqual({ status: 0, outputs: 'trusted=true\nexcluded=\n' })
  })

  it('never re-releases a published version in place', () => {
    const create = step(workflow().jobs.prepare.steps, 'Create the draft release').run

    expect(create).toContain('gh release view "$TAG" --json isDraft -q .isDraft')
    const refuse = create.indexOf('elif [ "$IS_DRAFT" = "false" ]; then')
    expect(refuse).toBeGreaterThanOrEqual(0)
    expect(create.slice(refuse, create.indexOf('elif', refuse + 5))).toContain('exit 1')
    expect(refuse).toBeLessThan(create.indexOf('gh release create'))
    // The tag push that publishing a manual run's draft causes builds nothing.
    const push = create.slice(create.indexOf('if [ "$IS_DRAFT" = "false" ] && [ "$EVENT" = "push" ]; then'), refuse)
    expect(push).toContain('echo "published=true" >> "$GITHUB_OUTPUT"')
    expect(workflow().jobs.build.if).toBe("needs.prepare.outputs.published != 'true'")
    // A reused draft loses the plan an earlier run wrote for it.
    expect(create).toContain('gh release delete-asset "$TAG" desktop-release-plan.json --yes')
    // A reused draft is published at the commit this run built, not an earlier run's.
    const reuse = create.indexOf('elif [ "$IS_DRAFT" = "true" ]; then')
    expect(create.slice(reuse, create.indexOf('else', reuse + 5))).toContain('gh release edit "$TAG" --target "$GITHUB_SHA"')
  })

  it('starts a manual run only from main or a desktop tag, and keeps signing secrets in the desktop-release environment', () => {
    const doc = workflow()
    const guard = doc.jobs.prepare.steps[0]

    expect(guard.name).toBe('Check the ref a manual run starts from')
    expect(guard.if).toBe("github.event_name == 'workflow_dispatch'")
    expect(guard.run).toContain('refs/heads/main|refs/tags/desktop-v*)')
    expect(guard.run).toMatch(/\*\) echo "::error::[^\n]*; exit 1 ;;/)
    // Every job that reads a signing or release-app secret, and only those.
    const source = readFileSync(workflowPath, 'utf8')
    for (const [id, job] of Object.entries(doc.jobs)) {
      const usesSecrets = /secrets\.(?!GITHUB_TOKEN)/.test(JSON.stringify(job))
      expect([id, job.environment]).toEqual([id, usesSecrets ? 'desktop-release' : undefined])
    }
    expect(source).toContain('environment: desktop-release')
  })

  it('refuses to release a shell without a usable updater public key', () => {
    const steps = workflow().jobs.prepare.steps
    const check = step(steps, 'Check the updater public key')
    expect(check.run).toBe('node scripts/updater-key.mjs check src-tauri/tauri.conf.json')
    expect(steps.indexOf(check)).toBeLessThan(steps.indexOf(step(steps, 'Create the draft release')))
  })
})

describe('desktop release gates (run, not matched)', () => {
  it('falls back from SignPath only under the exact, case-sensitive test-signing slug', () => {
    expect(signpathFallback('test-signing')).toBe(true)
    for (const slug of ['Test-Signing', 'TEST-SIGNING', 'test-signing ', 'release-signing', 'release', '']) {
      expect([slug, signpathFallback(slug)]).toEqual([slug, false])
    }
  })

  it('trusts a Windows installer only when SignPath succeeded and Authenticode says Valid', () => {
    expect(windowsState('success', 'Valid')).toBe('trusted')
    // A test certificate, whatever the slug was, is never trusted.
    for (const status of ['UnknownError', 'NotTrusted', 'HashMismatch', 'NotSigned', 'valid', '']) {
      expect([status, windowsState('success', status)]).toEqual([status, 'test-signed'])
    }
    for (const outcome of ['failure', 'skipped', 'cancelled', '']) {
      expect(windowsState(outcome, 'Valid')).toBe('unsigned')
    }
  })

  it('records developer-id only for a Developer ID authority that Gatekeeper reports notarized', () => {
    expect(macosState('true', DEVELOPER_ID_CODESIGN, NOTARIZED)).toBe('developer-id')
    expect(macosState('true', ADHOC_CODESIGN, NOTARIZED)).toBe('ad-hoc')
    expect(macosState('true', DEVELOPER_ID_CODESIGN, SIGNED_NOT_NOTARIZED)).toBe('ad-hoc')
    expect(macosState('true', DEVELOPER_ID_CODESIGN, '')).toBe('ad-hoc')
    expect(macosState('false', DEVELOPER_ID_CODESIGN, NOTARIZED)).toBe('ad-hoc')
    expect(macosState('true', 'Authority=Apple Development: someone (XYZ)', NOTARIZED)).toBe('ad-hoc')
    expect(macosState('true', '', '')).toBe('ad-hoc')
  })

  it('publishes as trusted only when every leg is, and treats a missing leg as untrusted', () => {
    expect(publishTrusted('trusted', 'developer-id', 'developer-id')).toBe(true)
    expect(publishTrusted('test-signed', 'developer-id', 'developer-id')).toBe(false)
    expect(publishTrusted('unsigned', 'developer-id', 'developer-id')).toBe(false)
    expect(publishTrusted('trusted', 'ad-hoc', 'developer-id')).toBe(false)
    expect(publishTrusted('trusted', 'developer-id', 'ad-hoc')).toBe(false)
    expect(publishTrusted('trusted', 'developer-id', '')).toBe(false)
    expect(publishTrusted('', '', '')).toBe(false)
  })

  it('plans a stable release without one untrusted platform only when asked, and never without both', () => {
    expect(publishPlan('trusted', 'developer-id', 'developer-id', 'false')).toBe('stable')
    expect(publishPlan('trusted', 'developer-id', 'developer-id', 'true')).toBe('stable')
    // The default fails closed exactly as before.
    expect(publishPlan('test-signed', 'developer-id', 'developer-id', 'false')).toBe('untrusted')
    expect(publishPlan('test-signed', 'developer-id', 'developer-id', '')).toBe('untrusted')
    expect(publishPlan('test-signed', 'developer-id', 'developer-id', 'TRUE')).toBe('untrusted')
    expect(publishPlan('test-signed', 'developer-id', 'developer-id', 'true')).toBe('stable:windows')
    expect(publishPlan('unsigned', 'developer-id', 'developer-id', 'true')).toBe('stable:windows')
    expect(publishPlan('', 'developer-id', 'developer-id', 'true')).toBe('stable:windows')
    // macOS is one platform: one ad-hoc architecture leaves both out.
    expect(publishPlan('trusted', 'developer-id', 'ad-hoc', 'true')).toBe('stable:macos')
    expect(publishPlan('trusted', '', 'developer-id', 'true')).toBe('stable:macos')
    // Nothing gated is trusted: no stable release, only Linux would be left.
    expect(publishPlan('test-signed', 'ad-hoc', 'developer-id', 'true')).toBe('untrusted')
    expect(publishPlan('', '', '', 'true')).toBe('untrusted')
  })

  it('names every asset of a left-out platform and keeps it off the rolling list', () => {
    const assets = [
      'Cezar_0.1.20_x64-setup.exe', 'Cezar_0.1.20_x64-setup.exe.sig', 'cezar-windows-x86_64-setup.exe', 'cezar-windows-x86_64-setup.exe.sha256',
      'Cezar_aarch64.app.tar.gz', 'Cezar_aarch64.app.tar.gz.sig', 'Cezar_x64.app.tar.gz', 'Cezar_0.1.20_aarch64.dmg', 'Cezar_0.1.20_x64.dmg',
      'cezar-macos-aarch64.dmg', 'cezar-macos-aarch64.dmg.sha256', 'cezar-macos-x86_64.dmg',
      'Cezar_0.1.20_amd64.AppImage', 'Cezar_0.1.20_amd64.AppImage.sig', 'Cezar_0.1.20_amd64.deb', 'cezar-linux-x86_64.deb.sha256',
      'cezar-linux-x86_64.pkg.tar.zst', 'desktop-latest.json',
    ]
    const matching = platform => assets.filter(name => new RegExp(platformAssets(platform)).test(name))
    expect(matching('windows')).toEqual(assets.slice(0, 4))
    expect(matching('macos')).toEqual(assets.slice(4, 12))
    expect(() => platformAssets('linux')).toThrow(/not a gated platform/)

    const all = rollingAssets()
    expect(all).toHaveLength(6)
    expect(rollingAssets(['windows'])).toEqual(all.filter(name => name !== 'cezar-windows-x86_64-setup.exe'))
    expect(rollingAssets(['macos'])).toEqual(all.filter(name => !name.startsWith('cezar-macos-')))
    expect(() => rollingAssets(['linux'])).toThrow(/not a gated platform/)
  })

  it('writes a release plan only from a version, a commit, a decision and gated platforms', () => {
    const commit = 'c'.repeat(40)
    expect(JSON.parse(gate('release-plan', '0.1.20', commit, 'true', 'windows').stdout)).toEqual({ version: '0.1.20', commit, stable: true, excluded: ['windows'] })
    expect(JSON.parse(gate('release-plan', '0.1.20', commit, 'false', '').stdout)).toEqual({ version: '0.1.20', commit, stable: false, excluded: [] })
    for (const args of [['', commit, 'true', ''], ['0.1.20', 'main', 'true', ''], ['0.1.20', commit, '', ''], ['0.1.20', commit, 'true', 'linux']]) {
      expect(gate('release-plan', ...args).status).toBe(2)
    }
    expect(() => releasePlan({})).toThrow(/not a version/)
  })

  it('reads back the title it writes, refuses downgrades, and throws on a title it did not write', () => {
    expect(rollingTitle('0.1.17')).toBe('cezar desktop (latest: v0.1.17)')
    for (const version of ['0.1.17', '1.2.3', '0.2.0-rc.1']) expect(rollingVersion(rollingTitle(version))).toBe(version)
    expect(rollingDecision('0.1.16', rollingTitle('0.1.17'))).toBe('skip')
    expect(rollingDecision('0.1.17', rollingTitle('0.1.17'))).toBe('update')
    expect(rollingDecision('0.1.18', rollingTitle('0.1.17'))).toBe('update')
    for (const title of ['', 'cezar desktop', 'cezar desktop (latest: 0.1.17)', 'Cezar Desktop (latest: v0.1.17)']) {
      expect(() => rollingDecision('0.1.18', title)).toThrow(/cannot read the version/)
    }
  })

  it('runs as the workflow calls it, and fails the step on bad input instead of answering', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'desktop-gates-'))
    try {
      writeFileSync(path.join(dir, 'codesign.txt'), DEVELOPER_ID_CODESIGN)
      writeFileSync(path.join(dir, 'adhoc.txt'), ADHOC_CODESIGN)
      writeFileSync(path.join(dir, 'gatekeeper.txt'), NOTARIZED)
      const run = (...args) => execFileSync(process.execPath, [gatesPath, ...args], { encoding: 'utf8' }).trim()

      expect(run('signpath-fallback', 'test-signing')).toBe('true')
      expect(run('signpath-fallback', 'Test-Signing')).toBe('false')
      expect(run('windows-state', 'success', 'Valid')).toBe('trusted')
      expect(run('windows-state', 'success', 'UnknownError')).toBe('test-signed')
      expect(run('windows-state', '', '')).toBe('unsigned')
      expect(run('macos-state', 'true', path.join(dir, 'codesign.txt'), path.join(dir, 'gatekeeper.txt'))).toBe('developer-id')
      expect(run('macos-state', 'true', path.join(dir, 'adhoc.txt'), path.join(dir, 'gatekeeper.txt'))).toBe('ad-hoc')
      expect(run('publish-trust', 'trusted', 'developer-id', 'developer-id')).toBe('true')
      expect(run('publish-trust', 'test-signed', 'developer-id', 'developer-id')).toBe('false')
      expect(run('rolling-decision', '0.1.16', 'cezar desktop (latest: v0.1.17)')).toBe('skip')
      expect(run('publish-plan', 'test-signed', 'developer-id', 'developer-id', 'true')).toBe('stable:windows')
      expect(run('publish-plan', 'test-signed', 'developer-id', 'developer-id', 'false')).toBe('untrusted')
      expect(run('rolling-assets', '')).toBe(rollingAssets().join(' '))
      expect(run('rolling-assets', 'windows')).toBe(rollingAssets(['windows']).join(' '))
      expect(gate('platform-assets', 'linux').status).toBe(2)

      const unreadable = gate('rolling-decision', '0.1.18', 'something else')
      expect(unreadable.status).toBe(2)
      expect(unreadable.stdout).toBe('')
      expect(gate('macos-state', 'true', path.join(dir, 'missing.txt'), path.join(dir, 'gatekeeper.txt')).status).toBe(2)
      expect(gate('no-such-command').status).toBe(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
