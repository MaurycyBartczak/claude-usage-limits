export type LimitWindow = { kind: string; percentUsed: number; resetsAt?: string }

export type PercentSample = { at: number; percent: number }

export type TaskStatus = 'pending' | 'in_progress' | 'completed'

export type Task = { id: string; subject: string; status: TaskStatus; activeForm?: string }

export type Plan = { title: string; steps: string[] }

// `id`: the id the title names ("Task A1" → "A1"), matched against the
// session's tasks and the ledger; `status`: what those or a mark on the
// heading say, over the checkboxes
export type PlanTask = { title: string; id?: string; done: number; total: number; status?: TaskStatus }

export type PlanFile = {
  path: string
  title: string
  tasks: PlanTask[]
  mtimeMs: number
  ledgerPath?: string | null
  ledgerMtimeMs?: number
}

// What the model reported on a plan's tasks (plan_progress, a subagent
// dispatched for "Task A1"), by task id or title, for one plan file.
export type PlanMarks = { path: string; states: Record<string, TaskStatus> }

// What a plan task took: from first seen under way (`startedAt`) to done
// (`endedAt`), and the dollars and 5h-limit percent spent meanwhile.
// `lastAt`: the last spend counted to it; `isWarned`: told the person it stalled.
export type TaskCost = { startedAt: number; endedAt?: number; usd: number; five: number; lastAt?: number; isWarned?: boolean }

// The costs of one plan file's tasks, by the same keys as PlanMarks.
// `doneAt`: when the person was told the whole plan is done
export type PlanCosts = { path: string; tasks: Record<string, TaskCost>; doneAt?: number }

// What a subagent-driven plan task is at: implementing, a spec or quality
// review, fixing what one found.
export type Stage = 'implement' | 'spec' | 'quality' | 'review' | 'fix'

// The stage of each task of one plan, and how many fix rounds it took.
export type PlanStages = { path: string; tasks: Record<string, { stage: Stage; fixes: number }> }

// A subagent the main loop dispatched and that has not finished: `agentId`
// once a background one is launched; `task`, the plan task's key.
export type RunningAgent = { id: string; agentId?: string; task?: string; stage: Stage | null; label: string; startedAt: number }

// A plan shown lately, in any session, with its progress when last seen.
export type RecentPlan = { path: string; title: string; done: number; total: number; at: number }

// One day of use, summed over every session: "2026-10-19", local time.
export type DayRecord = {
  day: string
  tokens: number
  turns: number
  cost: number
  fiveMax: number | null
  weekMax: number | null
}

declare module 'claude-code' {
  interface PluginState {
    'usage-limits': {
      windows: LimitWindow[]
      burn: number[]
      fiveHour: PercentSample[]
      costUsd: number | null
      tasks: Task[]
      plan: Plan | null
      planFile: PlanFile | null
      ledgers: string[]
      marks: PlanMarks | null
      costs: PlanCosts | null
      stages: PlanStages | null
      agents: RunningAgent[]
      recent: RecentPlan[]
      noticed: LimitWindow[]
      days: DayRecord[]
      readingAt: number | null
      calib: Record<string, number>
      liveTokens: number
      calibUsd: Record<string, number>
      liveUsd: number
      liveStream: number
      liveTurn: number
    }
  }
}
