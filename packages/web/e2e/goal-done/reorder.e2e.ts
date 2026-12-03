import { test } from '@e2e-dev/web'
import { expect } from 'e2e'

const first = 'Read the onboarding guide'
const second = 'Check the confirmation copy'
const third = 'Try the empty cart'

test('the left grip reorders TODO rows with mouse and keyboard', async ({ app, screen, browser }) => {
  await browser.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort())
  await app.open('/ws/fixture/goals/checkout?reorder')
  const phone = await browser.evaluate(() => innerWidth < 768)
  if (phone) await screen.getByRole('button', 'Checklist').tap()

  const handle = screen.getByRole('button', `Reorder ${first}`)
  await expect(handle).toBeVisible()
  if (phone) await browser.evaluate(async () => {
    const sheet = document.querySelector('[data-slot="sheet-content"]')
    await Promise.all(sheet?.getAnimations().map((animation) => animation.finished.catch(() => {})) ?? [])
    return true
  })
  const order = () => browser.evaluate(() => [...document.querySelectorAll('[data-slot="whats-left-open"] [data-slot="checklist-item-expand"]')].map((node) => node.textContent))
  expect(await order()).toEqual([first, second, third])
  const geometry = await browser.evaluate(() => {
    const row = document.querySelector('[data-slot="whats-left-item-open"]')!
    const handle = row.querySelector('[data-slot="goal-checklist-order-handle"]')!
    const grip = handle.getBoundingClientRect()
    const status = row.querySelector('[data-slot="checklist-item-status"]')!.getBoundingClientRect()
    const title = row.querySelector('[data-slot="checklist-item-expand"]')!.getBoundingClientRect()
    const chips = row.querySelector('[data-slot="goal-checklist-quick-chips"]')!.getBoundingClientRect()
    const next = document.querySelector('[data-slot="whats-left-item-copy"]')!.getBoundingClientRect()
    const x = grip.x + grip.width / 2
    const y = grip.y + grip.height / 2
    return {
      x, y, destinationY: next.y + next.height / 2,
      width: grip.width, height: grip.height,
      beforeStatus: grip.right <= status.left && status.right <= title.left,
      chipsAligned: Math.abs(chips.left - title.left) < 1,
      hittable: document.elementFromPoint(x, y) === handle,
    }
  })
  expect(geometry.beforeStatus).toBe(true)
  expect(geometry.chipsAligned).toBe(true)
  expect(geometry.hittable).toBe(true)
  expect(geometry.width).toBe(phone ? 36 : 30)
  expect(geometry.height).toBe(geometry.width)
  await app.screenshot('checklist-grip')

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

  await screen.getByRole('button', first).tap()
  await expect(handle).toBeVisible()
  await expect(screen.getByRole('button', first)).toHaveAttribute('aria-expanded', 'true')
  await expect(browser.locator('[data-slot="whats-left-item-open"] [data-slot="checklist-item-detail"]')).toBeVisible()
  await expect(screen.getByRole('button', 'Done (3)')).toBeVisible()
})

test('checklist status is read-only and the title still opens its preview', async ({ app, screen, browser }) => {
  await browser.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort())
  await app.open('/ws/fixture/goals/checkout?reorder')
  if (await browser.evaluate(() => innerWidth < 768)) await screen.getByRole('button', 'Checklist').tap()

  const checklist = screen.getByRole('region', /TODO Checklist/)
  const indicator = checklist.getByRole('image', 'Open')
  const title = checklist.getByRole('button', first)
  const grip = checklist.getByRole('button', `Reorder ${first}`)
  const writes = () => browser.evaluate(() => document.documentElement.dataset.goalWrites ?? '0')

  await expect(checklist.getByRole('checkbox')).toHaveCount(0)
  await expect(indicator).toBeVisible()
  await expect(checklist.getByRole('image', 'Working')).toBeVisible()
  await expect(checklist.getByRole('image', 'Awaiting you')).toBeVisible()
  await app.screenshot('checklist-status')

  await indicator.tap()
  await expect(title).toHaveAttribute('aria-expanded', 'false')
  expect(await writes()).toBe('0')
  await grip.focus()
  await browser.keyboard.press('Tab')
  await expect(title).toBeFocused()
  await browser.keyboard.press('Enter')
  const preview = browser.locator('[data-slot="whats-left-item-open"] [data-slot="checklist-item-detail"]')
  await expect(preview.getByRole('link', 'Check the rollout · Done')).toBeVisible()
  await indicator.tap()
  await expect(title).toHaveAttribute('aria-expanded', 'true')
  expect(await writes()).toBe('0')
})
