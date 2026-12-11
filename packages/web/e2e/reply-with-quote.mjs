// Run from the repository root with CEZ_QUOTE_BASE_URL pointing at the compiled cockpit
// and CEZ_QUOTE_FIXTURE_URL pointing at a disposable dry-run server with "full" New View fixtures.
// All API reads use the fixture server. API writes and subscription sockets are blocked.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

function localOrigin(value) {
  const url = new URL(value)
  assert.equal(url.protocol, 'http:')
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  return url.origin
}

const base = localOrigin(process.env.CEZ_QUOTE_BASE_URL)
const fixtures = localOrigin(process.env.CEZ_QUOTE_FIXTURE_URL)

async function fixture(path) {
  const response = await fetch(fixtures + path, { signal: AbortSignal.timeout(5000) })
  assert.ok(response.ok, `Fixture API ${path}: ${response.status}`)
  return response.json()
}

const health = await fixture('/api/v1/health')
assert.ok(health.checks.some((check) => check.version?.includes('CEZ_DRY_RUN=1')), 'Expected a disposable dry-run fixture server')
const { runs } = await fixture('/api/v1/workspace/runs-index')
const run = (title) => {
  const found = runs.find((candidate) => candidate.title === title)
  assert.ok(found, `Missing fixture task: ${title}`)
  return `${found.projectId}/${found.id}`
}

const goalPath = '/ws/delivery/goals/ship-checkout-v2'
const goalReply = 'Before the flag flips, one call on rollout.'
const managerReply = 'All clear: no stale PRs, main is green.'
const taskReply = 'Okay — looking into: Summarize what this project does.'
const routes = [
  { name: 'Classic manager', path: '/manager/delivery', reply: managerReply, body: 'manager-assistant', composer: 'Message Delivery' },
  { name: 'New View goal', path: goalPath, reply: goalReply, body: 'manager-assistant', composer: 'Write about Ship checkout v2', goal: true },
  { name: 'New View workspace', path: '/ws/delivery/chat', reply: managerReply, body: 'manager-assistant', composer: 'Tell the workspace what you need' },
  { name: 'New View task', path: `/w/tasks/${run('Search: synonyms for sizes')}`, reply: taskReply, body: 'assistant-message' },
  { name: 'New View goal task', path: `${goalPath}/tasks/${run('Checkout v2 summary step')}`, reply: taskReply, body: 'assistant-message' },
]

async function textPoints(paragraph, boundary) {
  await paragraph.scrollIntoViewIfNeeded()
  return paragraph.evaluate((paragraph, boundary) => {
    const node = paragraph.firstChild
    if (!(node instanceof Text)) throw new Error('Expected a reply paragraph beginning with text')
    const range = new Range()
    const point = (index, fraction) => {
      range.setStart(node, index)
      range.setEnd(node, index + 1)
      const rect = range.getBoundingClientRect()
      return { x: rect.x + rect.width * fraction, y: rect.y + rect.height / 2 }
    }
    const meta = paragraph.closest('article')?.querySelector('[data-slot="manager-message-meta"]')
    const time = meta?.lastElementChild?.getBoundingClientRect()
    if (boundary && !time) throw new Error('Expected a visible manager timestamp')
    return {
      start: boundary ? { x: time.right + 20, y: time.y + time.height / 2 } : point(0, 0.1),
      end: point(node.length - 1, 0.95),
      word: point(3, 0.5),
    }
  }, boundary)
}

async function drag(page, start, end) {
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 10 })
  await page.mouse.up()
}

async function selectOnPhone(context, page, paragraph, points) {
  // A real touch sequence through Chromium's input pipeline. Headless Chromium on macOS
  // can deliver the events without exposing its OS selection UI to the browser.
  const touch = await context.newCDPSession(page)
  try {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [points.word] })
    await new Promise((resolve) => setTimeout(resolve, 750))
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    await touch.detach()
  }
  const nativeText = await page.evaluate(() => getSelection()?.toString().trim())
  if (nativeText) return 'native long press'
  await paragraph.evaluate((element) => {
    // Check native selection CSS before seeding the same Selection a phone would produce.
    for (let node = element; node; node = node.parentElement) {
      if (getComputedStyle(node).userSelect === 'none') throw new Error('Reply text blocks native selection')
    }
    if (!matchMedia('(pointer: coarse)').matches) throw new Error('Expected a coarse touch pointer')
    const range = document.createRange()
    range.selectNodeContents(element)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
  })
  return 'touch hold + seeded Selection + trusted tap'
}

