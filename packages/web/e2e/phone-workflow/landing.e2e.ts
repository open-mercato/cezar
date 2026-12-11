import { test } from '@e2e-dev/web'
import { expect } from 'e2e'

import { installFixture, workspacePath } from './fixture'

// A workspace opens its manager chat (PR #2759): the old overview URL redirects there.
const chat = `${workspacePath}/chat`
const inkChat = '/ws/ink-studio/chat'

test('the old workspace URL redirects to its chat, query and hash kept', async ({ app, browser, screen }) => {
  await installFixture(browser, app.baseUrl!, 0)
  await app.open(`${workspacePath}?from=qa#sample-anchor`)
  await expect(screen.getByRole('heading', 'Paper Studio')).toBeVisible()
  expect(await browser.evaluate(() => location.pathname + location.search + location.hash)).toBe(`${chat}?from=qa#sample-anchor`)
  await expect(screen.getByRole('textbox', 'What do you want done?')).toHaveCount(0)
})

test('a workspace with no manager shows an empty state with a way on', async ({ app, browser, screen }) => {
  await installFixture(browser, app.baseUrl!, 0)
  await app.open('/ws/qa-missing')
  await expect(screen.getByText('No manager here')).toBeVisible()
  await expect(screen.getByRole('link', 'Open a workspace')).toBeVisible()
  // The state's own New workspace sits beside Open a workspace (the desktop sidebar has another).
  expect(await browser.evaluate(() => [...document.querySelectorAll('a')].find((a) => a.textContent === 'Open a workspace')?.parentElement?.textContent ?? '')).toBe('Open a workspaceNew workspace')
})

test('sub-pages lead back to the chat', async ({ app, browser, screen }) => {
  await installFixture(browser, app.baseUrl!, 0)
  await app.open(`${workspacePath}/routines`)
  const phone = await browser.evaluate(() => innerWidth) < 600
  if (phone) {
    // Phones have no header crumb: the Workspaces tab goes one level up, to the chat.
    const bar = screen.getByRole('navigation', 'App')
    await bar.getByRole('link', /^Paper Studio/).tap()
    await expect(browser).toHaveURL(chat)
    return
  }
  await expect(browser.locator('[data-slot="new-view-crumb"]')).toHaveText('Chat · Routines')
  await browser.locator('[data-slot="new-view-crumb"] a').tap()
  await expect(browser).toHaveURL(chat)
  await app.open(`${workspacePath}/done`)
  await browser.locator('[data-slot="new-view-crumb-workspace"]').tap()
  await expect(browser).toHaveURL(chat)
})

test('the sidebar, the palette and the phone Workspaces tab open the chat', async ({ app, browser, screen }) => {
  await installFixture(browser, app.baseUrl!, 0)
  await app.open('/w')
  if (await browser.evaluate(() => innerWidth) < 600) {
    const bar = screen.getByRole('navigation', 'App')
    await bar.getByRole('link', /^Workspaces/).tap()
    await expect(browser).toHaveURL('/w/workspaces')
    await screen.getByRole('link', /^Ink Studio/).tap()
    await expect(browser).toHaveURL(inkChat)
    await expect(screen.getByRole('heading', 'Ink Studio')).toBeVisible()
    // On the chat, the tab goes up to the list; from a goal it names the workspace and opens its chat.
    await app.open(`${workspacePath}/goals/paper`)
    await bar.getByRole('link', /^Paper Studio/).tap()
    await expect(browser).toHaveURL(chat)
    await bar.getByRole('link', /^Workspaces/).tap()
    await expect(browser).toHaveURL('/w/workspaces')
    return
  }
  await expect(browser).toHaveURL(chat)
  await screen.getByRole('link', 'Ink Studio').tap()
  await expect(browser).toHaveURL(inkChat)
  await expect(screen.getByRole('heading', 'Ink Studio')).toBeVisible()
  await browser.keyboard.press('Control+k')
  await screen.getByRole('option', /^Paper Studio/).tap()
  await expect(browser).toHaveURL(chat)
})

test('Do something still sends from the chat', async ({ app, browser, screen }) => {
  const { writes } = await installFixture(browser, app.baseUrl!, 0)
  await app.open(chat)
  await screen.getByRole('button', /^Do something/).tap()
  const say = screen.getByRole('dialog', /^Do something/)
  const input = say.getByRole('textbox', 'What do you want done?')
  await input.fill('For Prepare paper samples, check the guides')
  await say.getByRole('button', 'Send').tap()
  await expect(say.getByText(/Sent to Paper Studio/)).toBeVisible()
  expect(writes.some((write) => write.path.endsWith('/messages'))).toBe(true)
})
