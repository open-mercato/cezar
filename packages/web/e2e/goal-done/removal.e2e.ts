import { test } from '@e2e-dev/web'
import { expect } from 'e2e'

test('only explicit confirmation requests removal and keeps the open and Done rows pending across reload', async ({ app, screen, browser }) => {
  await browser.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort())
  await app.open('/ws/fixture/goals/checkout?removal')
  const phone = await browser.evaluate(() => innerWidth < 768)
  const openSidebar = async () => {
    if (phone) await screen.getByRole('button', 'Checklist').tap()
  }
  const writes = () => browser.evaluate(() => document.documentElement.dataset.goalWrites ?? '0')
  await openSidebar()
  const row = browser.locator('[data-slot="whats-left-item-open"]')
  const openRemove = row.getByRole('button', 'Remove Review onboarding')
  await row.getByRole('button', 'Review onboarding').tap()
  await openRemove.tap()
  await expect(screen.getByRole('alertdialog', 'Remove this item?')).toBeVisible()
  await expect(screen.getByText('Work may already have started on it.')).toBeVisible()
  expect(await writes()).toBe('0')
  await app.screenshot('checklist-removal-confirmation')
  await screen.getByRole('button', 'Cancel').tap()
  expect(await writes()).toBe('0')
  await expect(row.getByRole('button', 'Review onboarding')).toHaveAttribute('aria-expanded', 'true')

  await openRemove.tap()
  await screen.getByRole('button', 'Ask manager to remove').tap()
  await expect(row.getByText('Removal requested')).toBeVisible()
  await expect(openRemove).toHaveAttribute('disabled', '')
  await expect(row.getByRole('button', 'Review onboarding')).toBeVisible()
  expect(await writes()).toBe('1')
  await app.screenshot('checklist-removal-pending')

  await screen.getByRole('button', 'Done (3)').tap()
  const done = browser.locator('[data-slot="whats-left-item-legacy"]')
  const doneRemove = done.getByRole('button', 'Remove Legacy checklist entry')
  await expect(done.getByRole('image', 'Done')).toBeVisible()
  await doneRemove.tap()
  expect(await writes()).toBe('1')
  await screen.getByRole('button', 'Ask manager to remove').tap()
  await expect(done.getByText('Removal requested')).toBeVisible()
  await expect(doneRemove).toHaveAttribute('disabled', '')
  expect(await writes()).toBe('2')

  await browser.reload()
  await expect(done.getByText('Removal requested')).toBeVisible()
  await expect(doneRemove).toHaveAttribute('disabled', '')
  expect(await writes()).toBe('0')
  await app.screenshot('checklist-removal-done-reloaded')
})
