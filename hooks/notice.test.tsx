import { test, expect, mock } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { LimitWindow } from '../types'
import { limitNote } from './register'

const NOW = new Date(2026, 11, 12, 10).getTime()
const IN_2H = new Date(NOW + 2 * 60 * 60_000).toISOString()
const IN_7H = new Date(NOW + 7 * 60 * 60_000).toISOString()

function session(on: On) {
  mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('ui.toast', () => ({ value: undefined }) as never)
  on('process.run', () => ({ value: { code: 0, stdout: '', stderr: '' } }) as never)
  return mock.session(on)
}

const five = (percent: number, resetsAt = IN_2H): LimitWindow[] => [
  { kind: 'five_hour', percentUsed: percent, resetsAt },
  { kind: 'seven_day', percentUsed: 40 },
]

const notes = (rows: ReturnType<typeof mock.session>) =>
  rows.appended().filter(row => row.door === 'note').map(row => JSON.stringify(row.message))

test('past 90% Claude reads one note per window, in the conversation', async ($, on) => {
  const rows = session(on)
  const measure = (limits: LimitWindow[]) =>
    $.session.measure({ context: { window: 200000 } as never, rateLimits: limits, changed: ['rateLimits'] })
  await measure(five(80))
  await measure(five(89))
  expect(notes(rows)).toEqual([])
  await measure(five(91))
  await measure(five(96))
  expect(notes(rows).length).toBe(1)
  expect(notes(rows)[0]).toContain('the 5-hour usage limit is at 91%, resetting in 2 h')
  expect(notes(rows)[0]).toContain('weekly 40%')
  // the window reset and filled up again: told again
  await measure(five(10, IN_7H))
  await measure(five(92, IN_7H))
  expect(notes(rows).length).toBe(2)
})

test('with the switch off Claude is not told', { options: { limitNotice: false } }, async ($, on) => {
  const rows = session(on)
  await $.session.measure({ context: { window: 200000 } as never, rateLimits: five(80), changed: ['rateLimits'] })
  await $.session.measure({ context: { window: 200000 } as never, rateLimits: five(95), changed: ['rateLimits'] })
  expect(notes(rows)).toEqual([])
})

test('the note names the windows near their limit, the others in brief, and what to do', () => {
  const text = limitNote([{ kind: 'seven_day', percentUsed: 93.4 }], five(50), NOW)
  expect(text).toContain('the weekly usage limit is at 93%')
  expect(text).toContain('(5-hour 50%)')
  expect(text).toContain('good stopping point')
  expect(text).toContain('not a request from the user')
})
