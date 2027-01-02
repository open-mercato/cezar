import { canonicalLang, langForPath } from './highlighter'

/** Shebang interpreter → highlighter fence language. Anything else stays plain (never a guess). */
const INTERPRETERS: Record<string, string> = {
  node: 'typescript',
  deno: 'typescript',
  bun: 'typescript',
  tsx: 'typescript',
  'ts-node': 'typescript',
  bash: 'shellscript',
  sh: 'shellscript',
  zsh: 'shellscript',
  dash: 'shellscript',
  python: 'python',
  python3: 'python',
}

/** The interpreter a `#!` line names: `#!/bin/bash`, `#!/usr/bin/env python3`, `#!/usr/bin/env -S node --x`. */
function shebangInterpreter(content: string): string | null {
  if (!content.startsWith('#!')) return null
  const end = content.indexOf('\n')
  const words = content.slice(2, end === -1 ? undefined : end).trim().split(/\s+/)
  let program = words.shift() ?? ''
  if (program.slice(program.lastIndexOf('/') + 1) === 'env') {
    // Skip env's own flags (`-S`, `-i`, `-u NAME`) and VAR=value assignments.
    while (words.length) {
      const word = words[0]!
      if (word === '-u') words.splice(0, 2)
      else if (word.startsWith('-') || word.includes('=')) words.shift()
      else break
    }
    program = words[0] ?? ''
  }
  const name = program.slice(program.lastIndexOf('/') + 1)
  return name || null
}

/** A script's highlighter language: its extension first, then its shebang, else null (plain). */
export function langForScript(path: string, content: string): string | null {
  const byPath = langForPath(path)
  if (byPath) return byPath
  const interpreter = shebangInterpreter(content)
  const lang = interpreter ? INTERPRETERS[interpreter] : undefined
  return lang ? canonicalLang(lang) : null
}
