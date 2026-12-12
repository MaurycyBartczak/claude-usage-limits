// Progress on the shown plan: clocks and costs, notices, the subagents at
// work, and ticks written back to the file.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { PlanCosts, PlanFile, RunningAgent, TaskCost } from '../types'
import { liveAgents, nextStages, stageOf } from './sdd'
import { charge, duration, elapsed, finishedBetween, stalled, syncClocks, usdText } from './costs'
import type { ShownTask } from './costs'
import type { Strings } from './i18n'
import { startedBy, taskStatus, tickTask } from './plan'
import { noteRecent, keepCosts, shownPlan, costsOf, setMark, samePath } from './plan-state'
import { mayWrite, loadPlanFile } from './plan-files'

// the state this module reads and writes, declared here as the engine's scan wants
const planFile = atom({ plugin: 'usage-limits', key: 'planFile' } as const, null)
const marks = atom({ plugin: 'usage-limits', key: 'marks' } as const, null)
const agents = atom({ plugin: 'usage-limits', key: 'agents' } as const, [])
const stages = atom({ plugin: 'usage-limits', key: 'stages' } as const, null)

let agentSeq = 0

// With /config's write-back on: a task done that the file does not show
// done yet gets its checkboxes ticked in the file (or a ✅ on its heading).
let isWritingBack = false

let isWriting = false

// A press on a task passes through done on its way round, and a tick in the
// file is not taken back: after a press the file waits for it to settle.
const SETTLE_MS = 5000
let heldUntil = 0

export function holdWriteBack(now: number): void {
  heldUntil = now + SETTLE_MS
}

// toasts when a task or the plan is done, and when a task stalls
let isToasting = true

let strings: Strings | null = null

export const QUIET_MS = 20 * 60_000

// A notice's text as the screen may show it: titles come from the plan file,
// so no control, bidi or zero-width character, one line, capped.
export const TOAST_CHARS = 200

export function toastSafe(text: string): string {
  const flat = text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > TOAST_CHARS ? `${flat.slice(0, TOAST_CHARS - 1)}…` : flat
}

export function toast($: EngineInterface, text: string): void {
  try {
    void Promise.resolve($.ui.toast(toastSafe(text))).catch(() => undefined)
  } catch {
    // no surface to tell
  }
}

export function costText(cost: TaskCost | undefined, now: number): string {
  if (!cost) return ''
  return [duration(elapsed(cost, now)), cost.usd >= 0.005 ? usdText(cost.usd) : ''].filter(Boolean).join(' · ')
}

export async function forgetAgent($: EngineInterface, isIt: (one: RunningAgent) => boolean): Promise<void> {
  if ((await read($, agents)).some(isIt)) await update($, agents, list => list.filter(one => !isIt(one)))
}

// A background subagent's run ended (its turn.complete, raised in register).
export async function agentDone($: EngineInterface, agentId: string): Promise<void> {
  await forgetAgent($, one => one.agentId === agentId).catch(() => undefined)
}

// A subagent the main loop dispatches: the plan task it is for (named in its
// description, else the one task under way) starts, takes the stage, and
// lists the subagent under it. Null when no plan is shown.
export async function dispatched($: EngineInterface, description: string, subagentType?: string): Promise<RunningAgent | null> {
  const file = await read($, planFile)
  if (!file) return null
  const reported = await read($, marks)
  const ids = startedBy(description, file.tasks)
  for (const id of ids) {
    const was = reported && samePath(reported.path, file.path) ? reported.states[id] : undefined
    if (was === undefined) await setMark($, file.path, id, 'in_progress')
  }
  await trackPlan($).catch(() => undefined)
  const shown = await shownPlan($)
  const under = shown?.keys.filter(one => one.status === 'in_progress') ?? []
  const task = ids[0] ?? (under.length === 1 ? under[0]?.key : undefined)
  const stage = stageOf(description, subagentType)
  if (task && stage) {
    await update(
      $,
      stages,
      was => nextStages(was && samePath(was.path, file.path) ? was : { path: file.path, tasks: {} }, task, stage),
      { lasts: 'transcript' },
    )
  }
  const now = await $.clock.now()
  const label = (subagentType && subagentType !== 'general-purpose' ? subagentType : description).slice(0, 60)
  const entry: RunningAgent = { id: `a${++agentSeq}-${now}`, task, stage, label, startedAt: now }
  await update($, agents, list => [...liveAgents(list, now), entry])
  return entry
}

