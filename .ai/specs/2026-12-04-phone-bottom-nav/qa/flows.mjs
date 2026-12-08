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
  ok(await screen() === 'needs', `${v}: opens on Needs you`)
  ok((await tabLabel('needs')).startsWith('Needs you'), `${v}: first tab says Needs you`)
  ok(!/to-?do/i.test(await phone.innerText()), `${v}: no to-do wording`)
  ok((await tabLabel('ws')).startsWith('Workspaces'), `${v}: third tab says Workspaces`)
  await shot(`${v}-01-needs-you`)
  // running -> queued
  await page.click('[data-testid=tab-tasks]')
  await shot(`${v}-02-tasks-running`)
  await page.click('[data-testid=seg-queued]')
  ok(await page.locator('[data-testid=task-t5]').count() === 1, `${v}: queued shows the composer task`)
  await shot(`${v}-03-tasks-queued`)
  // Workspaces -> workspace -> goal: tabs morph
  await page.click('[data-testid=tab-ws]')
  await page.click('[data-testid=ws-cezar]')
  ok((await tabLabel('ws')) === 'Workspaces', `${v}: inside a workspace the tab still says Workspaces`)
  await shot(`${v}-04-workspace`)
  await page.click('[data-testid=goal-nv]')
  ok(await screen() === 'goal', `${v}: goal page`)
  ok((await tabLabel('ws')) === 'cezar', `${v}: inside a goal the tab names its workspace`)
  ok((await tabLabel('tasks')).startsWith('Checklist'), `${v}: Tasks becomes Checklist`)
  ok((await tabLabel('needs')).startsWith('Needs you'), `${v}: first tab stays Needs you inside a goal`)
  await shot(`${v}-05-goal`)
  await page.click('[data-testid=tab-tasks]')
  ok(await screen() === 'gcheck', `${v}: Checklist tab shows the goal checklist`)
  await shot(`${v}-06-goal-checklist`)
  await page.click('[data-testid=item-nv2]')
  ok(await screen() === 'item', `${v}: checklist item opens`)
  await shot(`${v}-07-item`)
  await page.click('[data-testid=task-t2]')
  ok(await screen() === 'task', `${v}: its task opens`)
  await shot(`${v}-08-task`)
  // re-tap Checklist goes back to the list root
  await page.click('[data-testid=tab-tasks]')
  ok(await screen() === 'gcheck', `${v}: re-tap Checklist returns to the checklist`)
  await page.click('[data-testid=goal-all-tasks]')
  ok(await screen() === 'tasks', `${v}: running and queued reachable inside a goal`)
  // Needs you keeps the goal context
  await page.click('[data-testid=tab-needs]')
  ok((await tabLabel('tasks')).startsWith('Checklist'), `${v}: context kept on the Needs you tab`)
  // re-tap goal tab: goal -> workspace -> list
  await page.click('[data-testid=tab-ws]')
  ok(await screen() === 'goal', `${v}: goal tab returns to the goal`)
  await page.click('[data-testid=tab-ws]')
  ok(await screen() === 'ws' && (await tabLabel('tasks')).startsWith('Tasks'), `${v}: re-tap goes up to the workspace, Tasks is back`)
  await page.click('[data-testid=tab-ws]')
  ok(await screen() === 'wslist', `${v}: re-tap again reaches Workspaces`)
  // Needs you -> waiting item -> Open goal enters context
  await page.click('[data-testid=tab-needs]')
  ok(await page.locator('[data-testid^=need-]').count() === Number(await page.locator('[data-testid=tab-needs] .n').first().innerText().catch(() => 'NaN')), `${v}: the badge equals the rows`)
  await page.click('[data-testid^=need-i-]')
  await page.click('[data-testid=open-goal]')
  ok(await screen() === 'goal' && (await tabLabel('tasks')).startsWith('Checklist') && (await phone.innerText()).includes('Checkout redesign'), `${v}: Open goal from a waiting item switches context`)
  // composer from a goal
  await page.click('[data-testid=say]')
  await shot(`${v}-09-say`)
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
  await shot(`${v}-10-empty-tasks`)
  await page.click('[data-testid=tab-needs]')
  ok(await page.locator('[data-testid=empty-needs]').count() === 1, `${v}: Nothing needs you`)
  await shot(`${v}-11-empty-needs-you`)
  await page.click('[data-c=data][data-v=full]')
}
ok(errors.length === 0, `no page errors ${errors.join(' | ')}`)
await browser.close()
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
