// The /zadania task pane: its command, the hooks that follow Claude's work on
// a plan, and its drawing. The state, the plan files and the progress live in
// plan-state.ts, plan-files.ts and plan-progress.ts.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { LimitWindow, PlanFile, Task } from '../types'
import { duration, elapsed, forecastPlan, usdText } from './costs'
import type { Strings } from './i18n'
import {
  applyMarks,
  findTask,
  isLedgerPath,
  ledgerPathsIn,
  ledgersIn,
  looksLikePlan,
  markKey,
  parsePlan,
  parsePlanFile,
  pathOf,
  planGuide,
  promptSafePath,
  taskStatus,
} from './plan'
import { AWAKE, afterLook, onTick } from './watch'
import type { Watch } from './watch'
import { absolutePath, keptRecent, recallMarks, shownPlan, setMark, samePath } from './plan-state'
import {
  PANE,
  MIN_PLAN_TASKS,
  isTouched,
  touch,
  allowWrite,
  loadPlanFile,
  refreshPlanFile,
  openPane,
  adoptPlanFile,
  noteLedgers,
  stringsOf,
  resetGrants,
} from './plan-files'
import { forgetAgent, dispatched, holdWriteBack, trackPlan, configureProgress } from './plan-progress'

// the state this module reads and writes, declared here as the engine's scan wants
const recent = atom({ plugin: 'usage-limits', key: 'recent' } as const, [])
const tasks = atom({ plugin: 'usage-limits', key: 'tasks' } as const, [])
const plan = atom({ plugin: 'usage-limits', key: 'plan' } as const, null)
const planFile = atom({ plugin: 'usage-limits', key: 'planFile' } as const, null)
const costs = atom({ plugin: 'usage-limits', key: 'costs' } as const, null)
const agents = atom({ plugin: 'usage-limits', key: 'agents' } as const, [])
const stages = atom({ plugin: 'usage-limits', key: 'stages' } as const, null)
const windows = atom({ plugin: 'usage-limits', key: 'windows' } as const, [])
const calibUsd = atom({ plugin: 'usage-limits', key: 'calibUsd' } as const, {})

const WATCH_MS = 3000
// the plan file's watch: slower while nothing changes, woken by any activity
let watch: Watch = AWAKE

function wake(): void {
  watch = AWAKE
}

const CLEAR_WORDS = ['wyczyść', 'wyczysc', 'clear']

const RECENT_WORDS = ['ostatnie', 'lista', 'recent', 'list']

const MARKS = { completed: '✔', in_progress: '▶', pending: '○' } as const

export function filledCells(done: number, total: number, width: number): number {
  return total > 0 ? Math.round((done / total) * width) : 0
}

// The session-start half of the pane, called from the module's one
// session.start hook: the command and the plan file's watch.
// A plan the person picked (/zadania, a recent one, the desktop menu): shown,
// its earlier reports recalled, the pane opened, and it may be written back.
// `isTyped`: the person typed the path (/zadania <file>), which also lets
// write-back change it; a pick from a list or a menu does not.
async function showPlan($: EngineInterface, t: Strings, given: string, isTyped = false): Promise<PlanFile> {
  const path = await absolutePath($, given)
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
    const tick = onTick(watch)
    watch = tick.watch
    if (!tick.isLooking) return
    void refreshPlanFile($)
      .then(async hasChanged => {
        watch = afterLook(watch, hasChanged)
        await trackPlan($)
      })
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
  configureProgress({ isWritingBack: options.isWritingBack, isToasting: options.isToasting, t })
  // what Claude read or the person chose belongs to this registration alone
  resetGrants()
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
    wake()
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
    wake()
    const input = e as unknown as { task?: unknown; status?: unknown; plan?: unknown }
    // the plan Claude names is the one it works from: shown in place of another
    // only a file Claude read or wrote itself, so this reads nothing its own tools could not
    const named = typeof input.plan === 'string' ? input.plan.trim() : ''
    if (named) {
      const before = await read($, planFile)
      if (!before || !samePath(before.path, named)) {
        const isOwn = isTouched(named) && /\.(md|markdown)$/i.test(named)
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
    wake()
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
    wake()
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
    wake()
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
    wake()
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
            // the watch writes it once it settles
            wake()
            holdWriteBack(await $.clock.now())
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
