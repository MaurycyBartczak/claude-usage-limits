// How often the pane looks at the plan file: every tick while things change,
// less and less often once nothing does, every tick again on any activity.

// ticks in a row with nothing changed, and ticks still to skip
export type Watch = { quiet: number; skip: number }

export const AWAKE: Watch = { quiet: 0, skip: 0 }

// After a look: what to skip before the next one. With 3 s ticks: 3 s for
// the first half minute of quiet, then 6 s, 12 s, and 30 s from then on.
export function afterLook(watch: Watch, hasChanged: boolean): Watch {
  const quiet = hasChanged ? 0 : watch.quiet + 1
  const skip = quiet < 10 ? 0 : quiet < 20 ? 1 : quiet < 30 ? 3 : 9
  return { quiet, skip }
}

// A tick: whether to look now, and the state after it.
export function onTick(watch: Watch): { isLooking: boolean; watch: Watch } {
  if (watch.skip > 0) return { isLooking: false, watch: { ...watch, skip: watch.skip - 1 } }
  return { isLooking: true, watch }
}
