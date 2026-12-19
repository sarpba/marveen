import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { pipeline } from 'node:stream/promises'
import { modelCapacityPrefix, type ModelCapacityTarget } from '../../scripts/lib/model-capacity-route.mjs'
import { ModelCapacity, ModelCapacityError } from './model-capacity.js'

type ProxyDependencies = {
  capacity: ModelCapacity
  readTarget: (part: string) => ModelCapacityTarget | null
  runTimeoutMs: () => number
}
const requestHeaders = ['accept', 'accept-encoding', 'content-type', 'content-length', 'content-encoding', 'anthropic-version', 'anthropic-beta', 'user-agent']
const responseHeaders = ['content-type', 'content-encoding', 'cache-control', 'retry-after', 'request-id']
const MODEL_PATH = '/v1/messages'

const queuedBodyLimit = 128 * 1024 * 1024
let queuedBytes = 0

function answer(res: ServerResponse, status: number, type: string, message: string): void {
  if (res.destroyed || res.writableEnded) return
  if (res.headersSent) { res.destroy(); return }
  res.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' })
  res.end(JSON.stringify({ type: 'error', error: { type, message } }))
}

function isLocalRequest(req: IncomingMessage): boolean {
  const peer = req.socket.remoteAddress
  return !!peer && (peer === req.socket.localAddress || peer === '::1' || peer.startsWith('127.') || peer.startsWith('::ffff:127.'))
    && !req.headers.origin && !req.headers.forwarded && !Object.keys(req.headers).some(key => key.startsWith('x-forwarded-'))
}

async function relay(req: IncomingMessage, res: ServerResponse, target: ModelCapacityTarget, suffix: string, signal: AbortSignal, buffered: Buffer[]) {
  const upstreamUrl = new URL(target.endpoint + suffix)
  const headers: Record<string, string> = { authorization: `Bearer ${target.provider}-local` }
  for (const key of requestHeaders) {
    const value = req.headers[key]
    if (typeof value === 'string') headers[key] = value
  }
  const upstream = (upstreamUrl.protocol === 'https:' ? httpsRequest : httpRequest)(
    upstreamUrl, { method: req.method, headers, signal },
  )
  const closed = new Promise<void>(resolve => upstream.once('close', resolve))
  try {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      upstream.once('response', resolve)
      upstream.on('error', reject)
      for (const chunk of buffered) upstream.write(chunk)
      buffered.length = 0
      if (req.readableEnded) upstream.end()
      else req.pipe(upstream)
    })
    const status = response.statusCode ?? 502
    // The configured address is the only destination of the request.
    if (status >= 300 && status < 400) {
      response.destroy()
      answer(res, 502, 'api_error', 'The model endpoint returned a redirect.')
      return
    }
    for (const key of responseHeaders) {
      const value = response.headers[key]
      if (typeof value === 'string') res.setHeader(key, value)
    }
    res.writeHead(status)
    await pipeline(response, res, { signal })
  } finally {
    upstream.destroy()
    await closed
  }
}

export async function serveModelCapacityRequest(req: IncomingMessage, res: ServerResponse, deps: ProxyDependencies): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const route = /^([^/]+)(\/v1\/(?:messages(?:\/count_tokens)?|models))$/.exec(url.pathname.slice(modelCapacityPrefix.length))
  const target = route && isLocalRequest(req) ? deps.readTarget(route[1]!) : null
  const path = route?.[2]
  if (!target || !path || req.method !== (path === '/v1/models' ? 'GET' : 'POST')) {
    answer(res, 404, 'not_found_error', 'Model route not found.')
    return
  }

  const controller = new AbortController()
  const cancel = () => controller.abort(new ModelCapacityError('cancelled'))
  const responseClosed = () => { if (!res.writableFinished) cancel() }
  res.once('close', responseClosed)
  req.once('aborted', cancel)
  req.once('error', cancel)
  const buffered: Buffer[] = []
  let release: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (path === MODEL_PATH) {
      // Drain while waiting so backpressure cannot hide a client disconnect.
      let bytes = 0
      const collect = (chunk: Buffer) => {
        if (queuedBytes + chunk.length > queuedBodyLimit) {
          req.pause()
          controller.abort(new ModelCapacityError('queue-full'))
          return
        }
        buffered.push(chunk)
        bytes += chunk.length
        queuedBytes += chunk.length
      }
      req.on('data', collect)
      try {
        release = (await deps.capacity.acquire(target, controller.signal, cancel)).release
      } finally {
        req.pause()
        req.off('data', collect)
        queuedBytes -= bytes
      }
      controller.signal.throwIfAborted()
    }
    timer = setTimeout(() => controller.abort(new ModelCapacityError('run-timeout')),
      path === MODEL_PATH ? deps.runTimeoutMs() : 15000)
    timer.unref()
    await relay(req, res, target, path + url.search, controller.signal, buffered)
  } catch (error) {
    const failure = controller.signal.aborted ? controller.signal.reason : error
    if (failure instanceof ModelCapacityError) {
      if (failure.code === 'cancelled') answer(res, 400, 'invalid_request_error', 'The model request was cancelled.')
      else if (failure.code === 'run-timeout') answer(res, 504, 'timeout_error', 'The model response exceeded the time limit.')
      else answer(res, 429, 'rate_limit_error', 'The model queue is full or the wait exceeded the time limit.')
    } else {
      answer(res, 502, 'api_error', 'The model endpoint did not complete the request.')
    }
  } finally {
    clearTimeout(timer)
    release?.()
    res.off('close', responseClosed)
    req.off('aborted', cancel)
    req.off('error', cancel)
  }
}
