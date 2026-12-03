import { test } from '@e2e-dev/web'
import { expect } from 'e2e'

const goal = '/ws/fixture/goals/checkout'
const done = `${goal}?checklist=done`
const transcriptSelector = '[data-slot="goal-transcript"]'

test('Done shares task rows and restores chat through both kinds of Back, its toggle and Escape', async ({ app, screen, browser }) => {
  await browser.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort())
  await app.open(goal)
  const phone = await browser.evaluate(() => innerWidth < 768)
  const transcript = screen.getByRole('region', 'Conversation about Ship checkout')
  const checklist = screen.getByRole('button', 'Checklist')
  const toggle = screen.getByRole('button', 'Done (3)')
  const heading = screen.getByRole('heading', 'Done checklist items')
  const openDone = async () => {
    if (phone) await checklist.tap()
    await toggle.tap()
    await expect(browser).toHaveURL(done)
    await expect(heading).toBeVisible()
  }
  await expect(transcript).toBeVisible()
  const originalScroll = await browser.evaluate((selector) => {
    const node = document.querySelector<HTMLElement>(selector)!
    const top = 313
    node.scrollTop = top
    return node.scrollTop
  }, transcriptSelector)
  expect(originalScroll).toBe(313)
  const restored = async () => {
    await expect(browser).toHaveURL(goal)
    await expect(transcript).toBeVisible()
    await expect.poll(() => browser.evaluate((selector) => document.querySelector(selector)?.scrollTop ?? null, transcriptSelector)).toBe(originalScroll)
  }

  await openDone()
  const groups = await browser.evaluate(() => [...document.querySelectorAll('[data-slot="goal-list-day"]')].map((node) => node.textContent))
  expect(groups).toEqual(['Today', 'Yesterday', 'Date unavailable'])
  const outcome = screen.getByRole('link', 'Verify rollback')
  const completed = screen.getByRole('region', 'Done checklist items')
  const verified = browser.locator('[data-slot="whats-left-item-rollback"]')
  await expect(completed.getByRole('checkbox')).toHaveCount(0)
  await expect(verified.getByRole('image', 'Done')).toBeVisible()
  await verified.getByRole('image', 'Done').tap()
  await expect(browser).toHaveURL(done)
  expect(await browser.evaluate(() => document.documentElement.dataset.goalWrites ?? '0')).toBe('0')
  const pr = screen.getByRole('link', /Open the pull request for Verify rollback/)
  await expect(pr).toHaveAttribute('href', 'https://github.com/example/sample/pull/42')
  await expect(pr).toHaveAttribute('data-status', 'merged')
  await screen.getByRole('button', '2 tasks').tap()
  await expect(screen.getByRole('link', 'Check the rollout')).toBeVisible()
  await app.screenshot('done-checklist')
  await outcome.tap()
  await expect(browser).toHaveURL(`${goal}/tasks/sample/fix/changes`)
  await screen.getByRole('button', 'Back to done items').tap()
  await expect(browser).toHaveURL(done)
  await expect(outcome).toBeFocused()
  await toggle.tap()
  await restored()
  await expect(phone ? transcript : toggle).toBeFocused()

  await openDone()
  await browser.keyboard.press('Escape')
  await restored()
  await openDone()
  await screen.getByRole('button', 'Back to the chat').tap()
  await restored()
  await openDone()
  await browser.back()
  await restored()
  await browser.forward()
  await expect(heading).toBeVisible()

  await app.open(done)
  await expect(heading).toBeVisible()
  await screen.getByRole('button', 'Back to the chat').tap()
  await expect(browser).toHaveURL(goal)
  await expect(transcript).toBeVisible()
})
