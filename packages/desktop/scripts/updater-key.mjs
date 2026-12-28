#!/usr/bin/env node
// Reads and checks the Tauri updater's minisign keys and signatures, public halves only.
//   node updater-key.mjs check <tauri.conf.json>   → exit 1 while `plugins.updater.pubkey` is not a key
import { createHash, createPublicKey, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex')

// Tauri stores the whole minisign file, base64-encoded once more.
function minisignLines(text) {
  return Buffer.from(text.trim(), 'base64').toString('utf8').split('\n').map(line => line.trimEnd())
}

/** `pubkey` as tauri.conf.json holds it → { id, key }. Throws on anything else. */
export function parsePublicKey(pubkey) {
  const raw = Buffer.from(minisignLines(String(pubkey))[1] ?? '', 'base64')
  if (raw.length !== 42 || raw.subarray(0, 2).toString() !== 'Ed') throw new Error('not a Tauri updater public key')
  return {
    id: Buffer.from(raw.subarray(2, 10)).reverse().toString('hex').toUpperCase(),
    key: createPublicKey({ key: Buffer.concat([ED25519_SPKI, raw.subarray(10)]), format: 'der', type: 'spki' }),
  }
}

/** Throws unless `signature` (a `.sig` file's text) is `pubkey`'s signature over `content`. */
export function verifySignature(pubkey, signature, content) {
  const { id, key } = parsePublicKey(pubkey)
  const [, body = '', trusted = '', global = ''] = minisignLines(signature)
  const raw = Buffer.from(body, 'base64')
  if (raw.length !== 74 || !trusted.startsWith('trusted comment: ')) throw new Error('not a Tauri updater signature')
  const signer = Buffer.from(raw.subarray(2, 10)).reverse().toString('hex').toUpperCase()
  if (signer !== id) throw new Error(`signed with key ${signer}, expected ${id}`)
  const prehashed = raw.subarray(0, 2).toString() === 'ED'
  const signed = prehashed ? createHash('blake2b512').update(content).digest() : content
  const comment = Buffer.from(trusted.slice('trusted comment: '.length))
  if (!verify(null, signed, key, raw.subarray(10)) || !verify(null, Buffer.concat([raw.subarray(10), comment]), key, Buffer.from(global, 'base64'))) {
    throw new Error(`the signature does not match key ${id}`)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, file] = process.argv.slice(2)
  try {
    if (command !== 'check' || !file) throw new Error('usage: updater-key.mjs check <tauri.conf.json>')
    console.log(`updater public key ${parsePublicKey(JSON.parse(readFileSync(file, 'utf8')).plugins.updater.pubkey).id}`)
  } catch (error) {
    console.error(`::error::${file ?? ''}: ${error.message} — paste the public half of the updater key into plugins.updater.pubkey (docs/desktop-release.md)`)
    process.exit(1)
  }
}
