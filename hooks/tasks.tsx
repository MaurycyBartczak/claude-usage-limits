import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { LimitWindow, RecentPlan, PlanCosts, PlanFile, PlanMarks, PlanStages, PlanTask, RunningAgent, Task, TaskCost, TaskStatus } from '../types'
import { liveAgents, nextStages, stageOf } from './sdd'
import { charge, duration, elapsed, finishedBetween, forecastPlan, stalled, syncClocks, usdText } from './costs'
import type { ShownTask } from './costs'
import type { Strings } from './i18n'
import {
  applyLedger,
  applyMarks,
  findTask,
  isLedgerOf,
  isLedgerPath,
  isWorkspaceOf,
  ledgerBases,
  ledgerPathsIn,
  ledgerPlan,
  ledgersIn,
  looksLikePlan,
  markKey,
  mergeTasks,
  parseLedger,
  parsePlan,
  parsePlanFile,
  pathOf,
  planCandidates,
  planGuide,
  promptSafePath,
  planSlug,
  startedBy,
  taskStatus,
  tickTask,
} from './plan'

const PANE = 'zadania'
const WATCH_MS = 3000
const MIN_PLAN_TASKS = 2
const CLEAR_WORDS = ['wyczyść', 'wyczysc', 'clear']
const RECENT_WORDS = ['ostatnie', 'lista', 'recent', 'list']
// plans listed as shown lately, the newest first
const MAX_RECENT = 10
const recent = atom({ plugin: 'usage-limits', key: 'recent' } as const, [])

async function keptRecent($: EngineInterface): Promise<RecentPlan[]> {
  try {
    const kept = (await $.store.get('recentPlans')) as RecentPlan[] | undefined
    return Array.isArray(kept) ? kept : []
  } catch {
    return []
  }
}

// The shown plan heads the list, with its progress; written only on a change.
async function noteRecent($: EngineInterface, file: PlanFile, keys: ShownTask[]): Promise<void> {
  const done = keys.filter(one => one.status === 'completed').length
  const list = await read($, recent)
  const head = list[0]
  if (head && samePath(head.path, file.path) && head.done === done && head.total === keys.length && head.title === file.title) return
  let at = 0
  try {
    at = await $.clock.now()
  } catch {
    // no clock: the order still tells
  }
  const kept = (await keptRecent($)).filter(one => !samePath(one.path, file.path))
  const next = [{ path: file.path, title: file.title, done, total: keys.length, at }, ...kept].slice(0, MAX_RECENT)
  await update($, recent, () => next)
  try {
    await $.store.set('recentPlans', next)
  } catch {
    // the session keeps it
  }
}

const tasks = atom({ plugin: 'usage-limits', key: 'tasks' } as const, [])
const plan = atom({ plugin: 'usage-limits', key: 'plan' } as const, null)
const planFile = atom({ plugin: 'usage-limits', key: 'planFile' } as const, null)
// ledgers seen named in tool calls: SDD keeps one in the worktree it runs in
const ledgers = atom({ plugin: 'usage-limits', key: 'ledgers' } as const, [])
const MAX_LEDGERS = 20
// what the model reported on the shown plan's tasks (plan_progress, a dispatch)
const marks = atom({ plugin: 'usage-limits', key: 'marks' } as const, null)
// plans whose marks are kept across sessions, the newest last
const MAX_KEPT_PLANS = 20
// what the shown plan's tasks took (time, dollars, 5h percent)
const costs = atom({ plugin: 'usage-limits', key: 'costs' } as const, null)
// subagents under way, and the stage of each subagent-driven task
const agents = atom({ plugin: 'usage-limits', key: 'agents' } as const, [])
const stages = atom({ plugin: 'usage-limits', key: 'stages' } as const, null)
let agentSeq = 0
// the bars' figures, read for the plan's forecast
const windows = atom({ plugin: 'usage-limits', key: 'windows' } as const, [])
const calibUsd = atom({ plugin: 'usage-limits', key: 'calibUsd' } as const, {})

type KeptMarks = Array<{ path: string; states: Record<string, TaskStatus> }>

async function keptMarks($: EngineInterface): Promise<KeptMarks> {
  try {
    const kept = (await $.store.get('planMarks')) as KeptMarks | undefined
    return Array.isArray(kept) ? kept : []
  } catch {
    return []
  }
}

// A plan shown anew takes what was reported on it before, in this session or an earlier one.
async function recallMarks($: EngineInterface, path: string): Promise<void> {
  const shown = await read($, marks)
  if (shown && samePath(shown.path, path)) return
  const kept = (await keptMarks($)).find(one => samePath(one.path, path))
  await update($, marks, () => ({ path, states: kept?.states ?? {} }), { lasts: 'transcript' })
  await recallCosts($, path)
}

type KeptCosts = PlanCosts[]

async function keptCosts($: EngineInterface): Promise<KeptCosts> {
  try {
    const kept = (await $.store.get('planCosts')) as KeptCosts | undefined
    return Array.isArray(kept) ? kept : []
  } catch {
    return []
  }
}

// A plan shown anew takes what its tasks took before, in any session.
async function recallCosts($: EngineInterface, path: string): Promise<void> {
  const shown = await read($, costs)
  if (shown && samePath(shown.path, path)) return
  const kept = (await keptCosts($)).find(one => samePath(one.path, path))
  await update($, costs, () => ({ path, tasks: kept?.tasks ?? {} }), { lasts: 'transcript' })
}

