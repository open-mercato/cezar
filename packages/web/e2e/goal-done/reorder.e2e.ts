import { test } from '@e2e-dev/web'
import { expect } from 'e2e'

const first = 'Read the onboarding guide'
const second = 'Check the confirmation copy'
const third = 'Try the empty cart'
const workingSelector = '[data-slot="goal-checklist-working-indicator"]'
const handleSelector = '[data-slot="goal-checklist-order-handle"]'

test('the checklist grip appears on hover, the working title shimmers, and rows reorder with pointer and keyboard', async ({ app, screen, browser }) => {
  await browser.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort())
  await app.open('/ws/fixture/goals/checkout?reorder')
  const phone = await browser.evaluate(() => innerWidth < 768)
  if (phone) {
    await screen.getByRole('navigation', 'App').getByRole('link', /^Checklist/).tap()
    await browser.evaluate(async () => {
      const sheet = document.querySelector('[data-slot="sheet-content"]')
      await Promise.all(sheet?.getAnimations().map((animation) => animation.finished.catch(() => {})) ?? [])
      return true
    })
  }
  const checklist = screen.getByRole('region', /^Checklist/)
  const handle = checklist.getByRole('button', `Reorder ${first}`)
  const title = checklist.getByRole('button', first)
  const actions = checklist.getByRole('button', `Actions for ${first}`)
  const actionMenu = screen.getByRole('menu', `Actions for ${first}`)
  const order = () => browser.evaluate(() => [...document.querySelectorAll('[data-slot="whats-left-open"] [data-slot="checklist-item-expand"]')].map((node) => node.textContent))
  const appearance = (id: string) => browser.evaluate((rowId) => {
    const row = document.querySelector(`[data-slot="whats-left-item-${rowId}"]`)!
    const titleButton = row.querySelector('[data-slot="checklist-item-expand"]')!
    const grip = row.querySelector('[data-slot="goal-checklist-order-handle"]')
    return {
      opacity: grip && getComputedStyle(grip).opacity,
      color: grip && getComputedStyle(grip).color,
      animation: getComputedStyle(row.querySelector('[data-slot="checklist-item-title"]')!).animationName,
      indicators: row.querySelectorAll('[data-slot="goal-checklist-working-indicator"]').length,
      description: document.getElementById(titleButton.getAttribute('aria-describedby')!)!.textContent,
      marks: row.querySelectorAll('[data-slot="task-state-dot"]').length,
    }
  }, id)

  await expect(title).toBeVisible()
  expect(await order()).toEqual([first, second, third])
  expect(await appearance('open')).toMatchObject({ opacity: phone ? null : '0', animation: 'none', description: 'Open', marks: 0 })
  // Live work shimmers the title; the grip stays hidden and gray.
  expect(await appearance('copy')).toMatchObject({ opacity: phone ? null : '0', animation: 'shimmer', indicators: 0, description: 'Awaiting you · work is running', marks: 0 })
  // Every row waiting on the user says so, with or without running work.
  for (const id of ['copy', 'empty']) {
    await expect(browser.locator(`[data-slot="whats-left-item-${id}"] [data-slot="checklist-item-attention"]`).getByText('Awaiting you', { exact: true })).toBeVisible()
  }
  await expect(checklist.getByRole('checkbox')).toHaveCount(0)

  if (phone) {
    await expect(browser.locator(handleSelector)).toHaveCount(0)
    await expect(browser.locator(workingSelector)).toHaveCount(0)
    await actions.tap()
    await expect(actionMenu.getByRole('menuitem', 'Remove')).toBeVisible()
    await actionMenu.getByRole('menuitem', 'Reorder checklist').tap()
  } else {
    await title.hover()
    await expect.poll(async () => (await appearance('open')).opacity).toBe('1')
    await browser.mouse.move(1, 1)
    await expect.poll(async () => (await appearance('open')).opacity).toBe('0')
    // The row's hover zone covers the gutter, so a pointer arriving from the left reveals the grip.
    const gutter = await browser.evaluate(() => {
      const row = document.querySelector('[data-slot="whats-left-item-open"]')!.getBoundingClientRect()
      return { x: row.left - 10, y: row.top + 10 }
    })
    await browser.mouse.move(gutter.x, gutter.y)
    await expect.poll(async () => (await appearance('open')).opacity).toBe('1')
    await browser.mouse.move(1, 1)
    await title.focus()
  }
  await expect.poll(async () => (await appearance('open')).opacity).toBe('1')
  expect((await appearance('copy')).opacity).toBe(phone ? '1' : '0')
  expect((await appearance('copy')).color).toBe((await appearance('open')).color)
  await expect(checklist.getByRole('button', `Reorder ${second}`)).not.toHaveAttribute('title', /Work is running/)
  const geometry = await browser.evaluate(() => {
    const row = document.querySelector('[data-slot="whats-left-item-open"]')!
    const handle = row.querySelector('[data-slot="goal-checklist-order-handle"]')!
    const grip = handle.getBoundingClientRect()
    const glyph = handle.querySelector('svg')!.getBoundingClientRect()
    const heading = document.getElementById('goal-checklist-heading')!
    const headingText = heading.getBoundingClientRect().left + parseFloat(getComputedStyle(heading).paddingLeft)
    const title = row.querySelector('[data-slot="checklist-item-expand"]')!.getBoundingClientRect()
    const chips = row.querySelector('[data-slot="goal-checklist-quick-chips"]')!.getBoundingClientRect()
    const next = document.querySelector('[data-slot="whats-left-item-copy"]')!.getBoundingClientRect()
    const x = grip.x + grip.width / 2
    const y = grip.y + grip.height / 2
    return {
      x, y, destinationY: next.y + next.height / 2,
      width: grip.width, height: grip.height,
      // The 24px hit target sits in the scroller's gutter, clear of the title (in-slot on phone reorder mode).
      beforeTitle: grip.right <= title.left + 0.5 && glyph.right <= title.left - 1 && title.left - glyph.right < 20,
      headingAligned: Math.abs(title.left - headingText) < 1,
      chipsAligned: Math.abs(chips.left - title.left) < 1,
      hittable: document.elementFromPoint(x, y) === handle,
    }
  })
  expect(geometry.beforeTitle).toBe(true)
  // Without a reserved gutter the titles line up with the Checklist header (phone reorder mode indents them).
  expect(geometry.headingAligned).toBe(!phone)
  expect(geometry.chipsAligned).toBe(true)
  expect(geometry.hittable).toBe(true)
  expect(geometry.width).toBe(phone ? 36 : 24)
  expect(geometry.height).toBe(geometry.width)

  // A release away from the list and its gutter cancels the drag.
  await browser.mouse.move(geometry.x, geometry.y)
  await browser.mouse.down()
  await browser.mouse.move(geometry.x, geometry.y + 8)
  await expect(handle).toHaveAttribute('aria-pressed', 'true')
  await browser.mouse.move(geometry.x, geometry.y + 300)
  await browser.mouse.move(geometry.x, geometry.y + 600)
  await browser.mouse.up()
  await expect(handle).not.toHaveAttribute('aria-pressed', 'true')
  await expect(screen.getByText(/moved to position/)).toHaveCount(0)
  expect(await order()).toEqual([first, second, third])

  await browser.mouse.move(geometry.x, geometry.y)
  await browser.mouse.down()
  await browser.mouse.move(geometry.x, geometry.y + 8)
  await expect(handle).toHaveAttribute('aria-pressed', 'true')
  await browser.mouse.move(geometry.x, geometry.destinationY)
  await browser.mouse.up()
  await expect(screen.getByText(`${first} moved to position 2 of 3.`)).toBeVisible()
  expect(await order()).toEqual([second, first, third])
  await expect(handle).toBeFocused()

  await browser.keyboard.press('Space')
  await expect(handle).toHaveAttribute('aria-pressed', 'true')
  await expect(screen.getByText('Draggable item open was moved over droppable area open.')).toBeVisible()
  // dnd-kit installs the document key listener on the next timer turn.
  await browser.evaluate(() => new Promise<boolean>((resolve) => setTimeout(() => resolve(true))))
  await browser.keyboard.press('ArrowUp')
  await expect(screen.getByText('Draggable item open was moved over droppable area copy.')).toBeVisible()
  await browser.keyboard.press('Space')
  await expect(screen.getByText(`${first} moved to position 1 of 3.`)).toBeVisible()
  expect(await order()).toEqual([first, second, third])
  await expect(handle).toBeFocused()

  await browser.keyboard.press('Tab')
  await expect(title).toBeFocused()
  await browser.keyboard.press('Enter')
  await expect(title).toHaveAttribute('aria-expanded', 'true')
  const preview = browser.locator('[data-slot="whats-left-item-open"] [data-slot="checklist-item-detail"]')
  // The item's next step (item-57061c): its task finished, the PR is the one place to act.
  await expect(preview.getByRole('link', 'Open PR')).toBeVisible()
  expect(await browser.evaluate(() => {
    const title = document.querySelector('[data-slot="whats-left-item-open"] [data-slot="checklist-item-expand"]')!
    const detail = document.querySelector('[data-slot="whats-left-item-open"] [data-slot="checklist-item-detail"]')!
    return Math.abs(title.getBoundingClientRect().left - detail.getBoundingClientRect().left) < 1
  })).toBe(true)

  if (phone) {
    await actions.tap()
    await actionMenu.getByRole('menuitem', 'Finish reordering').tap()
    await expect(browser.locator(handleSelector)).toHaveCount(0)
    expect((await appearance('copy')).opacity).toBeNull()
  }
})

