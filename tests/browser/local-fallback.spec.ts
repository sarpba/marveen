import { test, expect } from '@playwright/test'

test('owner can enable local fallback, reload, see the outage and request a return', async ({ page }) => {
  let enabled = false
  let backup = false
  const actions: string[] = []
  await page.route('https://**', route => route.abort())
  await page.route('**/api/**', route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/status', route => route.fulfill({ json: { authenticated: true, method: 'session' } }))
  await page.route('**/api/onboarding/status', route => route.fulfill({ json: { needsOnboarding: false } }))
  await page.route('**/api/agents/demo/local-fallback', route => {
    const action = route.request().postDataJSON().action
    actions.push(action)
    if (action === 'restore') backup = false
    else enabled = action === 'enable'
    return route.fulfill({ json: { enabled, backup } })
  })
  await page.route('**/api/agents/demo/model-switch?*', route => {
    const model = { provider: backup ? 'strata' : 'maya', model: 'test' }
    return route.fulfill({ json: {
      fallback: { enabled, backup, reason: backup ? 'backup' : enabled ? 'monitoring' : 'disabled',
        change: backup ? { at: 1760000000000, reason: 'outage' } : undefined },
      state: { phase: 'ready', saved: model, running: model },
      performance: { endpoint: { status: 'reachable' }, context: { tokens: null, source: 'unknown' } },
    } })
  })
  await page.addInitScript(() => { localStorage.setItem('marveen.lang', 'en') })
  async function open() {
    await page.goto('/index.html')
    await page.evaluate(`currentAgent = { name: 'demo' }
      agentDetailOverlay.classList.add('active')
      switchAgentTab('settings')
      refreshModelSwitchState('demo')`)
  }
  await open()
  const toggle = page.locator('#agentLocalFallbackEnabled')
  await expect(toggle).not.toBeChecked()
  await toggle.check()
  await expect(page.locator('#agentLocalFallbackStatus')).toContainText('Monitoring Maya')
  backup = true
  await open()
  await expect(toggle).toBeChecked()
  await expect(page.locator('#agentLocalFallbackChange')).toContainText('Maya outage')
  await page.locator('#agentLocalFallbackRestore').click()
  await expect(page.locator('#agentLocalFallbackRestore')).toBeHidden()
  await expect(page.locator('#agentModelSaved')).toContainText('Maya')
  await toggle.uncheck()
  await expect(page.locator('#agentLocalFallbackStatus')).toHaveText('Off')
  expect(actions).toEqual(['enable', 'restore', 'disable'])
})