async function assertDraft(composer, value, caret) {
  assert.deepEqual(await composer.evaluate((el) => ({
    value: el.value,
    start: el.selectionStart,
    end: el.selectionEnd,
    focused: document.activeElement === el,
  })), { value, start: caret, end: caret, focused: true })
}

const browser = await chromium.launch({ headless: true, timeout: 15_000 })
try {
  for (const phone of [false, true]) {
    const viewport = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }
    for (const target of routes) {
      const context = await browser.newContext({ viewport, hasTouch: phone, isMobile: phone, serviceWorkers: 'block' })
      try {
        const writes = []
        await context.routeWebSocket('**/*', (socket) => socket.close())
        await context.route('**/*', async (route) => {
          const request = route.request()
          const url = new URL(request.url())
          if (url.origin !== base) return route.abort()
          if (!['GET', 'HEAD'].includes(request.method())) {
            if (request.method() === 'POST' && /\/(messages|continue)$/.test(url.pathname)) writes.push(url.pathname)
            return route.abort()
          }
          if (url.pathname.startsWith('/api/')) return route.continue({ url: fixtures + url.pathname + url.search })
          return route.continue()
        })
        const page = await context.newPage()
        page.setDefaultTimeout(7500)
        await page.goto(base + target.path, { waitUntil: 'domcontentloaded' })
        const paragraph = page.locator(`[data-slot="${target.body}"] [data-slot="chat-message-content"] p`)
          .getByText(target.reply, { exact: true })
        await paragraph.waitFor()
        await page.evaluate(() => document.fonts.ready)
        const composer = target.composer
          ? page.getByRole('textbox', { name: target.composer, exact: true })
          : page.locator('[data-route="task-thread"] [data-slot="composer"] textarea')
        const toolbar = page.getByRole('toolbar', { name: 'Selected text' })
        const quote = toolbar.getByRole('button', { name: 'Reply with quote', exact: true })
        if (target.goal) await page.getByRole('textbox', { name: /^Answer:/ }).waitFor()
        const points = await textPoints(paragraph, !phone && target.goal)
        let gesture = 'native drag'
        if (phone) gesture = await selectOnPhone(context, page, paragraph, points)
        else await drag(page, points.start, points.end)
        const passage = await page.evaluate(() => getSelection()?.toString().trim())
        assert.ok(passage && target.reply.includes(passage), `${target.name} selected "${passage}"`)
        if (!phone && target.goal) assert.equal(passage, goalReply)
        await quote.waitFor()
        if (target.name === 'Classic manager') {
          await toolbar.getByRole('button', { name: /^Add to chat/ }).waitFor()
          await toolbar.getByRole('button', { name: 'Reply', exact: true }).waitFor()
        }
        const rect = await toolbar.boundingBox()
        assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= viewport.width && rect.y >= 0 && rect.y + rect.height <= viewport.height)
        if (phone) await quote.tap()
        else await quote.click()
        const block = `> ${passage}\n\n`
        await assertDraft(composer, block, block.length)

        if (target.goal && !phone) {
          await composer.fill('Before  after')
          await composer.evaluate((el) => el.setSelectionRange(6, 6))
          const inner = await textPoints(paragraph, false)
          await drag(page, inner.start, inner.end)
          const chord = await quote.getAttribute('aria-keyshortcuts')
          assert.match(chord, /^(Meta|Control)\+Shift\+L$/)
          await page.keyboard.press(chord)
          await assertDraft(composer, `Before\n\n${block}  after`, `Before\n\n${block}`.length)

          const user = page.locator('[data-slot="manager-user"]').getByText('What is left before we can flip the flag?', { exact: true })
          await user.evaluate((element) => {
            // Focusing the composer can move the transcript. Select the exact user row
            // to test eligibility without relying on pointer coordinates after that scroll.
            const range = document.createRange()
            range.selectNodeContents(element)
            getSelection().removeAllRanges()
            getSelection().addRange(range)
          })
          await page.keyboard.press('Shift')
          assert.equal(await page.evaluate(() => getSelection()?.toString().trim()), 'What is left before we can flip the flag?')
          assert.equal(await toolbar.count(), 0)
          assert.equal(await composer.inputValue(), `Before\n\n${block}  after`)
        }
        assert.deepEqual(writes, [], 'Quoting must not submit or answer a message')
        console.log(`${viewport.width}×${viewport.height} ${target.name}: ${gesture}, quote in the same composer with focus and caret`)
      } finally {
        await context.close()
      }
    }
  }
} finally {
  await browser.close()
}
