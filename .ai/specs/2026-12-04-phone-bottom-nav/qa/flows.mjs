// Headless walk of the prototype's flows, with screenshots: node qa/flows.mjs
import { chromium } from 'playwright-core'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const page_ = 'file://' + join(here, '..', 'prototype.html')
const shots = process.env.SHOTS || join(here, '..', 'shots')
const cache = join(homedir(), 'Library/Caches/ms-playwright')
const shell = readdirSync(cache).filter((d) => d.startsWith('chromium_headless_shell-')).sort().pop()
const exe = [join(cache, shell, 'chrome-headless-shell-mac-arm64/chrome-headless-shell'), join(cache, shell, 'chrome-mac/headless_shell')].find(existsSync)

const browser = await chromium.launch({ headless: true, executablePath: exe })
const page = await browser.newPage({ viewport: { width: 700, height: 880 }, deviceScaleFactor: 2 })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
let failed = 0
const ok = (cond, msg) => { if (!cond) { failed++; console.log('FAIL', msg) } else console.log('ok  ', msg) }
const phone = page.locator('#phone')
const shot = async (name) => { await page.waitForTimeout(450); return phone.screenshot({ path: join(shots, `${name}.png`) }) }
const tabLabel = async (id) => (await page.locator(`[data-testid=tab-${id}] .lab`).innerText()).replace(/\s*\d+$/, '').trim()
const screen = () => phone.getAttribute('data-screen')

