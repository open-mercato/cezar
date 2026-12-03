import { copyFileSync } from 'node:fs'
import { join } from 'node:path'

import { test, type Browser } from '@e2e-dev/web'
import { expect } from 'e2e'

import { apiPath, installFixture, workspacePath } from './fixture'

const root = '/w'
const paper = `${workspacePath}/goals/paper`
const checkout = `${workspacePath}/goals/checkout`

async function evidence(app: { screenshot: (label: string) => Promise<string> }, browser: Browser, label: string) {
  await browser.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => {})))
    return true
  })
  const shot = await app.screenshot(label)
  if (process.env.CEZ_ARTIFACTS_DIR) copyFileSync(shot, join(process.env.CEZ_ARTIFACTS_DIR, `${label}.png`))
}

test('daily workspace flow at the phone and desktop sizes', async ({ app, browser, screen }) => {
  const { reads, writes } = await installFixture(browser, app.baseUrl!, 3)
  await app.open(root)
  await expect(browser).toHaveURL(workspacePath)
  await expect(screen.getByRole('heading', 'Paper Studio')).toBeVisible()
  const width = await browser.evaluate(() => innerWidth)
  if (width === 1440) {
    await expect(screen.getByRole('textbox', 'What do you want done?')).toBeVisible()
    await expect(screen.getByRole('link', 'Chat')).toBeVisible()
    await expect(screen.getByRole('button', 'Say something')).toHaveCount(0)
    await evidence(app, browser, 'workspace-desktop-1440x900')
    await app.open(checkout)
    await expect(screen.getByRole('heading', 'Simplify checkout')).toBeVisible()
    await expect(screen.getByRole('button', /^Tasks/)).toBeVisible()
    await expect(screen.getByRole('dialog', 'TODO checklist')).toHaveCount(0)
    return
  }

  expect(width).toBe(390)
  expect(await browser.evaluate(() => innerHeight)).toBe(844)
  const questions = (n: number) => screen.getByRole('link', new RegExp(`^Questions\\s+${n}$`))
  await expect(questions(3)).toBeVisible()
  expect(reads.some((path) => path === '/workspace/runs' || path === '/workspace/runs-index')).toBe(false)
  await expect(screen.getByRole('navigation', 'App')).toHaveCount(0)
  await evidence(app, browser, 'phone-home-three-390x844')

  const pager = screen.getByRole('navigation', 'Question stack')
  await questions(3).tap()
  await expect(browser).toHaveURL(paper + '#decision-finish')
  await expect(screen.getByRole('group', 'What paper finish should we use?')).toBeVisible()
  await expect(pager).toContainText('Question 1 of 3')
  await pager.getByRole('button', 'Next question').tap()
  await expect(browser).toHaveURL(checkout + '#decision-review')
  await expect(screen.getByText('Clarify the error label.')).toBeVisible()
  await expect(screen.getByRole('button', 'Approve with 1 comment')).toBeVisible()
  await expect(screen.getByRole('button', 'Discard review (post nothing)')).toBeVisible()
  await screen.getByRole('button', 'Approve with 1 comment').scrollIntoView()
  await evidence(app, browser, 'phone-review-consent-390x844')
  await pager.getByRole('button', 'Next question').tap()
  await expect(browser).toHaveURL(workspacePath + '/chat#decision-notes')
  await expect(screen.getByText('Close “Publish the studio notes”?')).toBeVisible()
  await pager.getByRole('button', 'Previous question').tap()
  await pager.getByRole('button', 'Previous question').tap()
  await expect(browser).toHaveURL(paper + '#decision-finish')
  expect(writes).toHaveLength(0)
  await screen.getByRole('button', 'Matte').tap()
  await expect(browser).toHaveURL(checkout + '#decision-review')
  await expect(pager).toContainText('Question 1 of 2')
  expect(writes[0]?.path).toBe(apiPath + '/goals/paper/messages')
  expect(writes[0]?.body.askId).toBe('finish')
  await screen.getByRole('button', 'Back to the workspace').tap()
  await expect(questions(2)).toBeVisible()

  await screen.getByRole('link', /Prepare paper samples/).tap()
  await expect(browser).toHaveURL(paper)
  await screen.getByRole('button', 'Checklist').tap()
  const checklist = screen.getByRole('dialog', 'TODO checklist')
  await expect(checklist.getByText('Check the first proof')).toBeVisible()
  await evidence(app, browser, 'phone-checklist-390x844')
  await app.back()
  await expect(checklist).toHaveCount(0)
  await expect(browser).toHaveURL(paper)
  await screen.getByRole('button', 'Back to the workspace').tap()
  await expect(questions(2)).toBeVisible()

  await expect(screen.getByRole('link', /Archive the first proof/)).toHaveCount(0)
  await screen.getByRole('link', 'See all open goals').tap()
  await screen.getByRole('link', /Archive the first proof/).tap()
  await expect(browser).toHaveURL(workspacePath + '/goals/archive-proof')
  await screen.getByRole('button', 'Back to the workspace').tap()
  await expect(browser).toHaveURL(workspacePath + '?goals=all')
  await screen.getByRole('button', 'Back to the workspace').tap()
  await expect(browser).toHaveURL(workspacePath)

  await screen.getByRole('button', 'Say something').tap()
  const say = screen.getByRole('dialog', 'Tell Paper Studio what you need')
  const input = say.getByRole('textbox', 'What do you want done?')
  const text = 'For Prepare paper samples, check the guides'
  await input.fill(text)
  await say.getByRole('button', 'Close').tap()
  await screen.getByRole('button', 'Say something').tap()
  await expect(input).toHaveValue(text)
  await say.getByRole('button', 'Send').tap()
  await say.getByRole('button', 'Undo').tap()
  await expect(input).toHaveValue(text)
  expect(writes).toHaveLength(1)
  await say.getByRole('button', 'Send').tap()
  await expect(say.getByText('Added to Prepare paper samples')).toBeVisible()
  expect(writes[1]?.path).toBe(apiPath + '/messages')
  expect(writes[1]?.body).toMatchObject({ text, routeOnly: true })
  await evidence(app, browser, 'phone-say-receipt-390x844')
  await say.getByRole('link', 'Open').tap()
  await expect(browser).toHaveURL(paper)
  await expect(say).toHaveCount(0)
  await screen.getByRole('button', 'Back to the workspace').tap()
  await expect(questions(2)).toBeVisible()

  await screen.getByRole('button', 'Workspace menu').tap()
  await expect(screen.getByRole('menuitem', 'Switch to Classic')).toBeVisible()
  await screen.getByRole('menuitem', 'All tasks').tap()
  await expect(browser).toHaveURL('/w/tasks')
  await screen.getByRole('button', 'Back to the workspace').tap()
  await expect(questions(2)).toBeVisible()

  await app.open('/manager/paper-studio#decision-review')
  await expect(browser).toHaveURL(checkout + '#decision-review')
  await expect(screen.getByText('Clarify the error label.')).toBeVisible()
  await screen.getByRole('link', 'Back').tap()
  await expect(browser).toHaveURL(workspacePath)

  await app.open('/w/now?ws=paper-studio#now-decision-approval%3Apaper-studio%3Anotes')
  await expect(browser).toHaveURL(workspacePath + '/chat#decision-notes')
  await expect(screen.getByText('Close “Publish the studio notes”?')).toBeVisible()
  expect(writes).toHaveLength(2)

  await screen.getByRole('link', 'Back').tap()
  await questions(2).tap()
  await pager.getByRole('button', 'Next question').tap()
  await expect(browser).toHaveURL(workspacePath + '/chat#decision-notes')
  await screen.getByRole('button', 'Keep it going').tap()
  await expect(browser).toHaveURL(checkout + '#decision-review')
  await expect(pager).toContainText('Question 1 of 1')
  await screen.getByRole('button', 'Back to the workspace').tap()
  await expect(questions(1)).toBeVisible()
  await questions(1).tap()
  await expect(browser).toHaveURL(checkout + '#decision-review')
  await screen.getByRole('button', 'Discard review (post nothing)').tap()
  await expect(screen.getByText('Discarded, nothing posted.')).toBeVisible()
  await expect(pager).toHaveCount(0)
  await screen.getByRole('button', 'Back to the workspace').tap()
  await expect(screen.getByRole('link', /^Questions/)).toHaveCount(0)
  expect(writes).toHaveLength(4)

  await screen.getByRole('button', 'Workspace menu').tap()
  await screen.getByRole('menuitem', 'Ink Studio').tap()
  await expect(browser).toHaveURL('/ws/ink-studio')
  await expect(screen.getByRole('heading', 'Ink Studio')).toBeVisible()
  await screen.getByRole('button', 'Workspace menu').tap()
  await screen.getByRole('menuitem', 'Switch to Classic').tap()
  await expect(browser.locator('[data-slot="app-shell"]')).toBeVisible()
  expect(writes[4]?.body.view).toBe('classic')
})

test('quiet phone home has no question entry when there are no live cards', async ({ app, browser, screen }) => {
  const { reads } = await installFixture(browser, app.baseUrl!, 0)
  await app.open(root)
  await expect(browser).toHaveURL(workspacePath)
  await expect(screen.getByRole('heading', 'Paper Studio')).toBeVisible()
  const width = await browser.evaluate(() => innerWidth)
  if (width !== 390) return
  await expect(screen.getByRole('link', /Prepare paper samples/)).toBeVisible()
  await expect(screen.getByRole('link', /^Questions/)).toHaveCount(0)
  await expect(screen.getByRole('navigation', 'Question stack')).toHaveCount(0)
  expect(reads.some((path) => path === '/workspace/runs' || path === '/workspace/runs-index')).toBe(false)
  await evidence(app, browser, 'phone-home-zero-390x844')
})
