import { createServer, type Server, type ServerResponse } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { makeModelCapacityUrl, readModelCapacityTarget } from '../../scripts/lib/model-capacity-route.mjs'
import { ModelCapacity } from '../web/model-capacity.js'
import { serveModelCapacityRequest } from '../web/model-capacity-proxy.js'

const target = (agent: string, endpoint = 'http://127.0.0.1:8080', provider: 'maya' | 'strata' = 'maya') => ({ agent, endpoint, provider })
const signal = () => new AbortController().signal
const noop = () => {}

it('holds at most two of ten requests and rotates capacity among three agents', async () => {
  const capacity = new ModelCapacity({ agent: () => 1, endpoint: () => 2, waitMs: () => 10000 })
  const running: Array<{ label: string; release: () => void }> = []
  const starts: string[] = []
  const jobs = ['a', 'b', 'a', 'a', 'b', 'a', 'c', 'a', 'b', 'c'].map((agent, index) =>
    capacity.acquire(target(agent), signal(), noop).then(lease => {
      starts.push(agent)
      running.push({ label: agent + index, release: lease.release })
    }),
  )
  await Promise.resolve()
  expect(starts).toEqual(['a', 'b'])
  expect(capacity.status('b', [target('a')]).endpoints[0]).toMatchObject({ active: 2, queued: 8 })
  for (let i = 0; i < jobs.length; i++) {
    expect(running.length).toBeLessThanOrEqual(2)
    if (i === 0) expect(running[0]?.label).toBe('a0')
    running.shift()!.release()
    await Promise.resolve()
  }
  await Promise.all(jobs)
  expect(starts.slice(0, 4)).toEqual(['a', 'b', 'c', 'a'])
  expect(starts).toHaveLength(10)
  expect(capacity.status('a', [target('a')]).endpoints[0]).toMatchObject({ active: 0, queued: 0 })
})

it('shares a slot for one address across providers and removes expired and cancelled waiters', async () => {
  const capacity = new ModelCapacity({ agent: () => 1, endpoint: () => 1, waitMs: () => 40 })
  const a = target('a')
  const b = target('b', a.endpoint, 'strata')
  const first = await capacity.acquire(a, signal(), noop)
  const waiting = capacity.acquire(b, signal(), noop)
  expect(capacity.status('b', [a, b]).endpoints[0]).toMatchObject({ providers: ['maya', 'strata'], active: 1, queued: 1 })
  await expect(waiting).rejects.toMatchObject({ code: 'queue-timeout' })
  const controller = new AbortController()
  const cancelled = capacity.acquire(b, controller.signal, noop)
  controller.abort()
  await expect(cancelled).rejects.toMatchObject({ code: 'cancelled' })
  first.release()
  const next = await capacity.acquire(b, signal(), noop)
  next.release()
  expect(capacity.status('b', [a, b]).endpoints[0]).toMatchObject({ active: 0, queued: 0 })
})

async function listen(server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('test server did not start')
  return `http://127.0.0.1:${address.port}`
}

