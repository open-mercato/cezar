import { test, type Browser } from '@e2e-dev/web'
import { expect, type App } from 'e2e'

// A goal's branch list (#2924): the row ⋯, the Esc order over a branch, and returning to the chat.
// serve.mjs boots a dry-run cockpit on synthetic fixtures (seed.mts adds the long chat and the asset question).
const GOAL = '/ws/delivery/goals/ship-checkout-v2'
const ROW_MENU = '[data-slot="goal-branch-row"] [data-slot="goal-branch-menu"]'
const BRANCH_MENU = '[data-slot="strip-end"] [data-slot="goal-branch-menu"]'
const SECOND_ROW_MENU = '[data-slot="goal-branch-row"]:nth-child(2) [data-slot="goal-branch-menu"]'
const SECOND_LINK = '[data-slot="goal-branch-row"]:nth-child(2) [data-slot="goal-branch-link"]'

const branchOpen = (browser: Browser) => browser.evaluate(() => location.pathname.includes('/tasks/'))

/** The branch pane slides in: wait until a control is the thing under its own center. */
const hittable = (browser: Browser, selector: string) => expect.poll(() => browser.evaluate((target) => {
  const node = document.querySelector<HTMLElement>(target)
  if (!node) return false
  const box = node.getBoundingClientRect()
  const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
  return Boolean(top && node.contains(top))
}, selector), { timeout: 15000, message: selector }).toBe(true)

async function settleBranch(browser: Browser) {
  await expect.poll(() => branchOpen(browser), { timeout: 15000 }).toBe(true)
  await hittable(browser, '[data-action="close-pane"]')
  await hittable(browser, BRANCH_MENU)
}
const phone = (browser: Browser) => browser.evaluate(() => innerWidth < 768)

const LOAD = { timeout: 30000 }

async function openGoal(app: App, browser: Browser) {
  await app.open(GOAL)
  await expect.poll(() => browser.evaluate(() => {
    const box = document.querySelector('[data-slot="goal-transcript"]')
    return box ? box.scrollHeight - box.clientHeight : 0
  }), LOAD).toBeGreaterThan(400)
  // A phone keeps the branches in a sheet over the chat, behind the tab bar's Branches.
  if (await phone(browser)) await browser.locator('[data-slot="new-view-tab-tasks"]').click()
  await expect.poll(() => browser.evaluate(() => document.querySelectorAll('[data-slot="goal-branch-row"]').length), LOAD).toBeGreaterThan(1)
}

async function openRowLink(browser: Browser) {
  await browser.locator(SECOND_LINK).click()
  await settleBranch(browser)
}

/** Scrolls the chat to its middle and focuses the second row's link, the way a keyboard user leaves it. */
async function parkChat(browser: Browser) {
  await browser.evaluate(() => {
    const box = document.querySelector<HTMLElement>('[data-slot="goal-transcript"]')!
    box.scrollTop = Math.floor((box.scrollHeight - box.clientHeight) / 2)
    return true
  })
  // Let the scroll event record the position before the branch opens.
  await new Promise((done) => setTimeout(done, 300))
  return browser.evaluate(() => document.querySelector<HTMLElement>('[data-slot="goal-transcript"]')!.scrollTop)
}

const chatState = (browser: Browser, link: string): Promise<{ top: number; focused: boolean }> => browser.evaluate((selector) => ({
  top: document.querySelector<HTMLElement>('[data-slot="goal-transcript"]')?.scrollTop ?? -1,
  focused: document.activeElement === document.querySelector(selector),
}), link)

