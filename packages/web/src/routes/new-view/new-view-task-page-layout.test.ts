import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (relative: string) => readFileSync(resolve(__dirname, relative), 'utf8')

// jsdom has no layout. The overflow bug was a flex child without min-w-0 plus overflow-y-auto
// (CSS overflow pairing turns that into a page-wide horizontal scroller). Pin the containment.
describe('new-view task page containment', () => {
  it('the standalone task page fills and clips, so the shell main is not a horizontal scroller', () => {
    const src = read('new-view-task-page.tsx')
    const page = src.match(/data-slot="new-view-task-page"[^>]*className="[^"]*"/)?.[0]
    expect(src).toContain('data-fill-page')
    expect(page).toContain('min-w-0')
    expect(page).toContain('overflow-clip')
    expect(page).not.toContain('overflow-y-auto')
  })

  it('GoalTaskView shrinks and does not host a paired overflow-x scroller around the workspace', () => {
    const src = read('goal/goal-task-view.tsx')
    const root = src.match(/data-slot="goal-task-view"[^>]*className="[^"]*"/)?.[0]
    expect(root).toContain('min-w-0')
    expect(root).toContain('overflow-clip')
    expect(src).not.toMatch(/className="min-h-0 flex-1 overflow-y-auto"/)
    expect(src).toMatch(/className="min-h-0 min-w-0 flex-1 overflow-clip"/)
  })

  // item-aabe93: a task opened from a goal scrolled sideways on a 390px phone, cutting off the tab
  // row and "Start of session". main is overflow-clip on fill pages, which is not a scroll
  // container, so it needs min-w-0 or the grid item grows to the page's min-content.
  it('the shell main can shrink below a fill page, and the phone tab row scrolls inside itself', () => {
    const shell = read('new-view-shell.tsx')
    expect(shell).toMatch(/<main data-slot="main" className="[^"]*\bmin-w-0\b[^"]*has-\[\[data-fill-page\]\]:overflow-clip/)
    expect(shell).toContain('grid-cols-[minmax(0,1fr)]')
    const strip = read('../task-workspace/layout-cards.tsx')
    expect(strip).toContain("phone ? 'overflow-x-auto")
    expect(strip).toContain('data-slot="strip-fade"')
  })

  // item-fd376e: a hidden box is a scroll container script can move; scrollIntoView shifted the whole app.
  it('the shell and its grid clip instead of hiding overflow', () => {
    const shell = read('new-view-shell.tsx')
    expect(shell).toMatch(/className="flex h-dvh overflow-clip /)
    expect(shell).toMatch(/'relative grid min-w-0 flex-1 grid-cols-\[minmax\(0,1fr\)\] grid-rows-\[auto_1fr_auto\] overflow-clip'/)
    expect(shell).not.toMatch(/h-dvh overflow-hidden|grid-rows-\[auto_1fr_auto\] overflow-hidden/)
  })

  it('the session status line stays inside the pane, and the composer dock can shrink', () => {
    const items = read('../task-thread/thread-items.tsx')
    expect(items).toMatch(/data-slot="note-group-summary"[^>]*min-w-0 truncate/)
    expect(items).toMatch(/data-slot="note-line"[\s\S]*?wrap-anywhere/)
    const dock = read('../task-thread/task-composer.tsx')
    const dockTag = dock.match(/data-slot="thread-dock"[\s\S]*?className=\{cn\([\s\S]*?'[^']*'/ )?.[0]
    expect(dock).toContain("'sticky bottom-[var(--kb,0px)] z-10 min-w-0")
    expect(dock).toContain('[&>*]:min-w-0')
    expect(dockTag).toBeDefined()
  })
})
