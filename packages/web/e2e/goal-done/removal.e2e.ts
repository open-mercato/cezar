import { test } from '@e2e-dev/web'
import { expect } from 'e2e'

test('checklist status stays passive and only row-menu confirmation asks the manager to remove', { timeout: 60000 }, async ({ app, screen, browser }) => {
  await browser.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort())
  await app.open('/ws/fixture/goals/checkout?removal')
  const phone = await browser.evaluate(() => innerWidth < 768)
  if (phone) await screen.getByRole('navigation', 'App').getByRole('link', /^Checklist/).tap()

  const row = (id: string) => browser.locator(`[data-slot="whats-left-item-${id}"]`)
  const actions = (id: string, title: string) => row(id).getByRole('button', `Actions for ${title}`)
  const menu = (title: string) => screen.getByRole('menu', `Actions for ${title}`)
  const remove = (title: string) => menu(title).getByRole('menuitem', 'Remove')
  const confirm = screen.getByRole('alertdialog', 'Remove this item?')
  const writes = () => browser.evaluate(() => document.documentElement.dataset.goalWrites ?? '0')
  const actionAppearance = (id: string) => browser.evaluate((rowId) => {
    const rowNode = document.querySelector(`[data-slot="whats-left-item-${rowId}"]`)!
    const trigger = rowNode.querySelector('[data-slot="checklist-item-actions"]')!
    const title = rowNode.querySelector('[data-slot="checklist-item-expand"], [data-slot="goal-list-row-title"]')!
    const rect = title.getBoundingClientRect()
    return { reveal: getComputedStyle(trigger).opacity, titleWidth: rect.width, x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  }, id)
  const showActions = async (id: string, title: string) => {
    if (!phone) {
      const { x, y } = await actionAppearance(id)
      await browser.mouse.move(x, y)
      await expect.poll(async () => (await actionAppearance(id)).reveal).toBe('1')
    }
    await actions(id, title).tap()
    await expect(menu(title)).toBeVisible()
  }
  const expectPending = async (id: string, title: string) => {
    await expect(row(id).getByText('Removal requested')).toBeVisible()
    await showActions(id, title)
    await expect(remove(title)).toHaveAttribute('aria-disabled', 'true')
    await browser.keyboard.press('Escape')
    await expect(menu(title)).not.toBeVisible()
  }

  const openTitle = 'Review onboarding'
  await expect(row('open').getByRole('button', openTitle)).toBeVisible()
  const idle = await actionAppearance('open')
  expect(idle.reveal).toBe(phone ? '1' : '0')
  if (!phone) {
    await browser.mouse.move(idle.x, idle.y)
    await expect.poll(async () => (await actionAppearance('open')).reveal).toBe('1')
    expect((await actionAppearance('open')).titleWidth).toBe(idle.titleWidth)
    await browser.mouse.move(1, 1)
    await expect.poll(async () => (await actionAppearance('open')).reveal).toBe('0')
    await browser.evaluate(() => {
      document.querySelector<HTMLButtonElement>('[data-slot="whats-left-item-open"] [data-slot="checklist-item-expand"]')!.focus()
      return null
    })
    await expect.poll(async () => (await actionAppearance('open')).reveal).toBe('1')
    expect((await actionAppearance('open')).titleWidth).toBe(idle.titleWidth)
    await browser.keyboard.press('Tab')
    await expect(actions('open', openTitle)).toBeFocused()
    await browser.keyboard.press('Enter')
    await expect(menu(openTitle)).toBeVisible()
    // Ask for status and Mark as done come first in the menu (#2758): move to Remove explicitly.
    await remove(openTitle).focus()
    await expect(remove(openTitle)).toBeFocused()
    await browser.keyboard.press('Enter')
  } else {
    await showActions('open', openTitle)
    await remove(openTitle).tap()
  }
  await expect(confirm).toBeVisible()
  await expect(screen.getByText('Work may already have started on it.')).toBeVisible()
  expect(await writes()).toBe('0')
  await screen.getByRole('button', 'Cancel').tap()
  await expect(actions('open', openTitle)).toBeFocused()
  await expect(row('open').getByRole('button', openTitle)).toHaveAttribute('aria-expanded', 'false')
  expect(await writes()).toBe('0')

  // An opened item shows its next step (item-57061c), not the old task link.
  for (const [id, title, nextStep] of [
    ['failed', 'Validate the export', 'Failed · open the task to retry or drop it'],
    ['cancelled', 'Review the billing copy', 'Cancelled'],
    ['idle', 'Review the receipt history', 'Closed after inactivity · write to reopen it'],
  ] as const) {
    // Open rows carry no status circle; the title's description still says Open.
    await expect(row(id).getByRole('image', 'Open')).toHaveCount(0)
    const titleButton = row(id).getByRole('button', title)
    expect(await browser.evaluate((rowId) => {
      const button = document.querySelector(`[data-slot="whats-left-item-${rowId}"] [data-slot="checklist-item-expand"]`)!
      return document.getElementById(button.getAttribute('aria-describedby')!)!.textContent
    }, id)).toBe('Open')
    await expect(titleButton).toHaveAttribute('aria-expanded', 'false')
    await titleButton.tap()
    const detail = browser.locator(`[data-slot="whats-left-item-${id}"] [data-slot="checklist-item-detail"]`)
    await expect(detail).toContainText(nextStep)
    await titleButton.tap()
  }
  const closed = row('cancelled').getByRole('link', /Open the pull request.*Closed/)
  await expect(closed).toHaveAttribute('href', 'https://github.com/example/sample/pull/62')
  const statusCard = browser.locator('[data-slot="reference-status-card"]')
  const setPrFocus = (itemId: string, focus: boolean) => browser.evaluate(({ itemId, focus }) => {
    const chip = document.querySelector<HTMLElement>(`[data-slot="whats-left-item-${itemId}"] [data-slot="pr-chip"]`)!
    if (focus) chip.focus()
    else chip.blur()
    return null
  }, { itemId, focus })
  await setPrFocus('cancelled', true)
  await expect(browser.locator('[data-slot="reference-status-headline"] .lucide-circle-minus')).toHaveCount(1)
  await setPrFocus('cancelled', false)
  await expect(statusCard).not.toBeVisible()
  const failing = row('failed').getByRole('link', /Open the pull request.*Checks failing/)
  await expect(failing).toHaveAttribute('href', 'https://github.com/example/sample/pull/61')
  await setPrFocus('failed', true)
  await expect(statusCard.getByText('Checks failing')).toBeVisible()
  await expect(browser.locator('[data-slot="reference-status-headline"] .lucide-triangle-alert')).toHaveCount(1)
  await setPrFocus('failed', false)
  await expect(statusCard).not.toBeVisible()
  await expect(browser.locator('[data-slot="whats-left-item-cancelled"] [data-slot="pr-chip"] .lucide-circle-minus')).toHaveCount(1)
  const xGlyphs = '[data-slot^="whats-left-item-"] :is(.lucide-x, .lucide-circle-x, .lucide-git-pull-request-closed)'
  await expect(browser.locator(xGlyphs)).toHaveCount(0)

  await showActions('routine-open', 'Scheduled review')
  await expect(remove('Scheduled review')).toHaveAttribute('aria-disabled', 'true')
  await expect(menu('Scheduled review').getByText('Items generated by routines can’t be removed individually.')).toBeVisible()
  await browser.keyboard.press('Escape')
  expect(await writes()).toBe('0')

  await showActions('open', openTitle)
  await remove(openTitle).tap()
  await screen.getByRole('button', 'Ask manager to remove').tap()
  await expectPending('open', openTitle)
  await expect(row('open').getByRole('button', openTitle)).toBeVisible()
  expect(await writes()).toBe('1')

  await screen.getByRole('button', 'Done (5)').tap()
  const doneTitle = 'Legacy checklist entry'
  await expect(row('legacy').getByRole('image', 'Done')).toBeVisible()
  await expect(row('legacy').getByRole('button', `Reorder ${doneTitle}`)).toHaveCount(0)
  expect((await actionAppearance('legacy')).reveal).toBe(phone ? '1' : '0')
  await expect(row('pr:sample#63').getByRole('image', 'Closed without merging')).toHaveAttribute('data-task-state', 'queued')
  await expect(row('pr:sample#63').getByRole('link', /Open the pull request.*Closed/)).toHaveAttribute('href', 'https://github.com/example/sample/pull/63')
  await expect(browser.locator(xGlyphs)).toHaveCount(0)

  await showActions('routine-done', 'Scheduled audit')
  await expect(remove('Scheduled audit')).toHaveAttribute('aria-disabled', 'true')
  await expect(menu('Scheduled audit').getByText('Items generated by routines can’t be removed individually.')).toBeVisible()
  await browser.keyboard.press('Escape')
  expect(await writes()).toBe('1')

  await showActions('legacy', doneTitle)
  await remove(doneTitle).tap()
  await expect(confirm).toBeVisible()
  expect(await writes()).toBe('1')
  await screen.getByRole('button', 'Ask manager to remove').tap()
  await expectPending('legacy', doneTitle)
  expect(await writes()).toBe('2')
  expect(await browser.evaluate(() => JSON.parse(document.documentElement.dataset.removalRequests!))).toEqual([
    { path: '/api/v1/workspace/managers/fixture/goals/checkout/items/open/removal', body: {} },
    { path: '/api/v1/workspace/managers/fixture/goals/checkout/items/legacy/removal', body: {} },
  ])

  await browser.reload()
  await expectPending('legacy', doneTitle)
  expect(await writes()).toBe('0')
})
