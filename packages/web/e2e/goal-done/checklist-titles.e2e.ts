import { test } from '@e2e-dev/web'
import { expect } from 'e2e'

test('checklist rows render one title each without overlap', async ({ app, screen, browser }) => {
  await browser.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort())
  await app.open('/ws/fixture/goals/checkout?reorder')
  if (await browser.evaluate(() => innerWidth < 768)) {
    await screen.getByRole('navigation', 'App').getByRole('link', /^Checklist/).tap()
  }
  const checklist = screen.getByRole('region', /^Checklist/)
  await expect(checklist.getByRole('button', 'Read the onboarding guide')).toBeVisible()

  const rows = await browser.evaluate(() => {
    return [...document.querySelectorAll('[data-slot="whats-left-open"] [data-slot^="whats-left-item-"]')].map((row, index, entries) => {
      const buttons = row.querySelectorAll('[data-slot="checklist-item-expand"]')
      const titles = row.querySelectorAll('[data-slot="checklist-item-title"]')
      const title = titles[0]?.getBoundingClientRect()
      const previous = entries[index - 1]?.querySelector('[data-slot="checklist-item-title"]')?.getBoundingClientRect()
      const after = buttons[0] && getComputedStyle(buttons[0], '::after').content
      return {
        buttons: buttons.length,
        titles: titles.length,
        pseudoElementHasNoText: after === '""' || after === 'none',
        fits: Boolean(title && title.width > 0 && title.height > 0 && (!previous || previous.bottom <= title.top)),
      }
    })
  })
  expect(rows).toEqual(Array.from({ length: 3 }, () => ({
    buttons: 1, titles: 1, pseudoElementHasNoText: true, fits: true,
  })))
})
