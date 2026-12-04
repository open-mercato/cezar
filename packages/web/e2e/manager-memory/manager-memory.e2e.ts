import { realpathSync } from 'node:fs'
import { test } from '@e2e-dev/web'
import { expect } from 'e2e'

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  const size = `${viewport.width}x${viewport.height}`
  test(`manager memory Settings at ${size}`, async ({ app, browser, screen }) => {
    const prefix = '/api/v1/workspace/managers'
    const request = (path: string, method = 'GET', body?: unknown) => fetch(new URL(path, app.baseUrl), {
      method,
      signal: AbortSignal.timeout(5_000),
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
    const health = await (await request('/api/v1/health')).json()
    expect(realpathSync(health.repoRoot)).toBe(realpathSync(process.env.CEZ_MEMORY_QA_REPO!))
    const created = await request(prefix, 'POST', { name: 'Documentation', instructions: '', projects: 'all', cronMinutes: 0 })
    expect(created.status).toBe(201)
    const { id } = await created.json() as { id: string }
    const memory = `${prefix}/${id}/memory`
    const put = (key: string, text: string, why?: string, retryToken?: string) =>
      request(`${memory}/${key}`, 'PUT', { kind: 'preference', text, source: 'manager', why, retryToken })

    const why = 'Readers can find the current instructions quickly.'
    const longRule = 'Keep the release guide current. Include the release window, the person handling questions, supported versions, and the next date to review the guide. Record setup changes in the walkthrough and move superseded examples to the archive.'
    const reviewNotes = 'Use a short opening paragraph, name the audience, include a tested example, and give the reader a clear next step. Keep terminology consistent with the guide, spell out unfamiliar abbreviations, and check links before publishing.'
    expect((await put('release-guide', longRule, why)).status).toBe(200)
    expect((await put('sample-checklist', 'Keep the sample checklist concise.')).status).toBe(200)
    expect((await put('date-format', 'Use UTC dates in release notes.')).status).toBe(200)
    expect((await put('guide-index', 'List each published walkthrough in the guide index.')).status).toBe(200)
    for (let i = 0; i < 18; i++) {
      expect((await put(`example-${i}`, `For guide section ${i + 1}, follow these checks. ${reviewNotes}`)).status).toBe(200)
    }
    const proposed = '例'.repeat(110)
    expect((await put('new-rule', proposed)).status).toBe(409)

    await browser.setViewport(viewport)
    const settings = `/ws/${id}/settings#memory`
    await app.open(settings)
    const open = screen.getByRole('link', 'Open shared memory')
    await open.click()
    const dialog = screen.getByRole('dialog', 'Memory')
    await expect(dialog.getByText('Keep the sample checklist concise.')).toBeVisible()
    await expect(dialog.getByText('Manager memory full')).toHaveCount(0)
    await dialog.getByRole('button', 'Close').click()

    const compact = await (await request(`${memory}/compact`)).json()
    expect(compact.retry.key).toBe('new-rule')
    expect(compact.entries[0].why).toBeUndefined()
    expect((await put('new-rule', proposed, undefined, compact.retry.token)).status).toBe(409)

    await browser.reload()
    await open.click()
    await expect(dialog.getByText('Manager memory full')).toBeVisible()
    expect(await browser.evaluate(() => document.querySelector<HTMLDetailsElement>('[data-slot="manager-memory"] details')?.open ?? null)).toBe(false)
    await dialog.getByText('Why', { exact: true }).click()
    await expect(dialog.getByText(why)).toBeVisible()
    await browser.evaluate(() => {
      document.querySelector('[data-slot="manager-memory-entry"]')?.scrollIntoView({ block: 'start' })
      return null
    })
    const fits = await browser.evaluate(() => {
      const dialog = document.querySelector('[data-slot="manager-memory"]')!
      const rect = dialog.getBoundingClientRect()
      return rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && dialog.scrollWidth <= dialog.clientWidth
    })
    expect(fits).toBe(true)
    const visibleNotice = await browser.evaluate(() => {
      const dialog = document.querySelector('[data-slot="manager-memory"]')!
      const notice = dialog.querySelector('[role="status"]')!.getBoundingClientRect()
      const budget = dialog.querySelector('[data-slot="manager-memory-budget"]')!.getBoundingClientRect()
      const bounds = dialog.getBoundingClientRect()
      return notice.top >= bounds.top && budget.bottom <= bounds.bottom
    })
    expect(visibleNotice).toBe(true)
    await app.screenshot(`memory-full-${size}`)
    await dialog.getByRole('button', 'Edit release-guide').click()
    await expect(dialog.getByLabel('Why (optional)')).toHaveValue(why)
    await dialog.getByLabel('What to remember').fill('Maintain the release guide.')
    await dialog.getByRole('button', 'Save').click()
    await expect(dialog.getByText('Maintain the release guide.')).toBeVisible()
    await expect(dialog.getByText('Manager memory full')).toHaveCount(0)
    await dialog.getByRole('button', 'Delete sample-checklist').click()
    await expect(dialog.getByText('Keep the sample checklist concise.')).toHaveCount(0)
    await app.screenshot(`memory-pruned-${size}`)
    expect((await put('new-rule', proposed, undefined, compact.retry.token)).status).toBe(200)
  })

  test(`scoped goal memory at ${size}`, async ({ app, browser, screen }) => {
    const prefix = '/api/v1/workspace/managers'
    const request = (path: string, method = 'GET', body?: unknown) => fetch(new URL(path, app.baseUrl), {
      method,
      signal: AbortSignal.timeout(5_000),
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    })
    const health = await (await request('/api/v1/health')).json()
    expect(realpathSync(health.repoRoot)).toBe(realpathSync(process.env.CEZ_MEMORY_QA_REPO!))
    const created = await request(prefix, 'POST', { name: 'Example guides', instructions: '', projects: 'all', cronMinutes: 0 })
    expect(created.status).toBe(201)
    const { id } = await created.json() as { id: string }
    const workspace = `${prefix}/${id}`
    const makeGoal = async (title: string) => {
      const response = await request(`${workspace}/goals`, 'POST', { title })
      expect(response.status).toBe(201)
      const { goal } = await response.json() as { goal: { id: string } }
      return goal.id
    }
    const goal = await makeGoal('Update map samples')
    const sibling = await makeGoal('Archive chart samples')
    const goalApi = `${workspace}/goals/${goal}`
    const siblingApi = `${workspace}/goals/${sibling}`
    const put = (scope: string, key: string, text: string, why?: string, retryToken?: string) =>
      request(`${scope}/memory/${key}`, 'PUT', { kind: 'preference', text, source: 'manager', why, retryToken })
    const rule = 'Use amber markers.'
    const reason = 'The sample legend needs a distinct marker.'
    expect((await put(workspace, 'marker', 'Use UTC dates.')).status).toBe(200)
    expect((await put(siblingApi, 'chart', 'Show archived chart labels.')).status).toBe(200)
    expect((await request(`${siblingApi}/done`, 'POST', {})).status).toBe(200)
    expect((await put(goalApi, 'marker', rule, reason)).status).toBe(200)

    await browser.setViewport(viewport)
    const goalPath = `/ws/${id}/goals/${goal}`
    const memoryPath = `${goalPath}/settings?memory=edit`
    const workspaceSettings = `/ws/${id}/settings`
    await app.open(goalPath)
    const checklist = screen.getByRole('dialog', 'TODO checklist')
    if (viewport.width < 768) {
      await screen.getByRole('button', 'Checklist', { exact: true }).click()
      await checklist.getByRole('button', 'Goal settings').click()
    } else {
      await screen.getByRole('button', 'Goal settings').click()
    }
    await screen.getByRole('link', 'Open goal memory').click()
    await expect(browser).toHaveURL(memoryPath)
    const memory = screen.getByRole('dialog', 'Goal memory')
    await expect(memory.getByText('Use UTC dates.')).toBeVisible()
    const own = memory.getByRole('region', 'What this goal remembers')
    const shared = memory.getByRole('region', 'Shared with Example guides')
    await expect(own.getByText(rule)).toBeVisible()
    await expect(shared.getByText('Use UTC dates.')).toBeVisible()
    await expect(shared.getByRole('button')).toHaveCount(0)
    await expect(memory.getByText('Show archived chart labels.')).toHaveCount(0)
    await browser.evaluate(async () => {
      const panel = document.querySelector('[data-slot="manager-memory"]')!
      await Promise.all(panel.getAnimations().map((animation) => animation.finished))
      return null
    })
    await app.screenshot(`goal-and-shared-memory-${size}`)

    await own.getByRole('button', 'Add').click()
    await own.getByLabel('What to remember').fill('Use small map labels.')
    await own.getByRole('button', 'Save').click()
    await expect(own.getByText('Use small map labels.')).toBeVisible()
    expect((await (await request(`${goalApi}/memory`)).json()).entries.map(({ text }: { text: string }) => text))
      .toContain('Use small map labels.')
    expect((await (await request(`${workspace}/memory`)).json()).entries.map(({ text }: { text: string }) => text))
      .toEqual(['Use UTC dates.'])
    await own.getByRole('button', 'Delete use-small-map-labels').click()
    await expect(own.getByText('Use small map labels.')).toHaveCount(0)
    await memory.getByRole('button', 'Close').click()
    await expect(browser).toHaveURL(goalPath)
    if (viewport.width < 768) await expect(checklist).toBeVisible()

    await app.open(memoryPath)
    await expect(shared.getByText('Use UTC dates.')).toBeVisible()
    await shared.getByRole('link', 'Manage shared memory').click()
    await expect(browser).toHaveURL(`${workspaceSettings}?memory=edit#memory`)
    const settings = screen.getByRole('dialog', 'Memory')
    await settings.getByRole('button', 'Edit marker').click()
    await settings.getByLabel('What to remember').fill('Use ISO dates.')
    await settings.getByRole('button', 'Save').click()
    await expect(settings.getByText('Use ISO dates.')).toBeVisible()
    expect((await (await request(`${workspace}/memory`)).json()).entries[0].text).toBe('Use ISO dates.')
    expect((await (await request(`${goalApi}/memory`)).json()).entries[0].text).toBe(rule)
    await settings.getByRole('button', 'Close').click()
    await expect(browser).toHaveURL(memoryPath)
    await expect(shared.getByText('Use ISO dates.')).toBeVisible()

    for (let i = 0; i < 39; i++) {
      expect((await put(goalApi, `sample-${i}`, `Check map example ${i}.`)).status).toBe(200)
    }
    expect((await put(goalApi, 'legend', 'Use a short legend.')).status).toBe(409)
    const review = await (await request(`${goalApi}/memory/compact`)).json()
    expect(review.retry.key).toBe('legend')
    expect((await put(goalApi, 'legend', 'Use a short legend.', undefined, review.retry.token)).status).toBe(409)

    await app.open(`${workspaceSettings}#memory`)
    await screen.getByRole('link', 'Open shared memory').click()
    await expect(settings.getByText('Use ISO dates.')).toBeVisible()
    await expect(settings.getByText('Goal memory full')).toHaveCount(0)
    const scope = settings.getByRole('combobox', 'Memory scope')
    await scope.selectOption({ value: goal })
    await expect(settings.getByText(rule)).toBeVisible()
    await expect(settings.getByText('Goal memory full')).toBeVisible()
    await expect(settings.getByText('Use ISO dates.')).toHaveCount(0)
    await scope.selectOption({ value: sibling })
    await expect(settings.getByText('Show archived chart labels.')).toBeVisible()
    await expect(settings.getByText(/Archived memory/)).toBeVisible()
    await expect(settings.getByText('Goal memory full')).toHaveCount(0)
    await settings.getByRole('button', 'Close').click()

    await app.open(goalPath)
    if (viewport.width < 768) await screen.getByRole('button', 'Checklist', { exact: true }).click()
    await screen.getByRole('button', 'More for this goal').click()
    await screen.getByRole('menuitem', 'Goal memory').click()
    await expect(memory.getByText(rule)).toBeVisible()
    await expect(memory.getByText('Goal memory full')).toBeVisible()
    await expect(memory.getByText(/40 of 40 entries/)).toBeVisible()
    await expect(memory.getByText(reason)).not.toBeVisible()
    await memory.getByText('Why', { exact: true }).click()
    await expect(memory.getByText(reason)).toBeVisible()
    await memory.getByRole('button', 'Edit marker').click()
    await expect(memory.getByLabel('Why (optional)')).toHaveValue(reason)
    await memory.getByLabel('What to remember').fill('Use orange markers.')
    await memory.getByRole('button', 'Save').click()
    await expect(memory.getByText('Use orange markers.')).toBeVisible()
    await memory.getByRole('button', 'Delete marker').click()
    await expect(memory.getByText('Use orange markers.')).toHaveCount(0)
    await expect(memory.getByText('Goal memory full')).toHaveCount(0)
    await expect(shared.getByText('Use ISO dates.')).toBeVisible()
    const fits = await browser.evaluate(() => {
      const dialog = document.querySelector('[data-slot="manager-memory"]')!
      const bounds = dialog.getBoundingClientRect()
      return bounds.left >= 0 && bounds.top >= 0 && bounds.right <= innerWidth && bounds.bottom <= innerHeight && dialog.scrollWidth <= dialog.clientWidth
    })
    expect(fits).toBe(true)
    await app.screenshot(`goal-memory-pruned-${size}`)
    expect((await put(goalApi, 'legend', 'Use a short legend.', undefined, review.retry.token)).status).toBe(200)
  })
}
