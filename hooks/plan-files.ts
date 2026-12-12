// Plan files and their SDD ledgers: found, loaded, adopted from what Claude
// touches, and which of them write-back may change.
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { PlanFile } from '../types'
import type { Strings } from './i18n'
import {
  applyLedger,
  isLedgerOf,
  isWorkspaceOf,
  ledgerBases,
  ledgerPlan,
  looksLikePlan,
  parseLedger,
  parsePlanFile,
  planCandidates,
  planSlug,
} from './plan'
import { absolutePath, MAX_LEDGERS, recallMarks, isUnderWay, samePath, sessionDirs } from './plan-state'

// the state this module reads and writes, declared here as the engine's scan wants
const planFile = atom({ plugin: 'usage-limits', key: 'planFile' } as const, null)
const ledgers = atom({ plugin: 'usage-limits', key: 'ledgers' } as const, [])

export const PANE = 'zadania'

export const MIN_PLAN_TASKS = 2

// Markdown files Claude itself read or wrote this session, through its own
// tools and their permission rules: the only ones plan_progress may switch to.
export const MAX_TOUCHED = 50

let touched: string[] = []

export function isTouched(path: string): boolean {
  return touched.some(one => samePath(one, path))
}

export function touch(path: string): void {
  touched = [...touched.filter(one => !samePath(one, path)), path].slice(-MAX_TOUCHED)
}

// plan files the person loaded (/zadania), Claude wrote or edited, or plan
// mode approved: the ones write-back may change, with those inside the
// session's own folders; never one Claude only read elsewhere
let writable: string[] = []

export function allowWrite(path: string): void {
  writable = [...writable.filter(one => !samePath(one, path)), path].slice(-MAX_TOUCHED)
}

export async function mayWrite($: EngineInterface, path: string): Promise<boolean> {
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

export async function isPlansLedger($: EngineInterface, ledgerPath: string, planPath: string): Promise<boolean> {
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
export async function findLedger($: EngineInterface, planPath: string): Promise<string | null> {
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

export async function mtimeOf($: EngineInterface, path: string | null): Promise<number> {
  if (!path) return 0
  try {
    return (await $.fs.stat(path)).mtimeMs
  } catch {
    return 0
  }
}

// `knownLedger`: a ledger already found for this plan, kept while it exists.
export async function loadPlanFile($: EngineInterface, path: string, knownLedger?: string | null): Promise<PlanFile> {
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
// Whether it read the plan again.
export async function refreshPlanFile($: EngineInterface): Promise<boolean> {
  const loaded = await read($, planFile)
  if (!loaded) return false
  try {
    const { mtimeMs } = await $.fs.stat(loaded.path)
    const ledgerPath = loaded.ledgerPath ? loaded.ledgerPath : await findLedger($, loaded.path)
    const ledgerMtimeMs = await mtimeOf($, ledgerPath)
    if (mtimeMs !== loaded.mtimeMs || ledgerPath !== (loaded.ledgerPath ?? null) || ledgerMtimeMs !== (loaded.ledgerMtimeMs ?? 0)) {
      const fresh = await loadPlanFile($, loaded.path, ledgerPath)
      await update($, planFile, () => fresh, { lasts: 'transcript' })
      return true
    }
  } catch {
    // the file moved or is mid-write: keep what is shown, try next tick
  }
  return false
}

export async function openPane($: EngineInterface, t: Strings): Promise<boolean> {
  const isOpen = (await $.ui.panes()).some(p => p.id === PANE)
  if (isOpen) return true
  return (await $.ui.open({ id: PANE, title: t.tasks.paneTitle })).isPlaced
}

// written/read: a file Claude touched; ledger: the plan a ledger names (held
// to the same test of looking like a plan); approved: plan mode's own file
export type Adoption = 'written' | 'read' | 'ledger' | 'approved'

// A markdown file Claude wrote, edited or read becomes the shown plan when it
// looks like one (tasks whose progress can be followed). One it only read
// does not push aside another plan still under way unless named as a plan.
export async function adoptPlanFile($: EngineInterface, t: Strings, given: string, how: Adoption, knownLedger?: string): Promise<void> {
  const path = await absolutePath($, given)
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
export async function adoptLedger($: EngineInterface, t: Strings, ledgerPath: string): Promise<void> {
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
export async function noteLedgers($: EngineInterface, t: Strings, found: string[], isNamedByClaude: boolean): Promise<void> {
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
export function stringsOf(value: unknown, out: string[] = [], depth = 0): string[] {
  if (typeof value === 'string') out.push(value)
  else if (depth < 6 && value && typeof value === 'object') {
    for (const inner of Object.values(value as Record<string, unknown>)) stringsOf(inner, out, depth + 1)
  }
  return out
}

// What Claude read and the person chose belongs to one registration alone.
export function resetGrants(): void {
  touched = []
  writable = []
}
