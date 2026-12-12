import type { PlanStages, RunningAgent, Stage } from '../types'

// What a subagent dispatched for a plan task does, by its description and
// type: subagent-driven-development sends an implementer, a spec reviewer, a
// code quality reviewer, and an implementer again to fix what they found.
const STAGES: Array<[Stage, RegExp]> = [
  ['fix', /\b(fix(es|ing)?|address(es|ing)? (review|findings|issues)|napraw\w*|popraw\w*|poprawk\w*)\b/iu],
  ['spec', /\bspec(ification)?\b.*\b(review|compliance|check)|\bzgodno\w*|spec[- ]review/iu],
  ['quality', /\b(code[- ]?)?quality\b|code[- ]review|\breviewer\b|jako[sś]ci/iu],
  ['review', /\breview\w*|przegl[aą]d\w*|weryfik\w*|verif\w*/iu],
  ['implement', /\bimplement\w*|zaimplementuj\w*|wdro\w*|\bbuild\b|\bwrite\b|napisz\w*|\bdo\b task|wykonaj\w*/iu],
]

export function stageOf(description: string, subagentType?: string): Stage | null {
  const text = `${subagentType ?? ''} ${description}`
  for (const [stage, pattern] of STAGES) {
    if (pattern.test(text)) return stage
  }
  return null
}

// A plan task's stage after one more dispatch: a fix counts a round.
export function nextStages(stages: PlanStages, key: string, stage: Stage): PlanStages {
  const was = stages.tasks[key] ?? { stage, fixes: 0 }
  return {
    ...stages,
    tasks: { ...stages.tasks, [key]: { stage, fixes: was.fixes + (stage === 'fix' ? 1 : 0) } },
  }
}

// Running agents older than this are dropped: a lost completion never pins one.
export const AGENT_TTL_MS = 3 * 60 * 60_000

export function liveAgents(agents: RunningAgent[], now: number): RunningAgent[] {
  return agents.filter(agent => now - agent.startedAt < AGENT_TTL_MS)
}