test('a sole working item shimmers its title and has no reorder control', async ({ app, screen, browser }) => {
  await browser.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort())
  await app.open('/ws/fixture/goals/checkout?reorder&single')
  if (await browser.evaluate(() => innerWidth < 768)) await screen.getByRole('navigation', 'App').getByRole('link', /^Checklist/).tap()
  const checklist = screen.getByRole('region', /^Checklist/)
  const title = checklist.getByRole('button', second)
  await expect(title).toBeVisible()
  await expect(browser.locator(workingSelector)).toHaveCount(0)
  await expect(browser.locator(handleSelector)).toHaveCount(0)
  expect(await browser.evaluate(() => {
    const { animationName, animationDuration } = getComputedStyle(document.querySelector('[data-slot="whats-left-item-copy"] [data-slot="checklist-item-title"]')!)
    return { animationName, animationDuration, marks: document.querySelectorAll('[data-slot="whats-left-open"] [data-slot="task-state-dot"]').length }
  })).toEqual({ animationName: 'shimmer', animationDuration: '2.4s', marks: 0 })
  expect(await browser.evaluate(() => document.documentElement.dataset.goalWrites ?? '0')).toBe('0')
})

test('narrow desktop can toggle reorder from the checklist with mouse and keyboard', async ({ app, screen, browser }) => {
  await browser.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort())
  await browser.setViewport({ width: 390, height: 844 })
  await app.open('/ws/fixture/goals/checkout?reorder')
  expect(await browser.evaluate(() => matchMedia('(pointer: fine)').matches)).toBe(true)
  await screen.getByRole('navigation', 'App').getByRole('link', /^Checklist/).tap()
  const checklist = screen.getByRole('region', /^Checklist/)
  const toggle = checklist.getByRole('button', 'Reorder checklist')
  const title = checklist.getByRole('button', first)
  const handles = browser.locator(handleSelector)
  await expect(toggle).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await toggle.tap()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(handles).toHaveCount(3)

  await toggle.focus()
  await browser.keyboard.press('Space')
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(handles).toHaveCount(0)
  await title.focus()
  await browser.keyboard.press('ArrowDown')
  await browser.keyboard.press('Shift+Enter')
  await browser.evaluate(() => {
    document.activeElement?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
    return true
  })
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(handles).toHaveCount(0)
})
