import { describe, expect, it } from 'vitest'

import { langForScript } from './lang-for-script'

describe('langForScript', () => {
  it('prefers the extension', () => {
    expect(langForScript('gates/check.ts', '#!/bin/bash\n')).toBe('typescript')
    expect(langForScript('a/b.mjs', '')).toBe('javascript')
    expect(langForScript('run.sh', '')).toBe('shellscript')
    expect(langForScript('tool.py', '')).toBe('python')
  })

  it('falls back to the shebang', () => {
    expect(langForScript('gate', '#!/usr/bin/env node\nconsole.log(1)')).toBe('typescript')
    expect(langForScript('gate', '#!/usr/bin/env -S node --experimental-strip-types\n')).toBe('typescript')
    expect(langForScript('gate', '#!/usr/bin/env deno')).toBe('typescript')
    expect(langForScript('gate', '#!/usr/bin/env bun\n')).toBe('typescript')
    expect(langForScript('gate', '#!/usr/bin/env tsx\n')).toBe('typescript')
    expect(langForScript('gate', '#!/usr/bin/env ts-node\n')).toBe('typescript')
    expect(langForScript('gate', '#!/bin/bash\nset -e')).toBe('shellscript')
    expect(langForScript('gate', '#!/bin/sh')).toBe('shellscript')
    expect(langForScript('gate', '#! /usr/bin/zsh\n')).toBe('shellscript')
    expect(langForScript('gate', '#!/bin/dash\n')).toBe('shellscript')
    expect(langForScript('gate', '#!/usr/bin/python3\n')).toBe('python')
    expect(langForScript('gate', '#!/usr/bin/env python\n')).toBe('python')
    expect(langForScript('gate', '#!/usr/bin/env -i FOO=1 python3 -u\n')).toBe('python')
  })

  it('returns null for anything else', () => {
    expect(langForScript('gate', '')).toBeNull()
    expect(langForScript('gate', 'echo hi')).toBeNull()
    expect(langForScript('gate', '#!/usr/bin/env ruby\n')).toBeNull()
    expect(langForScript('gate', '#!/usr/bin/perl\n')).toBeNull()
    expect(langForScript('gate', '#!/usr/bin/env\n')).toBeNull()
    expect(langForScript('notes.weird', '#!/usr/bin/env ruby')).toBeNull()
    expect(langForScript('gate', ' #!/bin/bash')).toBeNull()
  })
})
