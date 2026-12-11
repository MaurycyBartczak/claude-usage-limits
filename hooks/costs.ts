import type { PlanCosts, TaskCost, TaskStatus } from '../types'

// What a plan's tasks took: wall time from first started to done, and the
// dollars and 5h-limit percent spent while each was under way. A spend while
// several tasks run (subagents in parallel) is split between them.

export type ShownTask = { key: string; status: TaskStatus }

function same(a: TaskCost | undefined, b: TaskCost): boolean {
  return !!a && a.startedAt === b.startedAt && a.endedAt === b.endedAt
}

// Starts the clock of a task seen under way, stops it once the task is done,
// restarts it when a done task is reopened. Returns `costs` itself when
// nothing changed, so a caller writes only on a change.
export function syncClocks(costs: PlanCosts, shown: ShownTask[], now: number): PlanCosts {
  let tasks: Record<string, TaskCost> | null = null
  for (const { key, status } of shown) {
    const was = costs.tasks[key]
    let next: TaskCost | undefined
    if (status === 'in_progress') {
      next = was ? { ...was, endedAt: undefined } : { startedAt: now, usd: 0, five: 0 }
      if (was && was.endedAt === undefined) next = was
    } else if (status === 'completed' && was && was.endedAt === undefined) {
      next = { ...was, endedAt: now }
    }
    if (next && !same(was, next)) {
      tasks = tasks ?? { ...costs.tasks }
      tasks[key] = next
    }
  }
  return tasks ? { ...costs, tasks } : costs
}

// A spend of `usd` dollars and `five` percent of the 5h limit, split between
// the tasks under way. Nothing under way, nothing charged.
export function charge(costs: PlanCosts, shown: ShownTask[], usd: number, five: number, now?: number): PlanCosts {
  const active = shown.filter(one => one.status === 'in_progress' && costs.tasks[one.key])
  if (active.length === 0 || (usd <= 0 && five <= 0)) return costs
  const tasks = { ...costs.tasks }
  for (const { key } of active) {
    const was = tasks[key]
    if (!was) continue
    tasks[key] = {
      ...was,
      usd: was.usd + Math.max(usd, 0) / active.length,
      five: was.five + Math.max(five, 0) / active.length,
      ...(now === undefined ? {} : { lastAt: now, isWarned: undefined }),
    }
  }
  return { ...costs, tasks }
}

// Tasks whose clocks stopped between two states: just done.
export function finishedBetween(was: PlanCosts, next: PlanCosts): string[] {
  return Object.keys(next.tasks).filter(key => next.tasks[key]?.endedAt !== undefined && was.tasks[key]?.endedAt === undefined)
}

// Tasks under way with nothing spent on them for `quietMs`, not told yet.
export function stalled(costs: PlanCosts, shown: ShownTask[], now: number, quietMs: number): string[] {
  return shown
    .filter(one => one.status === 'in_progress')
    .map(one => one.key)
    .filter(key => {
      const cost = costs.tasks[key]
      return !!cost && !cost.isWarned && cost.endedAt === undefined && now - (cost.lastAt ?? cost.startedAt) >= quietMs
    })
}

export function elapsed(cost: TaskCost, now: number): number {
  return Math.max((cost.endedAt ?? now) - cost.startedAt, 0)
}

export type PlanForecast = {
  // tasks not done yet
  remaining: number
  // done tasks measured, the forecast's base
  measured: number
  usd: number
  ms: number
  // percent of the 5h limit the rest takes, null with no rate known
  five: number | null
  // whether that fits in what is left of the current 5h window
  fits: boolean | null
}

// The rest of the plan, from what its measured done tasks took on average,
// less what the tasks under way have taken so far. `usdPerPercent`: dollars
// per 1% of the 5h limit, learned by the bars, used when the tasks' own
// percent readings are too coarse to tell.
export function forecastPlan(
  costs: PlanCosts,
  shown: ShownTask[],
  now: number,
  fiveUsed: number | null,
  usdPerPercent: number | undefined,
): PlanForecast | null {
  const done = shown
    .filter(one => one.status === 'completed')
    .map(one => costs.tasks[one.key])
    .filter((cost): cost is TaskCost => !!cost && cost.endedAt !== undefined)
  const open = shown.filter(one => one.status !== 'completed')
  if (done.length === 0 || open.length === 0) return null
  const avg = (pick: (cost: TaskCost) => number) => done.reduce((sum, cost) => sum + pick(cost), 0) / done.length
  const avgUsd = avg(cost => cost.usd)
  const avgMs = avg(cost => elapsed(cost, now))
  const avgFive = avg(cost => cost.five)
  let usd = 0
  let ms = 0
  let five = 0
  for (const one of open) {
    const sofar = costs.tasks[one.key]
    usd += Math.max(avgUsd - (sofar?.usd ?? 0), 0)
    ms += Math.max(avgMs - (sofar ? elapsed(sofar, now) : 0), 0)
    five += Math.max(avgFive - (sofar?.five ?? 0), 0)
  }
  // whole-percent readings move in steps: dollars tell small tasks better
  const percent = usdPerPercent && usdPerPercent > 0 ? usd / usdPerPercent : avgFive > 0 ? five : null
  return {
    remaining: open.length,
    measured: done.length,
    usd,
    ms,
    five: percent,
    fits: percent === null || fiveUsed === null ? null : fiveUsed + percent <= 100,
  }
}

// "45 s", "12 min", "1 h 05 min".
export function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (ms < 60_000) return `${Math.max(Math.round(ms / 1000), 1)} s`
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
}

export function usdText(usd: number): string {
  return usd >= 10 ? `$${usd.toFixed(1)}` : `$${usd.toFixed(2)}`
}