test('the row ⋯ hides at rest on desktop, shows on hover and focus, and never moves the title', async ({ app, browser }) => {
  await openGoal(app, browser)
  const read = () => browser.evaluate((menu) => {
    const button = document.querySelectorAll<HTMLElement>(menu)[1]!
    const name = button.closest('[data-slot="goal-branch-row"]')!.querySelector<HTMLElement>('[data-slot="goal-branch-name"]')!
    const box = button.getBoundingClientRect()
    return { opacity: Number(getComputedStyle(button).opacity), title: name.getBoundingClientRect().width, x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }, ROW_MENU)
  const rest = await read()
  if (await phone(browser)) {
    // A phone has no hover: the ⋯ is always there.
    expect(rest.opacity).toBe(1)
    return
  }
  expect(rest.opacity).toBe(0)
  await browser.mouse.move(rest.x - 120, rest.y)
  await expect.poll(async () => (await read()).opacity, { message: 'hover' }).toBe(1)
  expect((await read()).title).toBe(rest.title)
  await browser.mouse.move(5, 5)
  await expect.poll(async () => (await read()).opacity, { message: 'unhover' }).toBe(0)
  // Keyboard: Tab from the row's link (past its PR chip) reaches its ⋯, which shows.
  await browser.evaluate((link) => { document.querySelector<HTMLElement>(link)!.focus(); return true }, SECOND_LINK)
  for (let step = 0; step < 3 && !(await browser.evaluate((menu) => document.activeElement === document.querySelectorAll(menu)[1], ROW_MENU)); step++) {
    await browser.keyboard.press('Tab')
  }
  await expect.poll(() => browser.evaluate((menu) => document.activeElement === document.querySelectorAll(menu)[1], ROW_MENU), { message: 'Tab' }).toBe(true)
  await expect.poll(async () => (await read()).opacity, { message: 'focus' }).toBe(1)
  expect((await read()).title).toBe(rest.title)
})

test('Esc closes the top layer only: the ⋯ menu, then the asset pane, then the branch', async ({ app, browser }) => {
  await openGoal(app, browser)
  if (await phone(browser)) return // The pane and the menu are full-screen sheets on a phone.
  await openRowLink(browser)
  const menuOpen = () => browser.evaluate(() => Boolean(document.querySelector('[role="menu"]')))
  const paneOpen = () => browser.evaluate(() => Boolean(document.querySelector('[data-slot="ask-asset-pane"]')))

  // A ⋯ menu over the branch.
  await browser.locator(BRANCH_MENU).click()
  await expect.poll(menuOpen).toBe(true)
  await browser.keyboard.press('Escape')
  await expect.poll(menuOpen).toBe(false)
  expect(await branchOpen(browser)).toBe(true)

  // The asset pane over the branch: walk the reply's questions to the one with an asset.
  for (let step = 0; step < 6 && !(await browser.evaluate(() => Boolean(document.querySelector('[data-slot="ask-asset-row"]')))); step++) {
    await browser.locator('[data-slot="question-next"]').click()
  }
  await browser.locator('[data-slot="ask-asset-row"]').click()
  await expect.poll(paneOpen).toBe(true)
  await browser.keyboard.press('Escape')
  await expect.poll(paneOpen).toBe(false)
  expect(await branchOpen(browser)).toBe(true)

  // A menu over the pane takes Esc; the pane and the branch stay. The pane covers the branch, so the row's ⋯.
  await browser.locator('[data-slot="ask-asset-row"]').click()
  await expect.poll(paneOpen).toBe(true)
  await hittable(browser, SECOND_ROW_MENU)
  await browser.locator(SECOND_ROW_MENU).click()
  await expect.poll(menuOpen).toBe(true)
  await browser.keyboard.press('Escape')
  await expect.poll(menuOpen).toBe(false)
  expect(await paneOpen()).toBe(true)
  expect(await branchOpen(browser)).toBe(true)

  await browser.keyboard.press('Escape')
  await expect.poll(paneOpen).toBe(false)
  expect(await branchOpen(browser)).toBe(true)
  // The ⋯ got focus back from its menu and may show its tooltip: that is the top layer now, and takes an Esc.
  await browser.mouse.move(5, 5)
  const tooltip = () => browser.evaluate(() => Boolean(document.querySelector('[role="tooltip"]')))
  if (await tooltip()) {
    await browser.keyboard.press('Escape')
    await expect.poll(tooltip).toBe(false)
    expect(await branchOpen(browser)).toBe(true)
  }
  // The branch comes back from under the pane before its Esc is listening again.
  await settleBranch(browser)
  await browser.keyboard.press('Escape')
  await expect.poll(() => branchOpen(browser)).toBe(false)
})

test('closing a branch by Esc, Back or its close button returns the chat to the same scroll and focus', async ({ app, browser }) => {
  await openGoal(app, browser)
  if (await phone(browser)) return // On a phone the branch replaces the chat and the rail sheet sits between.
  const closers: Record<string, () => Promise<void>> = {
    Esc: () => browser.keyboard.press('Escape'),
    Back: () => browser.back(),
    'close button': () => browser.locator('[data-action="close-pane"]').click(),
  }
  for (const [how, close] of Object.entries(closers)) {
    const top = await parkChat(browser)
    expect(top, how).toBeGreaterThan(0)
    await browser.evaluate((link) => { document.querySelector<HTMLElement>(link)!.focus(); return true }, SECOND_LINK)
    await browser.keyboard.press('Enter')
    await settleBranch(browser)
    await close()
    await expect.poll(() => branchOpen(browser), { message: `closed by ${how}` }).toBe(false)
    await expect.poll(async () => {
      const state = await chatState(browser, SECOND_LINK)
      return Math.abs(state.top - top) <= 2 && state.focused
    }, { message: `after ${how}` }).toBe(true)
  }
})