for (const v of ['B', 'A']) {
  await page.goto(`${page_}?variant=${v}&fresh=1`)
  await page.evaluate(() => localStorage.clear())
  await page.goto(`${page_}?variant=${v}&fresh=1`)
  ok(await screen() === 'needs', `${v}: opens on For you`)
  ok((await tabLabel('needs')).startsWith('For you'), `${v}: first tab says For you`)
  ok(await page.locator('[data-testid=sec-decide]').count() === 1 && await page.locator('[data-testid=sec-try]').count() === 1 && await page.locator('[data-testid=sec-since]').count() === 1, `${v}: Decide, Try it and Since you looked`)
  const rowsNow = await page.locator('[data-testid^=need-], [data-testid^=try-]').count()
  ok(rowsNow === Number(await page.locator('[data-testid=tab-needs] .n').first().innerText()), `${v}: the badge counts Decide + Try it rows (${rowsNow})`)
  ok(await page.locator('[data-testid=need-f1]').count() === 1 && await page.locator('[data-testid=need-f2]').count() === 0, `${v}: the escalated failure shows, the one the manager retries does not`)
  ok(await page.locator('[data-testid=try-y3]').count() === 0, `${v}: a Try it row a Decide card covers is not shown twice`)
  ok(await page.locator('[data-testid=foryou] [data-testid^=item-]').count() === 0 && await page.locator('[data-testid^=need-i-]').count() === 0, `${v}: no checklist rows`)
  ok(await page.locator('[data-testid^=dig-]').count() === 4 && await page.locator('[data-testid=digest-fold]').count() === 1, `${v}: digest shows four, folds the rest`)
  ok(!/to-?do/i.test(await phone.innerText()), `${v}: no to-do wording`)
  ok((await tabLabel('ws')).startsWith('Workspaces'), `${v}: third tab says Workspaces`)
  await shot(`${v}-01-for-you`)
  // answer in place, looks good, not yet, unfold: all survive a reload
  await page.click('[data-testid=answer-q1-0]')
  await page.click('[data-testid=good-y1]')
  await page.click('[data-testid=notyet-y2]')
  await page.fill('#ny-text', 'The postcode field is cut off')
  await page.click('[data-testid=notyet-send]')
  await page.click('[data-testid=digest-fold]')
  ok(await page.locator('[data-testid=need-q1]').count() === 0 && await page.locator('[data-testid^=try-]').count() === 0, `${v}: answered and checked rows leave For you`)
  ok(await page.locator('[data-testid^=dig-]').count() === 5, `${v}: digest unfolds`)
  await page.reload()
  ok(await page.locator('[data-testid=need-q1]').count() === 0 && await page.locator('[data-testid^=try-]').count() === 0 && await page.locator('[data-testid^=dig-]').count() === 5, `${v}: answers, checks and folding survive a reload`)
  await shot(`${v}-02-for-you-after`)
  // running -> queued
  await page.click('[data-testid=tab-tasks]')
  await shot(`${v}-03-tasks-running`)
  await page.click('[data-testid=seg-queued]')
  ok(await page.locator('[data-testid=task-t5]').count() === 1, `${v}: queued shows the composer task`)
  await shot(`${v}-04-tasks-queued`)
  // Workspaces -> workspace -> goal: tabs morph
  await page.click('[data-testid=tab-ws]')
  await page.click('[data-testid=ws-cezar]')
  ok((await tabLabel('ws')) === 'Workspaces', `${v}: inside a workspace the tab still says Workspaces`)
  await shot(`${v}-05-workspace`)
  await page.click('[data-testid=goal-nv]')
  ok(await screen() === 'goal', `${v}: goal page`)
  ok((await tabLabel('ws')) === 'cezar', `${v}: inside a goal the tab names its workspace`)
  ok((await tabLabel('tasks')).startsWith('Checklist'), `${v}: Tasks becomes Checklist`)
  ok((await tabLabel('needs')).startsWith('For you'), `${v}: first tab stays For you inside a goal`)
  await shot(`${v}-06-goal`)
  await page.click('[data-testid=tab-tasks]')
  ok(await screen() === 'gcheck', `${v}: Checklist tab shows the goal checklist`)
  await shot(`${v}-07-goal-checklist`)
  await page.click('[data-testid=item-nv2]')
  ok(await screen() === 'item', `${v}: checklist item opens`)
  await shot(`${v}-08-item`)
  await page.click('[data-testid=task-t2]')
  ok(await screen() === 'task', `${v}: its task opens`)
  await shot(`${v}-09-task`)
  // re-tap Checklist goes back to the list root
  await page.click('[data-testid=tab-tasks]')
  ok(await screen() === 'gcheck', `${v}: re-tap Checklist returns to the checklist`)
  await page.click('[data-testid=goal-all-tasks]')
  ok(await screen() === 'tasks', `${v}: running and queued reachable inside a goal`)
  // For you keeps the goal context; the digest mark moved when you left it
  await page.click('[data-testid=tab-needs]')
  ok((await tabLabel('tasks')).startsWith('Checklist'), `${v}: context kept on the For you tab`)
  ok(await page.locator('[data-testid=sec-since]').count() === 0, `${v}: nothing new since you left For you`)
  // re-tap goal tab: goal -> workspace -> list
  await page.click('[data-testid=tab-ws]')
  ok(await screen() === 'goal', `${v}: goal tab returns to the goal`)
  await page.click('[data-testid=tab-ws]')
  ok(await screen() === 'ws' && (await tabLabel('tasks')).startsWith('Tasks'), `${v}: re-tap goes up to the workspace, Tasks is back`)
  await page.click('[data-testid=tab-ws]')
  ok(await screen() === 'wslist', `${v}: re-tap again reaches Workspaces`)
  // For you -> a question -> Open goal enters context
  await page.click('[data-testid=tab-needs]')
  ok(await page.locator('[data-testid^=need-], [data-testid^=try-]').count() === Number(await page.locator('[data-testid=tab-needs] .n').first().innerText().catch(() => 'NaN')), `${v}: the badge equals the rows`)
  await page.click('[data-testid=need-q2] [data-act=need]')
  await page.click('[data-testid=open-goal]')
  ok(await screen() === 'goal' && (await tabLabel('tasks')).startsWith('Checklist') && (await phone.innerText()).includes('Checkout redesign'), `${v}: Open goal from a question switches context`)
  // composer from a goal
  await page.click('[data-testid=say]')
  await shot(`${v}-10-say`)
  await page.fill('#say-text', 'Check the payment step on a small phone')
  await page.click('[data-testid=send]')
  ok((await phone.innerText()).includes('Check the payment step'), `${v}: message lands in the goal chat`)
  // persistence
  await page.reload()
  ok(await screen() === 'goal', `${v}: state survives a reload`)
  // empty states
  await page.click('[data-c=data][data-v=empty]')
  await page.click('[data-testid=tab-tasks]')
  await page.click('[data-testid=seg-running]')
  ok(await page.locator('[data-testid=empty-running]').count() === 1, `${v}: empty running`)
  await shot(`${v}-11-empty-tasks`)
  await page.click('[data-testid=tab-needs]')
  await page.click('[data-c=data][data-v=empty]') // resets the digest mark to the morning
  ok(await page.locator('[data-testid=empty-needs]').count() === 1 && await page.locator('[data-testid=sec-since]').count() === 1 && !(await page.locator('[data-testid=tab-needs] .n').count()), `${v}: Nothing needs you, the digest below, no badge`)
  await shot(`${v}-12-empty-for-you`)
  await page.click('[data-c=data][data-v=quiet]')
  ok(await page.locator('[data-testid=empty-needs]').count() === 1 && await page.locator('[data-testid=sec-since]').count() === 0, `${v}: nothing at all: only the calm line`)
  await shot(`${v}-13-empty-quiet`)
  await page.click('[data-c=data][data-v=full]')
}
ok(errors.length === 0, `no page errors ${errors.join(' | ')}`)
await browser.close()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
