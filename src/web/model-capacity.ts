import { randomUUID } from 'node:crypto'
import type { ModelCapacityTarget } from '../../scripts/lib/model-capacity-route.mjs'

export class ModelCapacityError extends Error {
  constructor(readonly code: 'queue-full' | 'queue-timeout' | 'cancelled' | 'run-timeout') {
    super(code)
  }
}

type Lease = { release: () => void }
type Job = {
  id: string
  target: ModelCapacityTarget
  order: number
  queuedAt: number
  cancelRunning: () => void
}
type Waiting = Job & { admit: (lease: Lease) => void; reject: (error: ModelCapacityError) => void; clean: () => void }
type Lane = { active: number; sequence: number; lastGrant: Map<string, number>; byAgent: Map<string, Waiting[]> }
type Limits = { endpoint: (target: ModelCapacityTarget) => number; agent: () => number; waitMs: () => number }

export class ModelCapacity {
  private order = 0
  private readonly lanes = new Map<string, Lane>()
  private readonly waiting = new Map<string, Waiting>()
  private readonly running = new Map<string, Job>()
  private readonly activeByAgent = new Map<string, number>()
  private readonly lastStarts = new Map<string, { ms: number; at: number }>()

  constructor(private readonly limits: Limits) {}

  acquire(target: ModelCapacityTarget, signal: AbortSignal, cancelRunning: () => void): Promise<Lease> {
    if (signal.aborted) return Promise.reject(new ModelCapacityError('cancelled'))
    let pendingForAgent = 0
    for (const job of this.waiting.values()) if (job.target.agent === target.agent) pendingForAgent++
    if (this.waiting.size >= 128 || pendingForAgent >= 16) return Promise.reject(new ModelCapacityError('queue-full'))
    const lane = this.lanes.get(target.endpoint) ?? {
      active: 0, sequence: 0, lastGrant: new Map<string, number>(), byAgent: new Map<string, Waiting[]>(),
    }
    this.lanes.set(target.endpoint, lane)

    return new Promise((admit, reject) => {
      const id = randomUUID()
      const abort = () => this.cancelWaiting(id, 'cancelled')
      const timer = setTimeout(() => this.cancelWaiting(id, 'queue-timeout'), this.limits.waitMs())
      timer.unref()
      const clean = () => { clearTimeout(timer); signal.removeEventListener('abort', abort) }
      const job = { id, target, order: ++this.order, queuedAt: Date.now(), admit, reject, clean, cancelRunning }
      this.waiting.set(id, job)
      const jobs = lane.byAgent.get(target.agent) ?? []
      jobs.push(job)
      lane.byAgent.set(target.agent, jobs)
      signal.addEventListener('abort', abort, { once: true })
      this.pump()
    })
  }

  cancel(id: string): boolean {
    if (this.cancelWaiting(id, 'cancelled')) return true
    const job = this.running.get(id)
    if (!job) return false
    job.cancelRunning()
    return true
  }

  private cancelWaiting(id: string, reason: 'cancelled' | 'queue-timeout'): boolean {
    const job = this.waiting.get(id)
    if (!job) return false
    this.waiting.delete(id)
    const lane = this.lanes.get(job.target.endpoint)!
    const jobs = lane.byAgent.get(job.target.agent)!
    jobs.splice(jobs.indexOf(job), 1)
    if (!jobs.length) lane.byAgent.delete(job.target.agent)
    job.clean()
    job.reject(new ModelCapacityError(reason))
    this.pump()
    return true
  }

  pump(): void {
    for (;;) {
      let chosen: { agent: string; lane: Lane; jobs: Waiting[] } | undefined
      const agentLimit = this.limits.agent()
      for (const [endpoint, lane] of this.lanes) {
        if (!lane.byAgent.size) {
          if (!lane.active) this.lanes.delete(endpoint)
          continue
        }
        // The least recently served agent gets the next turn. FIFO breaks ties
        // between new agents, and each agent keeps its own FIFO of requests.
        const next = [...lane.byAgent]
          .filter(([agent]) => (this.activeByAgent.get(agent) ?? 0) < agentLimit)
          .sort(([a], [b]) => (lane.lastGrant.get(a) ?? 0) - (lane.lastGrant.get(b) ?? 0))[0]
        if (!next) continue
        const [agent, jobs] = next
        const activeLimits = [...this.running.values()]
          .filter(job => job.target.endpoint === endpoint)
          .map(job => this.limits.endpoint(job.target))
        if (lane.active >= Math.min(this.limits.endpoint(jobs[0]!.target), ...activeLimits)) continue
        // A shared agent slot goes to the oldest eligible lane head.
        if (!chosen || jobs[0]!.order < chosen.jobs[0]!.order) chosen = { agent, lane, jobs }
      }
      if (!chosen) return
      const { agent, lane, jobs } = chosen
      const job = jobs.shift()!
      if (!jobs.length) lane.byAgent.delete(agent)
      lane.lastGrant.delete(agent)
      lane.lastGrant.set(agent, ++lane.sequence)
      if (lane.lastGrant.size > 1024) lane.lastGrant.delete(lane.lastGrant.keys().next().value!)
      lane.active++
      this.activeByAgent.set(agent, (this.activeByAgent.get(agent) ?? 0) + 1)
      this.waiting.delete(job.id)
      job.clean()
      this.running.set(job.id, job)
      const at = Date.now()
      this.lastStarts.delete(agent)
      this.lastStarts.set(agent, { at, ms: Math.max(0, at - job.queuedAt) })
      if (this.lastStarts.size > 1024) this.lastStarts.delete(this.lastStarts.keys().next().value!)
      job.admit({ release: () => {
        if (!this.running.delete(job.id)) return
        const active = (this.activeByAgent.get(agent) ?? 1) - 1
        if (active) this.activeByAgent.set(agent, active)
        else this.activeByAgent.delete(agent)
        lane.active--
        this.pump()
      } })
    }
  }

  status(agent: string, targets: ModelCapacityTarget[], showWorkers = false) {
    const active = [...this.running.values()]
    const queued = [...this.waiting.values()]
    const at = Date.now()
    const tasks = (entries: Job[], state: 'running' | 'queued') => entries
      .filter(job => job.target.agent === agent || (showWorkers && job.target.agent === 'worker'))
      .map(job => ({ id: job.id, agent: job.target.agent, provider: job.target.provider, state, ageMs: Math.max(0, at - job.queuedAt) }))
    const endpoints = new Map<string, ModelCapacityTarget[]>()
    for (const target of [...targets, ...active.map(j => j.target), ...queued.map(j => j.target)]) {
      const all = endpoints.get(target.endpoint) ?? []
      if (!all.some(entry => entry.provider === target.provider)) all.push(target)
      endpoints.set(target.endpoint, all)
    }
    return {
      tasks: [...tasks(active, 'running'), ...tasks(queued, 'queued')],
      lastWait: this.lastStarts.get(agent) ?? null,
      endpoints: [...endpoints].map(([endpoint, all]) => ({
        endpoint,
        providers: all.map(target => target.provider),
        limit: Math.min(...all.map(this.limits.endpoint)),
        active: active.filter(job => job.target.endpoint === endpoint).length,
        queued: queued.filter(job => job.target.endpoint === endpoint).length,
      })),
    }
  }
}
