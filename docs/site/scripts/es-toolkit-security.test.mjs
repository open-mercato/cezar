import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { test } from 'node:test'

const require = createRequire(import.meta.url)

// Dependabot149 / GHSA-mc5p-3gj7-h877: the first patched release is 1.53.1.
function patched(version) {
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const [major, minor, patch] = version.split('.').map(Number)
  assert.ok(major > 1 || (major === 1 && (minor > 53 || (minor === 53 && patch >= 1))),
    `es-toolkit ${version} is below the security floor 1.53.1`)
}

test('every locked es-toolkit copy is patched', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
  const copies = Object.entries(lock.packages).filter(([path]) => path.endsWith('node_modules/es-toolkit'))
  assert.ok(copies.length > 0, 'Mermaid dependency must be present in the lockfile')
  for (const [, entry] of copies) patched(entry.version)
})

test('the installed es-toolkit selected by Mermaid is patched', () => {
  const manifest = require.resolve('es-toolkit/package.json', {
    paths: [dirname(require.resolve('mermaid'))],
  })
  patched(JSON.parse(readFileSync(manifest, 'utf8')).version)
})

test('Mermaid still parses an ordinary documentation diagram', async () => {
  const { default: mermaid } = await import('mermaid')
  const diagram = await mermaid.parse('graph TD; Tasks-->Review; Review-->Done;')
  assert.equal(diagram.diagramType, 'flowchart-v2')
})
