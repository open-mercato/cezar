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
    const open = screen.getByRole('button', 'Open shared memory')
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
    expect(await browser.evaluate(() => document.querySelector<HTMLDetailsElement>('[data-slot="manager-memory"] details')?.open)).toBe(false)
    await dialog.getByText('Why', { exact: true }).click()
    await expect(dialog.getByText(why)).toBeVisible()
    await browser.evaluate(() => document.querySelector('[data-slot="manager-memory-entry"]')?.scrollIntoView({ block: 'start' }))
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
}
