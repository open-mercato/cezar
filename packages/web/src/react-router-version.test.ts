import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = resolve(webRoot, '../..')
const require = createRequire(resolve(webRoot, 'package.json'))

/** First 7.x release that includes the GHSA-x8j4-g9rr-8j87 fix. */
const PATCHED_FLOOR = '7.18.3'

function parseSemver(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!match?.[1] || !match[2] || !match[3]) throw new Error(`expected x.y.z, got ${version}`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function gte(version: string, floor: string): boolean {
  const [leftMajor, leftMinor, leftPatch] = parseSemver(version)
  const [rightMajor, rightMinor, rightPatch] = parseSemver(floor)
  if (leftMajor !== rightMajor) return leftMajor > rightMajor
  if (leftMinor !== rightMinor) return leftMinor > rightMinor
  return leftPatch >= rightPatch
}

function declaredFloor(range: string): string {
  const match = /^(?:\^|~|>=)?(\d+\.\d+\.\d+)$/.exec(range.trim())
  if (!match?.[1]) throw new Error(`unsupported react-router range: ${range}`)
  return match[1]
}

describe('react-router GHSA-x8j4-g9rr-8j87', () => {
  it('declares a range that excludes affected 7.x releases', () => {
    const manifest = JSON.parse(readFileSync(resolve(webRoot, 'package.json'), 'utf8')) as {
      dependencies: { 'react-router': string }
    }
    const range = manifest.dependencies['react-router']
    expect(gte(declaredFloor(range), PATCHED_FLOOR)).toBe(true)
    expect(gte('7.18.1', declaredFloor(range))).toBe(false)
    expect(gte('7.18.2', declaredFloor(range))).toBe(false)
  })

  it('locks and installs a patched 7.x copy for the cockpit bundle', () => {
    const lock = JSON.parse(readFileSync(resolve(repoRoot, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string }>
    }
    const locked = lock.packages['node_modules/react-router']?.version
    expect(locked).toBeDefined()
    expect(gte(locked!, PATCHED_FLOOR)).toBe(true)
    expect(locked!.startsWith('7.')).toBe(true)

    const installed = require('react-router/package.json') as { version: string }
    expect(installed.version).toBe(locked)
    expect(gte(installed.version, PATCHED_FLOOR)).toBe(true)
  })
})