it('streams separate endpoints in parallel and frees capacity on cancellation, disconnect, failure and timeout', async () => {
  const seen: Array<{ path: string; response: ServerResponse; auth?: string; cookie?: string }> = []
  const closed: string[] = []
  const upstream = createServer((req, res) => {
    req.resume()
    const path = req.url ?? ''
    seen.push({ path, response: res, auth: req.headers.authorization, cookie: req.headers.cookie })
    res.on('close', () => closed.push(path))
    if (path.endsWith('?echo')) {
      req.pipe(res)
    } else if (path.endsWith('?fail')) {
      res.writeHead(500).end('failure')
    } else if (path.endsWith('/v1/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"data":[]}')
    } else if (!path.endsWith('?timeout')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: open\n\n')
    }
  })
  const capacity = new ModelCapacity({ agent: () => 1, endpoint: () => 1, waitMs: () => 2000 })
  const dir = mkdtempSync(join(tmpdir(), 'capacity-proxy-'))
  let runTimeoutMs = 10000
  const proxy = createServer((req, res) => {
    void serveModelCapacityRequest(req, res, {
      capacity, readTarget: part => readModelCapacityTarget(part, dir), runTimeoutMs: () => runTimeoutMs,
    })
  })

  try {
    const base = await listen(upstream)
    const gateway = await listen(proxy)
    const maya = target('a', base + '/maya')
    const strata = target('c', base + '/strata', 'strata')
    const route = (t: typeof maya) => makeModelCapacityUrl(t, gateway, dir)
    const post = (t: typeof maya, suffix: string, controller?: AbortController) =>
      fetch(route(t) + '/v1/messages' + suffix, {
        method: 'POST', body: 'opaque request', signal: controller?.signal,
        headers: { authorization: 'caller credential', cookie: 'dashboard=secret', 'content-type': 'application/json' },
      })

    expect((await fetch(route(maya) + '/v1/models', { headers: { origin: 'https://browser.example.test' } })).status).toBe(404)
    const a = await post(maya, '?first')
    expect(a.headers.get('content-type')).toBe('text/event-stream')
    const waiting = post({ ...maya, agent: 'b' }, '?waiting')
    const c = await post(strata, '?first')
    await vi.waitFor(() => expect(capacity.status('b', [maya, strata]).tasks[0]).toMatchObject({ state: 'queued' }))
    expect(seen.map(entry => entry.path)).toEqual(['/maya/v1/messages?first', '/strata/v1/messages?first'])
    expect(seen.map(({ auth, cookie }) => ({ auth, cookie }))).toEqual([
      { auth: 'Bearer maya-local', cookie: undefined }, { auth: 'Bearer strata-local', cookie: undefined },
    ])
    const queued = capacity.status('b', [maya]).tasks[0]!
    expect(capacity.cancel(queued.id)).toBe(true)
    expect((await waiting).status).toBe(400)
    expect(seen.some(entry => entry.path.endsWith('?waiting'))).toBe(false)
    for (const size of [128, 256]) {
      const client = new AbortController()
      const large = fetch(route({ ...maya, agent: 'b' }) + '/v1/messages?large', {
        method: 'POST', body: 'x'.repeat(size * 1024), signal: client.signal,
      }).catch(e => e.name)
      await vi.waitFor(() => expect(capacity.status('b', [maya]).tasks[0]?.state).toBe('queued'))
      client.abort()
      expect(await large).toBe('AbortError')
      await vi.waitFor(() => expect(capacity.status('b', [maya]).tasks).toHaveLength(0))
    }
    const payload = '0123456789'.repeat(26000)
    const echo = fetch(route({ ...maya, agent: 'b' }) + '/v1/messages?echo', { method: 'POST', body: payload })
    await vi.waitFor(() => expect(capacity.status('b', [maya]).tasks[0]?.state).toBe('queued'))
    const metadata = await fetch(route(maya) + '/v1/models')
    expect(await metadata.json()).toEqual({ data: [] })
    seen[0]!.response.end('data: done\n\n')
    seen[1]!.response.end('data: done\n\n')
    expect(await (await echo).text()).toBe(payload)
    expect(await a.text()).toContain('data: done')
    expect(await c.text()).toContain('data: done')

    expect(seen.some(entry => entry.path.endsWith('?large'))).toBe(false)
    const client = new AbortController()
    const disconnected = await post(maya, '?disconnect', client)
    const next = post({ ...maya, agent: 'b' }, '?fail')
    await vi.waitFor(() => expect(capacity.status('b', [maya]).tasks[0]).toMatchObject({ state: 'queued' }))
    client.abort()
    await expect(disconnected.text()).rejects.toThrow()
    expect((await next).status).toBe(500)
    expect(closed).toContain('/maya/v1/messages?disconnect')

    const active = await post(maya, '?cancel-active')
    const activeTask = capacity.status('a', [maya]).tasks[0]!
    expect(activeTask.state).toBe('running')
    expect(capacity.cancel(activeTask.id)).toBe(true)
    await expect(active.text()).rejects.toThrow()
    await vi.waitFor(() => expect(closed).toContain('/maya/v1/messages?cancel-active'))

    runTimeoutMs = 80
    const timedOut = await post(maya, '?timeout')
    expect(timedOut.status).toBe(504)
    await vi.waitFor(() => expect(capacity.status('a', [maya]).endpoints[0]).toMatchObject({ active: 0, queued: 0 }))
    expect(closed).toContain('/maya/v1/messages?timeout')
  } finally {
    proxy.closeAllConnections()
    upstream.closeAllConnections()
    proxy.close()
    upstream.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('grants the older eligible worker request across different endpoints', async () => {
  const capacity = new ModelCapacity({ agent: () => 1, endpoint: () => 1, waitMs: () => 3000 })
  const maya = target('worker')
  const strata = target('worker', 'http://127.0.0.1:8078', 'strata')
  const first = await capacity.acquire(maya, signal(), noop)
  const older = capacity.acquire(strata, signal(), noop)
  const later = capacity.acquire(maya, signal(), noop)
  first.release()
  expect(capacity.status('worker', []).tasks[0]?.provider).toBe('strata')
  ;(await older).release()
  ;(await later).release()
})