async function keepCosts($: EngineInterface, next: PlanCosts): Promise<void> {
  await update($, costs, () => next, { lasts: 'transcript' })
  try {
    const kept = (await keptCosts($)).filter(one => !samePath(one.path, next.path))
    await $.store.set('planCosts', [...kept, next].slice(-MAX_KEPT_PLANS))
  } catch {
    // the session keeps it
  }
}

// The shown plan's tasks as the pane draws them: the file's, ticked by the
// session's task list and by what the model reported.
async function shownPlan($: EngineInterface): Promise<{ file: PlanFile; tasks: PlanTask[]; rest: Task[]; keys: ShownTask[] } | null> {
  const file = await read($, planFile)
  if (!file) return null
  const reported = await read($, marks)
  const states = reported && samePath(reported.path, file.path) ? reported.states : {}
  const merged = mergeTasks(file.tasks, await read($, tasks))
  const planTasks = applyMarks(merged.tasks, states)
  const keys = planTasks.map((task, i) => ({ key: markKey(file.tasks, i), status: taskStatus(task) }))
  return { file, tasks: planTasks, rest: merged.rest, keys }
}

// Whether the shown plan has tasks not done, by everything that ticks them
// (checkboxes, its ledger, the session's tasks, what the model reported).
async function isUnderWay($: EngineInterface): Promise<boolean> {
  const shown = await shownPlan($)
  return !!shown && shown.keys.some(one => one.status !== 'completed')
}

// The shown plan's costs, started when a plan is shown that has none.
async function costsOf($: EngineInterface, path: string): Promise<PlanCosts> {
  const was = await read($, costs)
  if (was && samePath(was.path, path)) return was
  await recallCosts($, path)
  return (await read($, costs)) ?? { path, tasks: {} }
}

// Markdown files Claude itself read or wrote this session, through its own
// tools and their permission rules: the only ones plan_progress may switch to.
const MAX_TOUCHED = 50
let touched: string[] = []

function touch(path: string): void {
  touched = [...touched.filter(one => !samePath(one, path)), path].slice(-MAX_TOUCHED)
}

// With /config's write-back on: a task done that the file does not show
// done yet gets its checkboxes ticked in the file (or a ✅ on its heading).
let isWritingBack = false
let isWriting = false
// plan files the person loaded (/zadania), Claude wrote or edited, or plan
// mode approved: the ones write-back may change, with those inside the
// session's own folders; never one Claude only read elsewhere
let writable: string[] = []

function allowWrite(path: string): void {
  writable = [...writable.filter(one => !samePath(one, path)), path].slice(-MAX_TOUCHED)
}

async function mayWrite($: EngineInterface, path: string): Promise<boolean> {
  const file = path.replace(/\\/g, '/').toLowerCase()
  if (!/\.(md|markdown)$/.test(file)) return false
  // a link may lead anywhere: never written through
  const stat = await $.fs.stat(path).catch(() => null)
  if (!stat || stat.kind !== 'file' || stat.isLink) return false
  if (writable.some(one => samePath(one, path))) return true
  // inside the session's folders, with no "." or ".." to step out of them
  if (/(^|\/)\.{1,2}(\/|$)/.test(file)) return false
  const original = path.replace(/\\/g, '/')
  for (const dir of await sessionDirs($)) {
    const base = dir.replace(/\\/g, '/').replace(/\/+$/, '')
    if (base.length <= 3 || !file.startsWith(`${base.toLowerCase()}/`)) continue
    // no folder between the session's and the file may be a link elsewhere
    const parts = original.slice(base.length + 1).split('/').slice(0, -1)
    let at = original.slice(0, base.length)
    let isPlain = true
    for (const part of parts) {
      at = `${at}/${part}`
      const folder = await $.fs.stat(at).catch(() => null)
      if (!folder || folder.kind !== 'dir' || folder.isLink) {
        isPlain = false
        break
      }
    }
    if (isPlain) return true
  }
  return false
}
// toasts when a task or the plan is done, and when a task stalls
let isToasting = true
let strings: Strings | null = null
const QUIET_MS = 20 * 60_000

// A notice's text as the screen may show it: titles come from the plan file,
// so no control, bidi or zero-width character, one line, capped.
const TOAST_CHARS = 200

export function toastSafe(text: string): string {
  const flat = text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > TOAST_CHARS ? `${flat.slice(0, TOAST_CHARS - 1)}…` : flat
}

function toast($: EngineInterface, text: string): void {
  try {
    void Promise.resolve($.ui.toast(toastSafe(text))).catch(() => undefined)
  } catch {
    // no surface to tell
  }
}

function costText(cost: TaskCost | undefined, now: number): string {
  if (!cost) return ''
  return [duration(elapsed(cost, now)), cost.usd >= 0.005 ? usdText(cost.usd) : ''].filter(Boolean).join(' · ')
}

async function forgetAgent($: EngineInterface, isIt: (one: RunningAgent) => boolean): Promise<void> {
  if ((await read($, agents)).some(isIt)) await update($, agents, list => list.filter(one => !isIt(one)))
}

// A background subagent's run ended (its turn.complete, raised in register).
export async function agentDone($: EngineInterface, agentId: string): Promise<void> {
  await forgetAgent($, one => one.agentId === agentId).catch(() => undefined)
}