// Tells the person what just finished, and what has stalled.
export async function tell($: EngineInterface, shown: { file: PlanFile; keys: ShownTask[] }, was: PlanCosts, next: PlanCosts, now: number): Promise<PlanCosts> {
  const t = strings
  if (!isToasting || !t) return next
  const titleOf = (key: string) => shown.file.tasks[shown.keys.findIndex(one => one.key === key)]?.title ?? key
  for (const key of finishedBetween(was, next)) toast($, t.tasks.taskDone(titleOf(key), costText(next.tasks[key], now)))
  const isAllDone = shown.keys.every(one => one.status === 'completed')
  // reopened: it may be done again later
  if (!isAllDone && next.doneAt !== undefined) next = { ...next, doneAt: undefined }
  // told once, and only for a plan worked on here (a timed task), not one loaded done
  if (isAllDone && next.doneAt === undefined && Object.keys(next.tasks).length > 0) {
    next = { ...next, doneAt: now }
    const timed = Object.values(next.tasks)
    const usd = timed.reduce((sum, cost) => sum + cost.usd, 0)
    const start = Math.min(...timed.map(cost => cost.startedAt))
    const details = [timed.length > 0 ? duration(now - start) : '', usd >= 0.005 ? usdText(usd) : ''].filter(Boolean).join(' · ')
    toast($, t.tasks.planDone(shown.file.title || (shown.file.path.split(/[\\/]/).pop() ?? ''), shown.keys.length, details))
  }
  const quiet = stalled(next, shown.keys, now, QUIET_MS)
  if (quiet.length === 0) return next
  const tasks = { ...next.tasks }
  for (const key of quiet) {
    const cost = tasks[key]
    if (!cost) continue
    toast($, t.tasks.stalled(titleOf(key), Math.round((now - (cost.lastAt ?? cost.startedAt)) / 60_000)))
    tasks[key] = { ...cost, isWarned: true }
  }
  return { ...next, tasks }
}

export async function writeBack($: EngineInterface, shown: { file: PlanFile; keys: ShownTask[] }): Promise<void> {
  if (!isWritingBack || isWriting) return
  const due = shown.keys.filter((one, i) => {
    const own = shown.file.tasks[i]
    return one.status === 'completed' && own !== undefined && taskStatus(own) !== 'completed'
  })
  if (due.length === 0 || !(await mayWrite($, shown.file.path))) return
  isWriting = true
  try {
    // the file as shown, or nothing: one changed since is read again first
    if ((await $.fs.stat(shown.file.path)).mtimeMs !== shown.file.mtimeMs) return
    let text = await $.fs.read(shown.file.path)
    let changed = false
    for (const { key } of due) {
      const at = shown.keys.findIndex(one => one.key === key)
      const next = tickTask(text, key, shown.file.tasks[at]?.title)
      if (next !== null) {
        text = next
        changed = true
      }
    }
    if (!changed) return
    await $.fs.write(shown.file.path, text)
    const fresh = await loadPlanFile($, shown.file.path, shown.file.ledgerPath)
    await update($, planFile, () => fresh, { lasts: 'transcript' })
  } finally {
    isWriting = false
  }
}

// Starts and stops the clocks of the shown plan's tasks as they change, and
// writes the ticks back to the file when asked to.
export async function trackPlan($: EngineInterface): Promise<void> {
  const shown = await shownPlan($)
  if (!shown) return
  await noteRecent($, shown.file, shown.keys).catch(() => undefined)
  const was = await costsOf($, shown.file.path)
  const now = await $.clock.now()
  const synced = syncClocks(was, shown.keys, now)
  const next = await tell($, shown, was, synced, now)
  if (next !== was) await keepCosts($, next)
  if (now >= heldUntil) await writeBack($, shown).catch(() => undefined)
}

// A spend the bars saw (dollars, and 5h percent from a reading of this
// session's own): it goes to the shown plan's tasks under way.
export async function chargePlan($: EngineInterface, usd: number, five: number): Promise<void> {
  try {
    const shown = await shownPlan($)
    if (!shown) return
    const was = await costsOf($, shown.file.path)
    const now = await $.clock.now()
    const clocked = syncClocks(was, shown.keys, now)
    const next = charge(await tell($, shown, was, clocked, now), shown.keys, usd, five, now)
    if (next !== was) await keepCosts($, next)
  } catch {
    // the next spend tries again
  }
}

// The switches /config sets, and the strings notices are written in.
export function configureProgress(options: { isWritingBack: boolean; isToasting: boolean; t: Strings }): void {
  isWritingBack = options.isWritingBack
  heldUntil = 0
  isToasting = options.isToasting
  strings = options.t
}
