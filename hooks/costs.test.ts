import { test, expect } from 'claude-code/testing'

import type { PlanCosts } from '../types'
import { toastSafe } from './plan-progress'
import { charge, duration, finishedBetween, forecastPlan, stalled, syncClocks, usdText } from './costs'

const MIN = 60_000

test('clocks start when a task is under way, stop once done, and restart when reopened', () => {
  const empty: PlanCosts = { path: 'p.md', tasks: {} }
  const started = syncClocks(empty, [{ key: 'A1', status: 'in_progress' }, { key: 'B1', status: 'pending' }], 0)
  expect(started.tasks.A1).toEqual({ startedAt: 0, usd: 0, five: 0 })
  expect(started.tasks.B1).toBeUndefined()
  // nothing changed: the same object, so nothing is written
  expect(syncClocks(started, [{ key: 'A1', status: 'in_progress' }], 5 * MIN)).toBe(started)
  const done = syncClocks(started, [{ key: 'A1', status: 'completed' }], 12 * MIN)
  expect(done.tasks.A1?.endedAt).toBe(12 * MIN)
  expect(syncClocks(done, [{ key: 'A1', status: 'completed' }], 20 * MIN)).toBe(done)
  const reopened = syncClocks(done, [{ key: 'A1', status: 'in_progress' }], 30 * MIN)
  expect(reopened.tasks.A1?.endedAt).toBeUndefined()
  expect(reopened.tasks.A1?.startedAt).toBe(0)
  // a task seen only done was never timed
  expect(syncClocks(empty, [{ key: 'C1', status: 'completed' }], 1).tasks.C1).toBeUndefined()
})

test('a spend is split between the tasks under way, and none is charged with none', () => {
  const shown = [
    { key: 'A1', status: 'in_progress' as const },
    { key: 'B1', status: 'in_progress' as const },
    { key: 'C1', status: 'completed' as const },
  ]
  const costs = syncClocks({ path: 'p.md', tasks: {} }, shown, 0)
  const charged = charge(costs, shown, 1, 4)
  expect(charged.tasks.A1).toEqual({ startedAt: 0, usd: 0.5, five: 2 })
  expect(charged.tasks.B1).toEqual({ startedAt: 0, usd: 0.5, five: 2 })
  expect(charge(costs, [{ key: 'A1', status: 'pending' }], 1, 1)).toBe(costs)
})

test('the forecast takes the done tasks average, less what the ones under way already took', () => {
  const costs: PlanCosts = {
    path: 'p.md',
    tasks: {
      A1: { startedAt: 0, endedAt: 10 * MIN, usd: 2, five: 4 },
      A2: { startedAt: 10 * MIN, endedAt: 30 * MIN, usd: 4, five: 8 },
      B1: { startedAt: 30 * MIN, usd: 1, five: 2 },
    },
  }
  const shown = [
    { key: 'A1', status: 'completed' as const },
    { key: 'A2', status: 'completed' as const },
    { key: 'B1', status: 'in_progress' as const },
    { key: 'B2', status: 'pending' as const },
  ]
  // averages: 15 min, $3, 6%; B1 has 5 min, $1 and 2% behind it
  const ahead = forecastPlan(costs, shown, 35 * MIN, 50, undefined)
  expect(ahead?.remaining).toBe(2)
  expect(ahead?.ms).toBe(25 * MIN)
  expect(ahead?.usd).toBe(5)
  expect(ahead?.five).toBe(10)
  expect(ahead?.fits).toBe(true)
  // with a learned rate of $0.05 per percent, the dollars tell: 100%
  expect(forecastPlan(costs, shown, 35 * MIN, 50, 0.05)?.fits).toBe(false)
  // nothing done yet, or nothing left: no forecast
  expect(forecastPlan(costs, shown.slice(2), 35 * MIN, 50, undefined)).toBeNull()
  expect(forecastPlan(costs, shown.slice(0, 2), 35 * MIN, 50, undefined)).toBeNull()
})

test('durations and dollars read short', () => {
  expect(duration(20_000)).toBe('20 s')
  expect(duration(12 * MIN)).toBe('12 min')
  expect(duration(65 * MIN)).toBe('1 h 05 min')
  expect(usdText(0.842)).toBe('$0.84')
  expect(usdText(12.34)).toBe('$12.3')
})

test('what just finished, and what stalled: told once, until something is spent on it', () => {
  const shown = [{ key: 'A1', status: 'in_progress' as const }]
  const was: PlanCosts = { path: 'p.md', tasks: { A1: { startedAt: 0, usd: 0, five: 0 } } }
  const done = syncClocks(was, [{ key: 'A1', status: 'completed' }], 5 * MIN)
  expect(finishedBetween(was, done)).toEqual(['A1'])
  expect(finishedBetween(done, done)).toEqual([])
  expect(stalled(was, shown, 19 * MIN, 20 * MIN)).toEqual([])
  expect(stalled(was, shown, 20 * MIN, 20 * MIN)).toEqual(['A1'])
  const warned: PlanCosts = { ...was, tasks: { A1: { startedAt: 0, usd: 0, five: 0, isWarned: true } } }
  expect(stalled(warned, shown, 40 * MIN, 20 * MIN)).toEqual([])
  const busy = charge(warned, shown, 0.1, 0, 30 * MIN)
  expect(busy.tasks.A1?.isWarned).toBeUndefined()
  expect(stalled(busy, shown, 45 * MIN, 20 * MIN)).toEqual([])
  expect(stalled(busy, shown, 50 * MIN, 20 * MIN)).toEqual(['A1'])
})

test('a notice carries no control, bidi or zero-width character, on one line, capped', () => {
  expect(toastSafe('✔ Task A1: ‮evil​⁦ tytuł\n\x1b[31mred')).toBe('✔ Task A1: evil tytuł [31mred')
  expect(toastSafe('x'.repeat(300)).length).toBe(200)
  expect(toastSafe('Plan „Kolory” ukończony: 2 zadań, 5 s · $0.10.')).toBe('Plan „Kolory” ukończony: 2 zadań, 5 s · $0.10.')
})