// A subagent the main loop dispatches: the plan task it is for (named in its
// description, else the one task under way) starts, takes the stage, and
// lists the subagent under it. Null when no plan is shown.
async function dispatched($: EngineInterface, description: string, subagentType?: string): Promise<RunningAgent | null> {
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
async function tell($: EngineInterface, shown: { file: PlanFile; keys: ShownTask[] }, was: PlanCosts, next: PlanCosts, now: number): Promise<PlanCosts> {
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

async function writeBack($: EngineInterface, shown: { file: PlanFile; keys: ShownTask[] }): Promise<void> {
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
async function trackPlan($: EngineInterface): Promise<void> {
  const shown = await shownPlan($)
  if (!shown) return
  await noteRecent($, shown.file, shown.keys).catch(() => undefined)
  const was = await costsOf($, shown.file.path)
  const now = await $.clock.now()
  const synced = syncClocks(was, shown.keys, now)
  const next = await tell($, shown, was, synced, now)
  if (next !== was) await keepCosts($, next)
  await writeBack($, shown).catch(() => undefined)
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

// Records a task's state, for this session and the next ones.
async function setMark($: EngineInterface, path: string, key: string, status: TaskStatus): Promise<PlanMarks> {
  const next = await update(
    $,
    marks,
    was => ({ path, states: { ...(was && samePath(was.path, path) ? was.states : {}), [key]: status } }),
    { lasts: 'transcript' },
  )
  try {
    const kept = (await keptMarks($)).filter(one => !samePath(one.path, path))
    await $.store.set('planMarks', [...kept, { path, states: next?.states ?? {} }].slice(-MAX_KEPT_PLANS))
  } catch {
    // the session keeps it
  }
  return next ?? { path, states: { [key]: status } }
}

// The pane's values are written with lasts: 'transcript', spelled at each
// write as the engine's scan wants: they go with the conversation, so a
// resumed session shows them.

const MARKS = { completed: '✔', in_progress: '▶', pending: '○' } as const

export function filledCells(done: number, total: number, width: number): number {
  return total > 0 ? Math.round((done / total) * width) : 0
}

async function sessionDirs($: EngineInterface): Promise<string[]> {
  const dirs: string[] = []
  for (const ask of [() => $.session.cwd(), () => $.session.root()]) {
    try {
      dirs.push(await ask())
    } catch {
      // not known here
    }
  }
  return dirs
}

async function isPlansLedger($: EngineInterface, ledgerPath: string, planPath: string): Promise<boolean> {
  try {
    if (!(await $.fs.exists(ledgerPath))) return false
    return isLedgerOf(ledgerPath, await $.fs.read(ledgerPath), planPath)
  } catch {
    return false
  }
}

// The plan's ledger: one a tool call named, else <base>/<slug>/progress.md
// or a suffixed workspace of the same plan, in each folder a workspace may
// sit in (beside the plan, up its folders, up the session's: the worktree).
// A ledger whose first line names another plan is not this one's.
async function findLedger($: EngineInterface, planPath: string): Promise<string | null> {
  for (const seen of await read($, ledgers)) {
    if (await isPlansLedger($, seen, planPath)) return seen
  }
  for (const base of ledgerBases(planPath, await sessionDirs($))) {
    const exact = `${base}/${planSlug(planPath)}/progress.md`
    if (await isPlansLedger($, exact, planPath)) return exact
    let entries: { name: string; kind: string }[] = []
    try {
      entries = await $.fs.list(base)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.kind !== 'dir' || !isWorkspaceOf(entry.name, planPath)) continue
      const suffixed = `${base}/${entry.name}/progress.md`
      if (suffixed !== exact && (await isPlansLedger($, suffixed, planPath))) return suffixed
    }
  }
  return null
}

async function mtimeOf($: EngineInterface, path: string | null): Promise<number> {
  if (!path) return 0
  try {
    return (await $.fs.stat(path)).mtimeMs
  } catch {
    return 0
  }
}

// `knownLedger`: a ledger already found for this plan, kept while it exists.
async function loadPlanFile($: EngineInterface, path: string, knownLedger?: string | null): Promise<PlanFile> {
  const text = await $.fs.read(path)
  const { mtimeMs } = await $.fs.stat(path)
  const parsed = parsePlanFile(text)
  // a plan run by subagent-driven-development keeps its progress in a ledger
  const isKnownThere = knownLedger ? await $.fs.exists(knownLedger).catch(() => false) : false
  const ledgerPath = isKnownThere && knownLedger ? knownLedger : await findLedger($, path)
  let tasks = parsed.tasks
  if (ledgerPath) {
    try {
      tasks = applyLedger(tasks, parseLedger(await $.fs.read(ledgerPath)))
    } catch {
      // the checkboxes alone
    }
  }
  return { path, title: parsed.title, tasks, mtimeMs, ledgerPath, ledgerMtimeMs: await mtimeOf($, ledgerPath) }
}

// Re-reads the loaded plan file when it or its ledger changed on disk (a
// ticked step, a task marked done), or when a ledger appeared beside it.
async function refreshPlanFile($: EngineInterface): Promise<void> {
  const loaded = await read($, planFile)
  if (!loaded) return
  try {
    const { mtimeMs } = await $.fs.stat(loaded.path)
    const ledgerPath = loaded.ledgerPath ? loaded.ledgerPath : await findLedger($, loaded.path)
    const ledgerMtimeMs = await mtimeOf($, ledgerPath)
    if (mtimeMs !== loaded.mtimeMs || ledgerPath !== (loaded.ledgerPath ?? null) || ledgerMtimeMs !== (loaded.ledgerMtimeMs ?? 0)) {
      const fresh = await loadPlanFile($, loaded.path, ledgerPath)
      await update($, planFile, () => fresh, { lasts: 'transcript' })
    }
  } catch {
    // the file moved or is mid-write: keep what is shown, try next tick
  }
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()
  return norm(a) === norm(b)
}

async function openPane($: EngineInterface, t: Strings): Promise<boolean> {
  const isOpen = (await $.ui.panes()).some(p => p.id === PANE)
  if (isOpen) return true
  return (await $.ui.open({ id: PANE, title: t.tasks.paneTitle })).isPlaced
}

// written/read: a file Claude touched; ledger: the plan a ledger names (held
// to the same test of looking like a plan); approved: plan mode's own file
type Adoption = 'written' | 'read' | 'ledger' | 'approved'

// A markdown file Claude wrote, edited or read becomes the shown plan when it
// looks like one (tasks whose progress can be followed). One it only read
// does not push aside another plan still under way unless named as a plan.
async function adoptPlanFile($: EngineInterface, t: Strings, path: string, how: Adoption, knownLedger?: string): Promise<void> {
  const before = await read($, planFile)
  if (before && samePath(before.path, path)) {
    // the shown plan, edited: read it again now
    const loaded = await loadPlanFile($, path, knownLedger ?? before.ledgerPath)
    await update($, planFile, () => loaded, { lasts: 'transcript' })
    return
  }
  const text = await $.fs.read(path)
  const parsed = parsePlanFile(text)
  const isPlan = how === 'approved' ? parsed.tasks.length >= MIN_PLAN_TASKS : looksLikePlan(parsed, path)
  if (!isPlan) return
  // a file Claude only read never pushes aside a plan still under way
  if (how === 'read' && (await isUnderWay($))) return
  const loaded = await loadPlanFile($, path, knownLedger)
  await update($, planFile, () => loaded, { lasts: 'transcript' })
  await recallMarks($, path)
  await openPane($, t)
}

// A ledger Claude writes, edits, reads or appends to: the shown plan follows
// it when it is that plan's, else the plan it names is loaded, wherever the
// workspace is (a worktree far from the plan file).
async function adoptLedger($: EngineInterface, t: Strings, ledgerPath: string): Promise<void> {
  let text: string
  try {
    text = await $.fs.read(ledgerPath)
  } catch {
    return
  }
  const loaded = await read($, planFile)
  if (loaded && isLedgerOf(ledgerPath, text, loaded.path)) {
    const fresh = await loadPlanFile($, loaded.path, ledgerPath)
    await update($, planFile, () => fresh, { lasts: 'transcript' })
    return
  }
  // the plan it names is loaded only in place of none, or of a finished one
  if (await isUnderWay($)) return
  const named = ledgerPlan(text)
  if (!named || !/\.(md|markdown)$/i.test(named)) return
  for (const candidate of planCandidates(ledgerPath, named)) {
    const isThere = await $.fs.exists(candidate).catch(() => false)
    if (isThere) {
      await adoptPlanFile($, t, candidate, 'ledger', ledgerPath).catch(() => undefined)
      return
    }
  }
}

// Ledgers a tool call names: kept for findLedger, which takes one only as
// the shown plan's own. One Claude named itself (a write, an append, a path
// it passed) is followed too and may load the plan it names; one only seen in
// a tool's output (the folder sdd-workspace prints) is not.
async function noteLedgers($: EngineInterface, t: Strings, found: string[], isNamedByClaude: boolean): Promise<void> {
  if (found.length === 0) return
  const known = await read($, ledgers)
  const fresh = found.filter(path => /^([A-Za-z]:)?\//.test(path.replace(/\\/g, '/')) && !known.some(one => samePath(one, path)))
  if (fresh.length > 0) {
    await update($, ledgers, list => [...list, ...fresh].slice(-MAX_LEDGERS), { lasts: 'transcript' })
  }
  if (isNamedByClaude) {
    for (const path of found) await adoptLedger($, t, path).catch(() => undefined)
  } else if (await read($, planFile)) {
    await refreshPlanFile($)
  }
}

// Every string in a value, joined: where a path may hide in a tool's input or result.
function stringsOf(value: unknown, out: string[] = [], depth = 0): string[] {
  if (typeof value === 'string') out.push(value)
  else if (depth < 6 && value && typeof value === 'object') {
    for (const inner of Object.values(value as Record<string, unknown>)) stringsOf(inner, out, depth + 1)
  }
  return out
}

// The session-start half of the pane, called from the module's one
// session.start hook: the command and the plan file's watch.
// A plan the person picked (/zadania, a recent one, the desktop menu): shown,
// its earlier reports recalled, the pane opened, and it may be written back.
// `isTyped`: the person typed the path (/zadania <file>), which also lets
// write-back change it; a pick from a list or a menu does not.
async function showPlan($: EngineInterface, t: Strings, path: string, isTyped = false): Promise<PlanFile> {
  const loaded = await loadPlanFile($, path)
  if (isTyped) allowWrite(path)
  await update($, planFile, () => loaded, { lasts: 'transcript' })
  await recallMarks($, path)
  await openPane($, t)
  await trackPlan($).catch(() => undefined)
  return loaded
}

export async function startTasks($: EngineInterface, t: Strings): Promise<void> {
  const kept = await keptRecent($)
  if ((await read($, recent)).length === 0 && kept.length > 0) await update($, recent, () => kept)
  await $.command.register({
    name: 'zadania',
    description: t.tasks.commandDescription,
    argumentHint: t.tasks.commandHint,
  })
  $.clock.every(WATCH_MS, () => {
    void refreshPlanFile($)
      .then(() => trackPlan($))
      .catch(() => undefined)
  })
  await $.tool.register({
    name: 'plan_progress',
    description:
      "Reports progress on the plan shown in the user's /zadania task pane: a plan task started, done, or back to not started. Call it as you work through the plan, once per change of a task, not per step.",
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The plan task: its id ("A1" for "Task A1: ...", "3" for "Task 3: ...") or its title' },
        status: { type: 'string', enum: ['in_progress', 'completed', 'pending'] },
        plan: {
          type: 'string',
          description: "The plan file's absolute path. Give it: the progress then goes to that plan, which the pane shows in place of another.",
        },
      },
      required: ['task', 'status'],
    },
  })
}

// The /zadania pane: tasks Claude writes, an approved plan, a plan file.
export type TaskOptions = { isGuiding: boolean; isCosted: boolean; isWritingBack: boolean; isToasting: boolean }

export function registerTasks(
  on: On,
  t: Strings,
  options: TaskOptions = { isGuiding: true, isCosted: true, isWritingBack: false, isToasting: true },
): void {
  isWritingBack = options.isWritingBack
  // what Claude read or the person chose belongs to this registration alone
  writable = []
  touched = []
  isToasting = options.isToasting
  strings = t
  // While a plan is shown and not finished, the model is told to keep the
  // task list in step with it: the pane then follows work nobody narrates.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (!options.isGuiding) return composed
    try {
      const file = await read($, planFile)
      if (!file || file.tasks.length === 0 || file.tasks.every(task => taskStatus(task) === 'completed')) return composed
      const text = planGuide(file.path)
      return { sections: [...composed.sections, { id: 'usage-limits:plan', text, scope: 'session' as const }] }
    } catch {
      return composed
    }
  })

  // A subagent dispatched for a plan task ("Implement Task A1") starts it,
  // shows under it while it runs, and sets its stage (implementer, spec or
  // quality reviewer, a fix round).
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const entry = await dispatched($, e.description ?? '', e.subagent_type).catch(() => null)
    let ran: Awaited<ReturnType<typeof next>>
    try {
      ran = await next(e)
    } catch (error) {
      if (entry) await forgetAgent($, one => one.id === entry.id).catch(() => undefined)
      throw error
    }
    if (entry) {
      try {
        const result = (ran as { result?: { status?: string; agentId?: string } }).result
        if (ran.deny === undefined && !ran.isError && result?.status === 'async_launched' && result.agentId) {
          const agentId = result.agentId
          await update($, agents, list => list.map(one => (one.id === entry.id ? { ...one, agentId } : one)))
        } else {
          await forgetAgent($, one => one.id === entry.id)
        }
      } catch {
        // the time limit drops it
      }
    }
    return ran
  })


  // The model's own report on the plan: what the pane shows over the rest.
  on('tool.call', { tool: /^mcp__usage-limits__plan_progress$/ }, async ($, e) => {
    const input = e as unknown as { task?: unknown; status?: unknown; plan?: unknown }
    // the plan Claude names is the one it works from: shown in place of another
    // only a file Claude read or wrote itself, so this reads nothing its own tools could not
    const named = typeof input.plan === 'string' ? input.plan.trim() : ''
    if (named) {
      const before = await read($, planFile)
      if (!before || !samePath(before.path, named)) {
        const isOwn = touched.some(one => samePath(one, named)) && /\.(md|markdown)$/i.test(named)
        if (isOwn) await adoptPlanFile($, t, named, 'approved').catch(() => undefined)
        const after = await read($, planFile)
        if (!after || !samePath(after.path, named)) {
          const why = isOwn ? 'it has fewer than two tasks' : 'read it with the Read tool first'
          return { result: `${promptSafePath(named)} is not shown as a plan (${why}); nothing was recorded.` }
        }
      }
    }
    const file = await read($, planFile)
    if (!file) return { result: 'No plan is shown in the task pane, so there is nothing to report on.' }
    const ref = typeof input.task === 'string' ? input.task : ''
    const status = input.status
    if (status !== 'in_progress' && status !== 'completed' && status !== 'pending') {
      return { result: 'status must be "in_progress", "completed" or "pending".' }
    }
    const at = findTask(file.tasks, ref)
    if (at === null) {
      const names = file.tasks.map(task => task.id ?? task.title).join(', ')
      return { result: `No task "${promptSafePath(ref)}" in the plan ${promptSafePath(file.path)}. Its tasks: ${names}` }
    }
    const saved = await setMark($, file.path, markKey(file.tasks, at), status)
    await trackPlan($).catch(() => undefined)
    const shown = applyMarks(file.tasks, saved.states)
    const done = shown.filter(task => taskStatus(task) === 'completed').length
    return { result: `${file.tasks[at]?.title ?? ref}: ${status}. ${done}/${shown.length} plan tasks done.` }
  }).catch(() => ({ result: 'plan_progress could not record the progress; carry on with the plan.' }))

  on('command.run', { command: 'zadania' }, async ($, e) => {
    const arg = pathOf(e.args)

    if (CLEAR_WORDS.includes(arg)) {
      await update($, planFile, () => null, { lasts: 'transcript' })
      return { text: t.tasks.cleared }
    }

    const lately = (await read($, recent)).length > 0 ? await read($, recent) : await keptRecent($)
    if (RECENT_WORDS.includes(arg)) {
      if (lately.length === 0) return { text: t.tasks.noRecent }
      const lines = lately.map((one, i) => `${i + 1}. ${one.title || one.path} — ${one.done}/${one.total}  ${one.path}`)
      return { text: `${t.tasks.recentTitle}\n${lines.join('\n')}\n${t.tasks.recentHint}` }
    }

    // "/zadania 2": the second plan of that list
    const picked = /^\d{1,2}$/.test(arg) ? lately[Number(arg) - 1]?.path : undefined
    if (/^\d{1,2}$/.test(arg) && !picked) return { text: t.tasks.noRecent }
    const target = picked ?? arg

    if (target) {
      const arg = target
      try {
        const loaded = await showPlan($, t, arg, !picked)
        const steps = loaded.tasks.reduce((n, task) => n + task.total, 0)
        return { text: t.tasks.loaded(loaded.title || arg, loaded.tasks.length, steps) }
      } catch (error) {
        return { text: t.tasks.cannotLoad(arg, error instanceof Error ? error.message : String(error)) }
      }
    }

    // a bare /zadania toggles the pane
    const isOpen = (await $.ui.panes()).some(p => p.id === PANE)
    if (isOpen) {
      await $.ui.close({ id: PANE })
      return { text: t.tasks.closed }
    }
    const isPlaced = await openPane($, t)
    return { text: isPlaced ? t.tasks.opened : t.tasks.waiting }
  })

  // The whole list, each time the main loop writes it: a subagent's
  // TodoWrite is its own list, not the session's.
  on('tool.call', { tool: 'TodoWrite' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError && e.agentId === undefined) {
      const list: Task[] = e.todos.map((todo, i) => ({
        id: String(i),
        subject: todo.content,
        status: todo.status,
        activeForm: todo.activeForm,
      }))
      await update($, tasks, () => list, { lasts: 'transcript' })
      await trackPlan($).catch(() => undefined)
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'TaskCreate' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError) {
      const created = ran.result.task
      const task: Task = { id: created.id, subject: created.subject, status: 'pending', activeForm: e.activeForm }
      await update($, tasks, list => [...list.filter(one => one.id !== task.id), task], { lasts: 'transcript' })
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'TaskUpdate' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError && ran.result.success) {
      const { taskId, status, subject, activeForm } = e
      await update($, tasks, list => {
        if (status === 'deleted') return list.filter(one => one.id !== taskId)
        // a task made before this list was kept (an older session): its subject, if given
        if (!list.some(one => one.id === taskId)) {
          return subject ? [...list, { id: taskId, subject, status: status ?? 'pending', activeForm }] : list
        }
        return list.map(one =>
          one.id === taskId
            ? {
                ...one,
                subject: subject ?? one.subject,
                activeForm: activeForm ?? one.activeForm,
                status: status ?? one.status,
              }
            : one,
        )
      }, { lasts: 'transcript' })
      await trackPlan($).catch(() => undefined)
    }
    return ran
  }).catch(($, e, next) => next(e))

  // An approved plan: its file when it has checkbox steps, else its list items
  // stand in until the model writes tasks.
  on('tool.call', { tool: 'ExitPlanMode' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && !ran.isError && ran.result.plan) {
      const parsed = parsePlan(ran.result.plan)
      await update($, plan, () => parsed, { lasts: 'transcript' })
      await update($, tasks, () => [], { lasts: 'transcript' })
      if (ran.result.filePath) {
        allowWrite(ran.result.filePath)
        try {
          await adoptPlanFile($, t, ran.result.filePath, 'approved')
        } catch {
          // the plan's text stands in
        }
      }
      await openPane($, t)
    }
    return ran
  }).catch(($, e, next) => next(e))

  // A plan file Claude writes, edits or opens loads by itself.
  on('tool.call', { tool: /^(Write|Edit|MultiEdit|Read)$/ }, async ($, e, next) => {
    const ran = await next(e)
    const path = (e as { file_path?: unknown }).file_path
    if (ran.deny === undefined && !ran.isError && typeof path === 'string' && /\.(md|markdown)$/i.test(path)) {
      touch(path)
      if (e.tool !== 'Read') allowWrite(path)
      try {
        if (!isLedgerPath(path)) await adoptPlanFile($, t, path, e.tool === 'Read' ? 'read' : 'written')
      } catch {
        // not a file we can read
      }
    }
    return ran
  }).catch(($, e, next) => next(e))

  // The SDD ledger lives in the worktree a plan runs in, not beside the plan:
  // find it where Claude names it (sdd-workspace's output, a write to it).
  on('tool.call', { tool: /^(Bash|PowerShell|Write|Edit|MultiEdit|Read)$/ }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined) {
      const ledgersOf = (text: string) => (/sdd[\\/]/.test(text) ? [...new Set([...ledgersIn(text), ...ledgerPathsIn(text)])] : [])
      await noteLedgers($, t, ledgersOf(stringsOf(e).join('\n')), true)
      await noteLedgers($, t, ledgersOf(stringsOf((ran as { result?: unknown }).result).join('\n')), false)
    }
    return ran
  }).catch(($, e, next) => next(e))

  // Desktop: right-click a plan file's path in the transcript to show it here.
  on('ui.render', { component: 'ContextMenu' }, async ($, e, next) => {
    const raw = (e.props.selection?.text ?? e.props.link?.text ?? e.props.link?.href ?? '').trim().replace(/^file:\/\/\/?/, '')
    // decoded first, then the value used is the one checked: one line, no
    // control or format character, no "..", a markdown file
    let picked = ''
    try {
      picked = decodeURI(raw)
    } catch {
      return next(e)
    }
    const isPath =
      /^[^\p{Cc}\p{Cf}\u2028\u2029]{1,400}\.(md|markdown)$/iu.test(picked) && !/(^|[\\/])\.\.([\\/]|$)/.test(picked)
    const path = isPath ? picked : ''
    if (!path || !(await $.fs.exists(path).catch(() => false))) return next(e)
    const text = await $.fs.read(path).catch(() => '')
    if (!looksLikePlan(parsePlanFile(text), path) && parsePlanFile(text).tasks.length < MIN_PLAN_TASKS) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const load = () => showPlan($, t, path)
    return (
      <Box flexDirection="column">
        <Button key="load-plan" onPress={() => load().catch(() => undefined)}>
          {t.tasks.loadInPane} <Text dimColor>/zadania</Text>
        </Button>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const current = await read($, plan)
    // the session's tasks tick the plan's; the ones it has no task for stay below
    const shown = await shownPlan($)
    const file = shown?.file ?? null
    const planTasks = shown?.tasks ?? []
    const list = shown ? shown.rest : await read($, tasks)
    const spent = await read($, costs)
    const isTaken = options.isCosted && file && spent && samePath(spent.path, file.path) && Object.keys(spent.tasks).length > 0
    const taken = isTaken ? spent : null
    const now = taken ? await $.clock.now() : 0
    const fiveWindow = (await read($, windows)).find((w: LimitWindow) => w.kind === 'five_hour')
    const ahead =
      taken && shown
        ? forecastPlan(taken, shown.keys, now, fiveWindow?.percentUsed ?? null, (await read($, calibUsd)).five_hour)
        : null
    // the subagents under each task, and the stage it is at
    const running = await read($, agents)
    const staged = await read($, stages)
    const stagesOf = file && staged && samePath(staged.path, file.path) ? staged.tasks : {}
    const agentNow = running.length > 0 ? (taken ? now : await $.clock.now()) : 0
    const workLine = (i: number) => {
      const key = shown?.keys[i]?.key ?? ''
      const status = shown?.keys[i]?.status
      const stage = stagesOf[key]
      const mine = running.filter(one => one.task === key && agentNow - one.startedAt < 3 * 60 * 60_000)
      if (mine.length === 0 && (status !== 'in_progress' || !stage)) return ''
      const parts: string[] = []
      if (mine.length > 0) {
        for (const one of mine) {
          const what = one.stage ? t.tasks.stages[one.stage] : one.label
          parts.push(one.stage ? `${what} (${one.label}, ${duration(agentNow - one.startedAt)})` : `${what} (${duration(agentNow - one.startedAt)})`)
        }
      } else if (stage) {
        parts.push(t.tasks.stages[stage.stage])
      }
      if (stage && stage.fixes > 0) parts.push(t.tasks.fixRounds(stage.fixes))
      return `   ↳ ${parts.join(' · ')}`
    }
    // "12 min · $0.84" for a task started, measured while it ran
    const costLine = (i: number) => {
      const cost = taken && shown ? taken.tasks[shown.keys[i]?.key ?? ''] : undefined
      if (!cost) return ''
      const parts = [duration(elapsed(cost, now))]
      if (cost.usd >= 0.005) parts.push(usdText(cost.usd))
      return ` ${parts.join(' · ')}`
    }
    const stepsDone = planTasks.reduce((n, task) => n + task.done, 0)
    const stepsTotal = planTasks.reduce((n, task) => n + task.total, 0)
    const width = Math.max(e.props.bodyColumns, 20)
    const barWidth = Math.max(Math.min(width - 22, 30), 6)

    const progress = (done: number, total: number, label: string) => {
      const filled = filledCells(done, total, barWidth)
      return (
        <Text>
          <Text color="success">{'━'.repeat(filled)}</Text>
          <Text dimColor>{'─'.repeat(barWidth - filled)}</Text>
          <Text>{` ${done}/${total}${label ? ` ${label}` : ''}`}</Text>
        </Text>
      )
    }

    const fileSection = file ? (
      <Box key="file" flexDirection="column">
        <Text weight="bold" wrap="truncate-end">
          {file.title || file.path}
        </Text>
        {progress(planTasks.filter(task => taskStatus(task) === 'completed').length, planTasks.length, t.tasks.tasksDone)}
        {stepsTotal > 0 ? <Text dimColor>{t.tasks.steps(stepsDone, stepsTotal)}</Text> : null}
        {ahead ? (
          <Text dimColor wrap="wrap">
            {t.tasks.forecast(
              ahead.remaining,
              duration(ahead.ms),
              usdText(ahead.usd),
              ahead.five === null ? null : Math.max(Math.round(ahead.five), 1),
            )}
          </Text>
        ) : null}
        {ahead && ahead.fits === false ? (
          <Text color="warning" wrap="wrap">
            {t.tasks.overLimit(Math.max(Math.round(100 - (fiveWindow?.percentUsed ?? 0)), 0))}
          </Text>
        ) : null}
        {planTasks.map((task, i) => {
          const status = taskStatus(task)
          const work = workLine(i)
          const key = shown?.keys[i]?.key ?? ''
          // the mark, pressed: not started → under way → done → not started
          const cycle = async () => {
            if (!file || !key) return
            const next = status === 'pending' ? 'in_progress' : status === 'in_progress' ? 'completed' : 'pending'
            await setMark($, file.path, key, next)
            await trackPlan($).catch(() => undefined)
          }
          // →: asks Claude, in the prompt, to carry on from this task
          const carryOn = () =>
            file ? $.prompt.fill({ text: t.tasks.carryOn(promptSafePath(file.path), promptSafePath(key).slice(0, 80)), mode: 'insert' }) : undefined
          return (
            <Box key={`file-${i}`} flexDirection="column">
            <Box key="row" flexDirection="row">
              <Box flexGrow={1} flexShrink={1}>
                <Button key={`tick-${i}`} plain onPress={() => cycle().catch(() => undefined)}>
                  {status === 'completed' ? (
                    <Text color="success" wrap="truncate-end">
                      {MARKS.completed} <Text dimColor strikethrough>{task.title}</Text>
                    </Text>
                  ) : status === 'in_progress' ? (
                    <Text color="claude" weight="bold" wrap="truncate-end">
                      {MARKS.in_progress} {task.title}
                    </Text>
                  ) : (
                    <Text wrap="truncate-end">
                      <Text dimColor>{MARKS.pending}</Text> {task.title}
                    </Text>
                  )}
                </Button>
              </Box>
              {costLine(i) ? <Text dimColor>{costLine(i)}</Text> : null}
              {task.total > 0 ? <Text dimColor>{` ${task.done}/${task.total}`}</Text> : null}
              {status !== 'completed' ? (
                <Button key={`go-${i}`} plain dimColor label=" →" onPress={() => void carryOn()} />
              ) : null}
            </Box>
            {work ? (
              <Text key="work" dimColor wrap="truncate-end">
                {work}
              </Text>
            ) : null}
            </Box>
          )
        })}
      </Box>
    ) : null

    const done = list.filter(task => task.status === 'completed').length
    const tasksSection =
      list.length > 0 ? (
        <Box key="tasks" flexDirection="column" marginTop={file ? 1 : 0}>
          {file ? (
            <Text weight="bold">{t.tasks.current}</Text>
          ) : current?.title ? (
            <Text weight="bold">{current.title}</Text>
          ) : null}
          {progress(done, list.length, '')}
          {list.map(task => (
            <Box key={`task-${task.id}`}>
              {task.status === 'completed' ? (
                <Text color="success">
                  {MARKS.completed} <Text dimColor strikethrough>{task.subject}</Text>
                </Text>
              ) : task.status === 'in_progress' ? (
                <Text color="claude" weight="bold">
                  {MARKS.in_progress} {task.activeForm || task.subject}
                </Text>
              ) : (
                <Text>
                  <Text dimColor>{MARKS.pending}</Text> {task.subject}
                </Text>
              )}
            </Box>
          ))}
        </Box>
      ) : null

    const planSection =
      !file && list.length === 0 && current && current.steps.length > 0 ? (
        <Box key="plan" flexDirection="column">
          <Text weight="bold">{current.title || 'Plan'}</Text>
          {current.steps.map((step, i) => (
            <Text key={`step-${i}`}>
              <Text dimColor>{`${String(i + 1).padStart(2)}. `}</Text>
              {step}
            </Text>
          ))}
        </Box>
      ) : null

    // other plans shown lately: a press shows one
    const others = (await read($, recent)).filter(one => !file || !samePath(one.path, file.path)).slice(0, 5)
    const recentSection =
      others.length > 0 ? (
        <Box key="recent" flexDirection="column" marginTop={1}>
          <Text weight="bold">{t.tasks.otherPlans}</Text>
          {others.map((one, i) => (
            <Button key={`recent-${i}`} plain dimColor onPress={() => showPlan($, t, one.path).then(() => undefined, () => undefined)}>
              <Text wrap="truncate-end">{`${one.title || one.path.split(/[\\/]/).pop() || one.path}  ${one.done}/${one.total}`}</Text>
            </Button>
          ))}
        </Box>
      ) : null

    if (!fileSection && !tasksSection && !planSection) {
      return (
        <Box flexDirection="column">
          {t.tasks.empty.map((line, i) => (
            <Text key={`empty-${i}`} dimColor>
              {line}
            </Text>
          ))}
          {recentSection}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        {fileSection}
        {tasksSection}
        {planSection}
        {recentSection}
      </Box>
    )
  })
}
