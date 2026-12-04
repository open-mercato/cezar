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
  const { writes } = await installFixture(browser, app.baseUrl!, 3)
  await app.open(root)
  const width = await browser.evaluate(() => innerWidth)
  const back = () => browser.locator('[data-slot="new-view-back"]').tap()
  if (width === 1440) {
    await expect(browser).toHaveURL(workspacePath)
    await expect(screen.getByRole('heading', 'Paper Studio')).toBeVisible()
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
  const bar = screen.getByRole('navigation', 'App')
  const tab = (name: RegExp) => bar.getByRole('link', name)

  // `/w` opens To-dos (spec 2026-12-04-phone-bottom-nav, Variant B), with the goal page's PR row.
  await expect(browser).toHaveURL('/w/todos')
  await expect(screen.getByRole('heading', 'To-dos')).toBeVisible()
  await expect(screen.getByText('Check the first proof')).toBeVisible()
  await expect(screen.getByRole('link', /Checks running/)).toBeVisible()
  await evidence(app, browser, 'phone-todos-390x844')

  // Tasks: the running step, then the queue with the busy slots.
  await tab(/^Tasks/).tap()
  await expect(browser).toHaveURL('/w/running')
  await expect(screen.getByText(/^Running checks · /)).toBeVisible()
  await evidence(app, browser, 'phone-tasks-running-390x844')
  await screen.getByRole('button', /^Queued/).tap()
  await expect(screen.getByText('Waits for a free slot (4 of 4 busy)')).toBeVisible()
  await evidence(app, browser, 'phone-tasks-queued-390x844')

  // Workspaces → Paper Studio, then a goal: Tasks becomes that goal's "To-do N".
  await tab(/^Workspaces/).tap()
  await expect(browser).toHaveURL('/w/workspaces')
  await screen.getByRole('link', /^Paper Studio\s+\d+ goals/).tap()
  await expect(browser).toHaveURL(workspacePath)
  await expect(questions(3)).toBeVisible()
  await evidence(app, browser, 'phone-home-three-390x844')
  await app.open(checkout)
  await expect(screen.getByRole('heading', 'Simplify checkout')).toBeVisible()
  await tab(/^To-do,/).tap()
  await expect(browser).toHaveURL(checkout + '/todo')
  await expect(screen.getByRole('link', /Checks running/)).toBeVisible()
  await evidence(app, browser, 'phone-goal-todo-390x844')
  await tab(/^Simplify checkout/).tap()
  await expect(browser).toHaveURL(checkout)
  await tab(/^Simplify checkout/).tap()
  await expect(browser).toHaveURL(workspacePath)
  await expect(questions(3)).toBeVisible()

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
  await back()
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
  await back()
  await expect(questions(2)).toBeVisible()

  await expect(screen.getByRole('link', /Archive the first proof/)).toHaveCount(0)
  await screen.getByRole('link', 'See all open goals').tap()
  await screen.getByRole('link', /Archive the first proof/).tap()
  await expect(browser).toHaveURL(workspacePath + '/goals/archive-proof')
  await back()
  await expect(browser).toHaveURL(workspacePath + '?goals=all')
  // The tab stack keeps one entry per page, so "all goals" stands in for the workspace: Back goes up.
  await back()
  await expect(browser).toHaveURL('/w/workspaces')
  await screen.getByRole('link', /^Paper Studio\s+\d+ goals/).tap()
  await expect(browser).toHaveURL(workspacePath)

  await screen.getByRole('button', 'Say something').tap()
  const say = screen.getByRole('dialog', 'Say something')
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
  await expect(say.getByText('Sent to Paper Studio › Prepare paper samples')).toBeVisible()
  expect(writes[1]?.path).toBe(apiPath + '/goals/paper/messages')
  expect(writes[1]?.body).toMatchObject({ text })
  await evidence(app, browser, 'phone-say-receipt-390x844')
  await say.getByRole('link', 'Open').tap()
  await expect(browser).toHaveURL(paper)
  await expect(say).toHaveCount(0)
  await back()
  await expect(questions(2)).toBeVisible()

  await screen.getByRole('link', 'More').tap()
  await expect(browser).toHaveURL('/w/more')
  await expect(screen.getByRole('button', /^Switch to Classic view/)).toBeVisible()
  await screen.getByRole('link', 'All tasks').tap()
  await expect(browser).toHaveURL('/w/tasks')
  await tab(/^Paper Studio/).tap()
  await expect(questions(2)).toBeVisible()

  await app.open('/manager/paper-studio#decision-review')
  await expect(browser).toHaveURL(checkout + '#decision-review')
  await expect(screen.getByText('Clarify the error label.')).toBeVisible()
  await back()
  await expect(browser).toHaveURL(workspacePath)

  await app.open('/w/now?ws=paper-studio#now-decision-approval%3Apaper-studio%3Anotes')
  await expect(browser).toHaveURL(workspacePath + '/chat#decision-notes')
  await expect(screen.getByText('Close “Publish the studio notes”?')).toBeVisible()
  expect(writes).toHaveLength(2)

  await back()
  await questions(2).tap()
  await pager.getByRole('button', 'Next question').tap()
  await expect(browser).toHaveURL(workspacePath + '/chat#decision-notes')
  await screen.getByRole('button', 'Keep it going').tap()
  await expect(browser).toHaveURL(checkout + '#decision-review')
  await expect(pager).toContainText('Question 1 of 1')
  await back()
  await expect(questions(1)).toBeVisible()
  await questions(1).tap()
  await expect(browser).toHaveURL(checkout + '#decision-review')
  await screen.getByRole('button', 'Discard review (post nothing)').tap()
  await expect(screen.getByText('Discarded, nothing posted.')).toBeVisible()
  await expect(pager).toHaveCount(0)
  await back()
  await expect(screen.getByRole('link', /^Questions/)).toHaveCount(0)
  expect(writes).toHaveLength(4)

  await tab(/^Paper Studio/).tap()
  await expect(browser).toHaveURL('/w/workspaces')
  await screen.getByRole('link', /^Ink Studio/).tap()
  await expect(browser).toHaveURL('/ws/ink-studio')
  await expect(screen.getByRole('heading', 'Ink Studio')).toBeVisible()
  await screen.getByRole('link', 'More').tap()
  await screen.getByRole('button', /^Switch to Classic view/).tap()
  await expect(browser.locator('[data-slot="app-shell"]')).toBeVisible()
  expect(writes[4]?.body.view).toBe('classic')
})

test('quiet phone home has no question entry when there are no live cards', async ({ app, browser, screen }) => {
  await installFixture(browser, app.baseUrl!, 0)
  await app.open(workspacePath)
  await expect(screen.getByRole('heading', 'Paper Studio')).toBeVisible()
  if (await browser.evaluate(() => innerWidth) !== 390) return
  await expect(screen.getByRole('link', /Prepare paper samples/)).toBeVisible()
  await expect(screen.getByRole('link', /^Questions/)).toHaveCount(0)
  await expect(screen.getByRole('navigation', 'Question stack')).toHaveCount(0)
  await evidence(app, browser, 'phone-home-zero-390x844')
})
