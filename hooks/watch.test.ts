import { test, expect } from 'claude-code/testing'

import { AWAKE, afterLook, onTick } from './watch'
import type { Watch } from './watch'

// The ticks on which the watch looks, over `ticks` ticks with nothing changing.
function looks(ticks: number, from: Watch = AWAKE): number[] {
  let watch = from
  const at: number[] = []
  for (let i = 0; i < ticks; i++) {
    const tick = onTick(watch)
    watch = tick.watch
    if (tick.isLooking) {
      at.push(i)
      watch = afterLook(watch, false)
    }
  }
  return at
}

test('the watch slows while nothing changes: 3 s, then 6, 12 and 30 s', () => {
  const at = looks(120)
  // every tick for the first ten looks
  expect(at.slice(0, 10)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  const gaps = at.slice(1).map((tick, i) => tick - (at[i] ?? 0))
  expect(gaps.slice(10, 19).every(gap => gap === 2)).toBe(true)
  expect(gaps.slice(20, 29).every(gap => gap === 4)).toBe(true)
  expect(gaps[gaps.length - 1]).toBe(10)
  // about a sixth of the looks of a plain 3 s tick over six minutes
  expect(at.length).toBeLessThan(45)
})

test('a change, or any activity, makes it look every tick again', () => {
  let watch: Watch = { quiet: 40, skip: 9 }
  expect(onTick(watch).isLooking).toBe(false)
  watch = afterLook(watch, true)
  expect(watch).toEqual(AWAKE)
  expect(looks(3, watch)).toEqual([0, 1, 2])
})
