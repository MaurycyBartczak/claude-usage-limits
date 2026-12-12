// The /zadania pane's state: the shown plan, what was reported on its tasks
// and what they took, kept per plan across sessions, and the recent plans.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { RecentPlan, PlanCosts, PlanFile, PlanMarks, PlanTask, Task, TaskStatus } from '../types'
import type { ShownTask } from './costs'
import { applyMarks, isAbsolute, joinPath, markKey, mergeTasks, taskStatus } from './plan'

// plans listed as shown lately, the newest first
export const MAX_RECENT = 10

export const recent = atom({ plugin: 'usage-limits', key: 'recent' } as const, [])

export async function keptRecent($: EngineInterface): Promise<RecentPlan[]> {
  try {
    const kept = (await $.store.get('recentPlans')) as RecentPlan[] | undefined
    // a relative path, as older versions kept, means nothing from another folder
    return Array.isArray(kept) ? kept.filter(one => isAbsolute(one.path)) : []
  } catch {
    return []
  }
}

// The shown plan heads the list, with its progress; written only on a change.
export async function noteRecent($: EngineInterface, file: PlanFile, keys: ShownTask[]): Promise<void> {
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

export const tasks = atom({ plugin: 'usage-limits', key: 'tasks' } as const, [])

export const planFile = atom({ plugin: 'usage-limits', key: 'planFile' } as const, null)

// ledgers seen named in tool calls: SDD keeps one in the worktree it runs in

export const MAX_LEDGERS = 20

// what the model reported on the shown plan's tasks (plan_progress, a dispatch)
export const marks = atom({ plugin: 'usage-limits', key: 'marks' } as const, null)

// plans whose marks are kept across sessions, the newest last
export const MAX_KEPT_PLANS = 20

// what the shown plan's tasks took (time, dollars, 5h percent)
export const costs = atom({ plugin: 'usage-limits', key: 'costs' } as const, null)

// subagents under way, and the stage of each subagent-driven task

// the bars' figures, read for the plan's forecast

export type KeptMarks = Array<{ path: string; states: Record<string, TaskStatus> }>

export async function keptMarks($: EngineInterface): Promise<KeptMarks> {
  try {
    const kept = (await $.store.get('planMarks')) as KeptMarks | undefined
    return Array.isArray(kept) ? kept : []
  } catch {
    return []
  }
}

// A plan shown anew takes what was reported on it before, in this session or an earlier one.
export async function recallMarks($: EngineInterface, path: string): Promise<void> {
  const shown = await read($, marks)
  if (shown && samePath(shown.path, path)) return
  const kept = (await keptMarks($)).find(one => samePath(one.path, path))
  await update($, marks, () => ({ path, states: kept?.states ?? {} }), { lasts: 'transcript' })
  await recallCosts($, path)
}

export type KeptCosts = PlanCosts[]

export async function keptCosts($: EngineInterface): Promise<KeptCosts> {
  try {
    const kept = (await $.store.get('planCosts')) as KeptCosts | undefined
    return Array.isArray(kept) ? kept : []
  } catch {
    return []
  }
}

// A plan shown anew takes what its tasks took before, in any session.
export async function recallCosts($: EngineInterface, path: string): Promise<void> {
  const shown = await read($, costs)
  if (shown && samePath(shown.path, path)) return
  const kept = (await keptCosts($)).find(one => samePath(one.path, path))
  await update($, costs, () => ({ path, tasks: kept?.tasks ?? {} }), { lasts: 'transcript' })
}

export async function keepCosts($: EngineInterface, next: PlanCosts): Promise<void> {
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
export async function shownPlan($: EngineInterface): Promise<{ file: PlanFile; tasks: PlanTask[]; rest: Task[]; keys: ShownTask[] } | null> {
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
export async function isUnderWay($: EngineInterface): Promise<boolean> {
  const shown = await shownPlan($)
  return !!shown && shown.keys.some(one => one.status !== 'completed')
}

// The shown plan's costs, started when a plan is shown that has none.
export async function costsOf($: EngineInterface, path: string): Promise<PlanCosts> {
  const was = await read($, costs)
  if (was && samePath(was.path, path)) return was
  await recallCosts($, path)
  return (await read($, costs)) ?? { path, tasks: {} }
}

// Records a task's state, for this session and the next ones.
export async function setMark($: EngineInterface, path: string, key: string, status: TaskStatus): Promise<PlanMarks> {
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

export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()
  return norm(a) === norm(b)
}

export async function sessionDirs($: EngineInterface): Promise<string[]> {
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

// The path a plan is known by, whatever folder the session is in later: a
// shell cd moves what a relative one means. Taken from the folder the session
// is in, else from the project's root.
export async function absolutePath($: EngineInterface, path: string): Promise<string> {
  if (isAbsolute(path) || path.startsWith('~')) return path
  const candidates = (await sessionDirs($)).map(dir => joinPath(dir, path))
  for (const candidate of candidates) {
    if (await $.fs.exists(candidate).catch(() => false)) return candidate
  }
  return candidates[0] ?? path
}
