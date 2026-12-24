#!/usr/bin/env python3
"""Merge open questions that build tasks added on their branches into OPEN-QUESTIONS.md.

Usage: python3 sync_questions.py [--no-fetch]

Reads OPEN-QUESTIONS.md from origin/cez/new-view-preview and from every `cez/...` branch named in that branch's
STACK.md, and appends each question whose id is not here yet, with `- from: <branch>` added when missing.
Questions are matched by id only; answers and edits stay in this file. Prints what it merged.
"""
import pathlib
import re
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
SPEC = HERE.parent
FILE = SPEC / 'OPEN-QUESTIONS.md'
REL = '.ai/specs/2026-11-26-manager-workspace'
INTEGRATION = 'cez/new-view-preview'


def git(*args):
    r = subprocess.run(['git', *args], cwd=SPEC, capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def sections(text):
    """Split into (id, block) pairs, skipping fenced examples."""
    out, cur, fence = [], None, False
    for line in text.split('\n'):
        if line.startswith('```'):
            fence = not fence
        if not fence and line.startswith('## ') and ' · ' in line:
            cur = [line.split(' · ', 1)[0][3:].strip(), [line]]
            out.append(cur)
        elif cur is not None and not fence:
            cur[1].append(line)
    return [(i, '\n'.join(b).rstrip() + '\n') for i, b in out]


def main():
    if '--no-fetch' not in sys.argv:
        git('fetch', '-q', 'origin')
    branches = [INTEGRATION]
    stack = git('show', f'origin/{INTEGRATION}:{REL}/STACK.md')
    if stack is None:
        print(f'note: no STACK.md on origin/{INTEGRATION} (branch or file missing)')
    else:
        branches = list(dict.fromkeys(branches + re.findall(r'\bcez/[\w./-]+', stack)))
    here = FILE.read_text()
    known = {i for i, _ in sections(here)}
    added, missing = [], []
    for br in branches:
        text = git('show', f'origin/{br}:{REL}/OPEN-QUESTIONS.md')
        if not text:
            missing.append(br)
            continue
        for qid, block in sections(text):
            if qid in known or qid.startswith('<'):
                continue
            if '\n- from:' not in block:
                block = block.replace('\n', f'\n- from: {br}\n', 1)
            here = here.rstrip() + '\n\n' + block
            known.add(qid)
            added.append((qid, br))
    if added:
        FILE.write_text(here)
    for qid, br in added:
        print(f'merged {qid} from {br}')
    read = [b for b in branches if b not in missing]
    print(f'{len(added)} new; branches read: {", ".join(read) or "none"}')
    if missing:
        print(f'could not read OPEN-QUESTIONS.md from: {", ".join(missing)}')


if __name__ == '__main__':
    main()
