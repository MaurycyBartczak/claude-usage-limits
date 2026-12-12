import { test, expect } from 'claude-code/testing'

import { liveAgents, nextStages, stageOf } from './sdd'

test('the stage a subagent stands for, from its description and type', () => {
  expect(stageOf('Implement Task A1: Rezerwacja')).toBe('implement')
  expect(stageOf('Spec compliance review for Task A1')).toBe('spec')
  expect(stageOf('Review Task A1', 'superpowers:code-reviewer')).toBe('quality')
  expect(stageOf('Code quality review: Task B1')).toBe('quality')
  expect(stageOf('Fix review findings in Task B1')).toBe('fix')
  expect(stageOf('Napraw uwagi z przeglądu zadania B1')).toBe('fix')
  expect(stageOf('Przegląd zgodności ze specyfikacją A2')).toBe('spec')
  expect(stageOf('Zaimplementuj zadanie A2')).toBe('implement')
  expect(stageOf('Search the codebase for callers')).toBeNull()
})

test('a fix dispatch counts a round; old running agents drop out', () => {
  let stages = { path: 'p.md', tasks: {} }
  stages = nextStages(stages, 'A1', 'implement')
  stages = nextStages(stages, 'A1', 'spec')
  stages = nextStages(stages, 'A1', 'fix')
  stages = nextStages(stages, 'A1', 'spec')
  stages = nextStages(stages, 'A1', 'fix')
  expect(stages.tasks).toEqual({ A1: { stage: 'fix', fixes: 2 } })
  const agents = [
    { id: 'a', stage: null, label: 'x', startedAt: 0 },
    { id: 'b', stage: null, label: 'y', startedAt: 4 * 60 * 60_000 },
  ]
  expect(liveAgents(agents, 4 * 60 * 60_000).map(one => one.id)).toEqual(['b'])
})
