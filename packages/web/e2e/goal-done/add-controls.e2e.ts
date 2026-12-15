import { test } from '@e2e-dev/web'
import { expect } from 'e2e'

for (const state of ['populated', 'empty']) {
  test(`the ${state} checklist has no add-item controls`, async ({ app, screen, browser }) => {
    await browser.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort())
    await app.open(`/ws/fixture/goals/checkout?checklist=${state}`)
    const { width, height } = await browser.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    if (width < 768) await screen.getByRole('navigation', 'App').getByRole('link', /^Checklist/).tap()

    const checklist = screen.getByRole('region', /^Checklist/)
    if (state === 'empty') {
      await expect(checklist.getByText('Nothing on the checklist yet.')).toBeVisible()
    } else {
      await expect(checklist.getByRole('button', 'Review onboarding')).toBeVisible()
      await expect(checklist.getByRole('button', 'Done (3)')).toBeVisible()
      await checklist.getByRole('button', 'Verify tax calculations').tap()
      await expect(checklist.getByRole('button', 'Start task')).toBeVisible()
    }

    expect(await checklist.getByRole('textbox').count()).toBe(0)
    expect(await checklist.getByRole('button', 'Add').count()).toBe(0)
    expect(await browser.locator('#goal-checklist form').count()).toBe(0)
    await app.screenshot(`checklist-${state}-${width}x${height}`)
  })
}
