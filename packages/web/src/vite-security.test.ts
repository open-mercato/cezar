import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build, version } from 'vite'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const lock = JSON.parse(readFileSync(resolve(__dirname, '../../../package-lock.json'), 'utf8')) as {
  packages: Record<string, { version?: string; devDependencies?: Record<string, string> }>
}
const manifest = JSON.parse(readFileSync(resolve(__dirname, '../package.json'), 'utf8')) as {
  devDependencies: { vite: string }
}

// Dependabot 147 and 43–47 share this dependency. 8.1.7 is patched for all six.
function expectPatched(versionString: string): void {
  expect(versionString).toMatch(/^8\.\d+\.\d+$/)
  const [, minor = 0, patch = 0] = versionString.split('.').map(Number)
  expect(minor > 1 || (minor === 1 && patch >= 7), `Vite ${versionString} must be >=8.1.7 <9`).toBe(true)
}

describe('Vite security resolution', () => {
  it('requires a patched minimum in both the manifest and workspace lock metadata', () => {
    expect(manifest.devDependencies.vite).toMatch(/^\^8\./)
    expectPatched(manifest.devDependencies.vite.slice(1))
    expect(lock.packages['packages/web']?.devDependencies?.vite).toBe(manifest.devDependencies.vite)
  })

  it('keeps every locked Vite copy outside the vulnerable range', () => {
    const copies = Object.entries(lock.packages).filter(([path]) => /(^|\/)node_modules\/vite$/.test(path))
    expect(copies.length).toBeGreaterThan(0)
    for (const [, entry] of copies) expectPatched(entry.version ?? '')
  })

  it('executes the patched installed copy selected by the workspace', () => {
    const installed = JSON.parse(readFileSync(require.resolve('vite/package.json'), 'utf8')) as { version: string }
    expectPatched(installed.version)
    expect(version).toBe(installed.version)
    expect(lock.packages['node_modules/vite']?.version).toBe(installed.version)
  })

  it('still transforms and bundles a TypeScript entry without starting a server', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cezar-vite-security-'))
    try {
      const entry = join(root, 'entry.ts')
      writeFileSync(entry, 'export const answer: number = 42\n')
      const result = await build({
        root,
        configFile: false,
        logLevel: 'silent',
        build: { write: false, minify: false, lib: { entry, formats: ['es'], fileName: 'entry' } },
      })
      const bundles = Array.isArray(result) ? result : [result]
      const chunks = bundles.flatMap((bundle) => 'output' in bundle ? bundle.output : [])
        .filter((output) => output.type === 'chunk')
      expect(chunks).toHaveLength(1)
      expect(chunks[0]?.code).toContain('42')
      expect(chunks[0]?.code).toContain('export')
      expect(chunks[0]?.code).not.toContain(': number')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 15_000)
})
