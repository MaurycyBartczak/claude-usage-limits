import { test, expect } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

const PANE_PROPS = {
  title: 'Zadania',
  isFocused: false,
  bodyColumns: 70,
  placement: 'dock',
  scroll: { bodyRows: 30, offset: 0 },
  view: {},
} as never

const PLAN = `# Plan testowy — sklep

### Task A1: Rezerwacja numeru
- [ ] **Krok 1:** test
- [ ] **Krok 2:** kod

### Task B1: Filtr widocznych
- [ ] **Krok 1:** test

### Task O1: Odbiór
1. scenariusz
`

const PLAN_PATH = 'C:/repos/docs/plans/plugin.md'
const LEDGER_PATH = 'D:/wt/plugin/api/.superpowers/sdd/plugin/progress.md'

// Files on a fake disk, the engine's tools as core answers them, and panes.
function engine(on: On, files: Record<string, string>, links: string[] = [], dirs: { cwd: string; root?: string } = { cwd: 'C:/elsewhere' }) {
  const panes: string[] = []
  // a relative path is read from the folder the session is in at that moment
  const norm = (p: string) => {
    const path = p.replace(/\\/g, '/')
    return /^([A-Za-z]:)?\//.test(path) ? path : `${dirs.cwd.replace(/\\/g, '/')}/${path}`
  }
  let id = 0
  on('fs.read', (_$, e) => {
    const text = files[norm((e as { path: string }).path)]
    if (text === undefined) throw new Error('ENOENT')
    return { value: text } as never
  })
  on('fs.exists', (_$, e) => ({ value: norm((e as { path: string }).path) in files }) as never)
  // a folder is any path a file sits under; `links` are links to elsewhere
  on('fs.stat', (_$, e) => {
    const path = norm((e as { path: string }).path)
    const isDir = !(path in files) && Object.keys(files).some(one => one.startsWith(`${path}/`))
    return { value: { kind: isDir ? 'dir' : 'file', size: 1, mtimeMs: 1, isLink: links.includes(path) } } as never
  })
  on('fs.write', (_$, e) => {
    files[norm(e.path)] = e.text
    return { value: undefined } as never
  })
  on('session.cwd', () => ({ value: dirs.cwd }) as never)
  if (dirs.root) on('session.root', () => ({ value: dirs.root }) as never)
  const store = new Map<string, unknown>()
  on('store.get', (_$, e) => ({ value: store.get(e.key) }) as never)
  on('store.set', (_$, e) => {
    store.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined } as never
  })
  on('tool.call', (_$, e) => {
    if (e.tool === 'TaskCreate') return { result: { task: { id: String(++id), subject: e.subject } } } as never
    if (e.tool === 'TaskUpdate') return { result: { success: true, taskId: e.taskId, updatedFields: [] } } as never
    if (e.tool === 'Agent') return { result: (e as unknown as { resultIs?: unknown }).resultIs ?? { status: 'completed' } } as never
    if (e.tool === 'Bash') return { result: { stdout: (e as unknown as { stdoutIs: string }).stdoutIs ?? '', stderr: '' } } as never
    return { result: {} } as never
  })
  on('ui.panes', () => ({ value: panes.map(one => ({ id: one, title: 'Zadania', isShown: true, isFocused: false })) }) as never)
  on('ui.open', (_$, e) => {
    if (!panes.includes(e.id)) panes.push(e.id)
    return { value: { isPlaced: true } } as never
  })
  return { panes }
}

async function mountPane($: Engine) {
  return $.ui.mount({ plugin: 'usage-limits', surface: 'terminal', component: 'Pane', requestId: 'zadania', props: PANE_PROPS })
}

test('the session task list ticks the plan; only tasks the plan lacks are listed apart', async ($, on) => {
  engine(on, { [PLAN_PATH]: PLAN })
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)

  await $.tool.call({ tool: 'TaskCreate', subject: 'Task A1: Rezerwacja numeru', description: '' } as never)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Filtr widocznych', description: '' } as never)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Sprawdzić logi', description: '' } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'completed' } as never)
  await $.tool.call({ tool: 'TaskUpdate', taskId: '2', status: 'in_progress' } as never)

  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /1\/3 zadań/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✔ Task A1: Rezerwacja numeru/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▶ Task B1: Filtr widocznych/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /○ Task O1: Odbiór/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Bieżące zadania/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /○ Sprawdzić logi/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Filtr widocznych$/ })).toBeDefined()
  await ui.unmount()
})

test("a subagent's TodoWrite does not replace the session's list", async ($, on) => {
  engine(on, {})
  await $.tool.call({
    tool: 'TodoWrite',
    todos: [{ content: 'Główne zadanie', status: 'in_progress', activeForm: 'Robię główne' }],
  } as never)
  await $.tool.call({
    tool: 'TodoWrite',
    agentId: 'agent-1',
    todos: [{ content: 'Krok implementera', status: 'pending', activeForm: 'Krok' }],
  } as never)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /▶ Robię główne/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Krok implementera/ })).toBeUndefined()
  await ui.unmount()
})

test('a ledger in the worktree, named by sdd-workspace, marks the plan', async ($, on) => {
  const files: Record<string, string> = {
    [PLAN_PATH]: PLAN,
    [LEDGER_PATH]: `# SDD ledger — plan: ${PLAN_PATH}\nTask A1: complete (commits a..b, review clean)\nTask B1: BASE b\n`,
  }
  engine(on, files)
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  const before = await mountPane($)
  expect(await before.find({ type: 'Text', text: /0\/3 zadań/ })).toBeDefined()
  await before.unmount()

  // Git Bash spells the folder /d/wt/...
  await $.tool.call({
    tool: 'Bash',
    command: 'bash scripts/sdd-workspace C:/repos/docs/plans/plugin.md',
    stdoutIs: '/d/wt/plugin/api/.superpowers/sdd/plugin\n',
  } as never)

  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /1\/3 zadań/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✔ Task A1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▶ Task B1/ })).toBeDefined()
  await ui.unmount()
})

test('with no plan shown, a ledger seen at work loads the plan it names', async ($, on) => {
  const files: Record<string, string> = {
    [PLAN_PATH]: PLAN,
    [LEDGER_PATH]: `# SDD ledger — plan: ${PLAN_PATH}\nTask A1: complete\n`,
  }
  const { panes } = engine(on, files)
  await $.tool.call({ tool: 'Read', file_path: LEDGER_PATH } as never)
  expect(panes).toEqual(['zadania'])
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /Plan testowy — sklep/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✔ Task A1/ })).toBeDefined()
  await ui.unmount()
})

test('reading another markdown file does not push aside a plan under way', async ($, on) => {
  const files: Record<string, string> = {
    [PLAN_PATH]: PLAN,
    'C:/repos/CHANGELOG.md': '# Zmiany\n## Wersja 2\n- [x] a\n## Wersja 1\n- [x] b\n',
  }
  engine(on, files)
  await $.tool.call({ tool: 'Read', file_path: PLAN_PATH } as never)
  await $.tool.call({ tool: 'Read', file_path: 'C:/repos/CHANGELOG.md' } as never)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /Plan testowy — sklep/ })).toBeDefined()
  await ui.unmount()
})

test('while a plan is shown, Claude is told to keep its tasks; not once it is done or switched off', async ($, on) => {
  const files: Record<string, string> = { [PLAN_PATH]: PLAN }
  engine(on, files)
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' }] }) as never)
  const compose = async () => (await $.prompt.compose({
      model: 'claude-opus-5-5',
      promptModel: 'claude-opus-5-5',
      surfaces: ['terminal'],
      tools: ['Read', 'Write', 'Bash'],
      outputStyle: null,
      traits: [],
    } as never)).sections

  expect((await compose()).map(section => section.id)).toEqual(['intro'])

  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  const sections = await compose()
  const guide = sections.find(section => section.id === 'usage-limits:plan')
  expect(guide?.scope).toBe('session')
  expect(guide?.text).toContain(PLAN_PATH)
  expect(guide?.text).toContain('mcp__usage-limits__plan_progress')
  expect(guide?.text).toContain('"A1" for "Task A1: …"')
  // nothing the plan file says reaches the system prompt
  expect(guide?.text).not.toContain('Odbiór')
  expect(guide?.text).not.toContain('Plan testowy')

  files[PLAN_PATH] = PLAN.replace(/- \[ \]/g, '- [x]').replace('1. scenariusz', '- [x] scenariusz')
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  expect((await compose()).map(section => section.id)).toEqual(['intro'])
})

test('a subagent dispatched for a plan task starts it, with nobody writing tasks', async ($, on) => {
  engine(on, { [PLAN_PATH]: PLAN })
  on('tool.call', { tool: 'Agent' }, () => ({ result: { status: 'completed', content: [] } }) as never)
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  await $.tool.call({ tool: 'Agent', description: 'Implement Task B1', prompt: 'Task A1 is done; now B1' } as never)
  // a subagent's own dispatch does not count
  await $.tool.call({ tool: 'Agent', agentId: 'agent-1', description: 'Task O1 helper', prompt: '' } as never)

  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /○ Task A1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▶ Task B1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /○ Task O1/ })).toBeDefined()
  await ui.unmount()
})

test('Claude reports progress through plan_progress, with no task tools; it is kept for the next session', async ($, on) => {
  const OTHER = 'C:/repos/docs/plans/inny.md'
  engine(on, { [PLAN_PATH]: PLAN, [OTHER]: '# Inny\n## Task 1\n- [ ] a\n## Task 2\n- [ ] b\n' })
  const report = async (task: string, status: string) =>
    String((await $.tool.call({ tool: 'mcp__usage-limits__plan_progress', task, status } as never)).result)

  expect(await report('A1', 'completed')).toContain('No plan is shown')
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)

  expect(await report('A1', 'completed')).toContain('1/3 plan tasks done')
  expect(await report('Task B1', 'in_progress')).toContain('in_progress')
  expect(await report('Odbiór', 'completed')).toContain('2/3 plan tasks done')
  expect(await report('Z99', 'completed')).toContain('Its tasks: A1, B1, O1')

  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /2\/3 zadań/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✔ Task A1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▶ Task B1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /✔ Task O1/ })).toBeDefined()
  await ui.unmount()

  // another plan shown in between: coming back, the reports come from the store
  await $.command.run({ command: 'zadania', args: OTHER, origin: 'user', presentation: {} } as never)
  const other = await mountPane($)
  expect(await other.find({ type: 'Text', text: /0\/2 zadań/ })).toBeDefined()
  await other.unmount()
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  const again = await mountPane($)
  expect(await again.find({ type: 'Text', text: /2\/3 zadań/ })).toBeDefined()
  await again.unmount()
})

test('a plan under way stays: a markdown file read, or a ledger naming another plan, does not replace it', async ($, on) => {
  const files: Record<string, string> = {
    [PLAN_PATH]: PLAN,
    'C:/repos/plans/obcy-plan.md': '# Obcy\n## Task 1\n- [ ] a\n## Task 2\n- [ ] b\n',
    'D:/wt/x/.superpowers/sdd/obcy-plan/progress.md': '# SDD ledger — plan: C:/repos/plans/obcy-plan.md\nTask 1: complete\n',
  }
  engine(on, files)
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  await $.tool.call({ tool: 'Read', file_path: 'C:/repos/plans/obcy-plan.md' } as never)
  await $.tool.call({ tool: 'Read', file_path: 'D:/wt/x/.superpowers/sdd/obcy-plan/progress.md' } as never)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /Plan testowy — sklep/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Obcy/ })).toBeUndefined()
  await ui.unmount()
})

test('each plan task shows its time and cost, and the rest of the plan is forecast against the 5h limit', async ($, on) => {
  const OTHER = 'C:/repos/docs/plans/inny.md'
  const files: Record<string, string> = { [PLAN_PATH]: PLAN }
  engine(on, files)
  let now = 1_000_000
  on('clock.now', () => ({ value: now }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  // the engine's figures as the bars take them: the session's cost, its own 5h reading
  const measure = (usd: number, percent?: number) =>
    $.session.measure({
      context: { window: 200000 } as never,
      rateLimits: percent === undefined ? [] : [{ kind: 'five_hour', percentUsed: percent }],
      cost: { usd },
      changed: percent === undefined ? ['cost'] : ['cost', 'rateLimits'],
    })
  const report = (task: string, status: string) =>
    $.tool.call({ tool: 'mcp__usage-limits__plan_progress', task, status } as never)
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  await measure(0, 40)

  await report('A1', 'in_progress')
  now += 12 * 60_000
  await measure(0.84, 43)
  await report('A1', 'completed')
  await report('B1', 'in_progress')
  now += 2 * 60_000
  await measure(1.04)
  // spent with no task under way: no task's
  await report('B1', 'pending')
  await measure(2)
  await report('B1', 'in_progress')

  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: / 12 min · \$0\.84/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: / 2 min · \$0\.20/ })).toBeDefined()
  // B1 and O1 left: 2 × 12 min less B1's 2, 2 × $0.84 less $0.20; at the
  // $0.28 a percent the bars learned ($0.84 for 3 points), ~5% of the 5h limit
  expect(await ui.find({ type: 'Text', text: /Reszta \(2\): ~22 min · ~\$1\.48 · ~5% limitu 5h/ })).toBeDefined()
  await ui.unmount()

  // kept in the store: another plan in between, then this one again
  files[OTHER] = '# Inny\n## Task 1\n- [ ] a\n## Task 2\n- [ ] b\n'
  await $.command.run({ command: 'zadania', args: OTHER, origin: 'user', presentation: {} } as never)
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  const again = await mountPane($)
  expect(await again.find({ type: 'Text', text: / 12 min · \$0\.84/ })).toBeDefined()
  await again.unmount()
})

test('a plan done by its reports gives way to the next one read; a report naming its plan goes to that plan', async ($, on) => {
  const NEXT = 'C:/repos/docs/plans/nastepny.md'
  const THIRD = 'C:/repos/docs/plans/trzeci.md'
  const same = '# Następny\n## Task A1: Inne\n- [ ] a\n## Task A2: Drugie\n- [ ] b\n'
  const UNREAD = 'C:/repos/docs/plans/nieczytany.md'
  engine(on, { [PLAN_PATH]: PLAN, [NEXT]: same, [THIRD]: same.replace('Następny', 'Trzeci'), [UNREAD]: same })
  const report = async (task: string, status: string, plan?: string) =>
    String((await $.tool.call({ tool: 'mcp__usage-limits__plan_progress', task, status, plan } as never)).result)
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  for (const id of ['A1', 'B1', 'O1']) await report(id, 'completed')

  // its checkboxes are all empty, but it is done: the next plan read takes the pane
  await $.tool.call({ tool: 'Read', file_path: NEXT } as never)
  let ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /Następny/ })).toBeDefined()
  await ui.unmount()

  // under way, it is not pushed aside by a read; a report naming another plan moves the pane
  await report('A1', 'in_progress')
  await $.tool.call({ tool: 'Read', file_path: THIRD } as never)
  expect(await report('A2', 'in_progress', THIRD)).toContain('0/2 plan tasks done')
  ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /Trzeci/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▶ Task A2: Drugie/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /○ Task A1: Inne/ })).toBeDefined()
  await ui.unmount()
  expect(await report('A1', 'completed', 'C:/nie/ma.md')).toContain('nothing was recorded')
  // a file Claude has not read itself is not opened for it
  expect(await report('A1', 'completed', UNREAD)).toContain('read it with the Read tool first')
  expect(await report('A1', 'completed', '\\\\host\\share\\plan.md')).toContain('nothing was recorded')
})

test('with write-back on, a task reported done is ticked in the plan file', { options: { planWriteBack: true } }, async ($, on) => {
  const files: Record<string, string> = { [PLAN_PATH]: PLAN }
  engine(on, files)
  on('clock.now', () => ({ value: 1 }) as never)
  const report = (task: string, status: string) =>
    $.tool.call({ tool: 'mcp__usage-limits__plan_progress', task, status } as never)
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  await report('A1', 'in_progress')
  expect(files[PLAN_PATH]).toBe(PLAN)
  await report('A1', 'completed')
  await report('O1', 'completed')
  expect(files[PLAN_PATH]).toContain('- [x] **Krok 1:** test\n- [x] **Krok 2:** kod\n\n### Task B1')
  expect(files[PLAN_PATH]).toContain('### Task B1: Filtr widocznych\n- [ ] **Krok 1:** test')
  expect(files[PLAN_PATH]).toContain('### Task O1: Odbiór ✅\n')
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /2\/3 zadań/ })).toBeDefined()
  await ui.unmount()
})

test('with write-back off (the default), the plan file is left as it is', async ($, on) => {
  const files: Record<string, string> = { [PLAN_PATH]: PLAN }
  engine(on, files)
  on('clock.now', () => ({ value: 1 }) as never)
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  await $.tool.call({ tool: 'mcp__usage-limits__plan_progress', task: 'A1', status: 'completed' } as never)
  expect(files[PLAN_PATH]).toBe(PLAN)
})

test('a notice when a task and the whole plan are done, and once when a task under way stalls', async ($, on) => {
  engine(on, { [PLAN_PATH]: PLAN })
  let now = 0
  const toasts: string[] = []
  on('clock.now', () => ({ value: now }) as never)
  on('ui.toast', (_$, e) => {
    toasts.push(String((e as { text?: unknown }).text ?? e))
    return { value: undefined } as never
  })
  const report = (task: string, status: string) =>
    $.tool.call({ tool: 'mcp__usage-limits__plan_progress', task, status } as never)
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)

  await report('A1', 'in_progress')
  now += 3 * 60_000
  await report('A1', 'completed')
  expect(toasts).toEqual(['✔ Task A1: Rezerwacja numeru (3 min)'])

  await report('B1', 'in_progress')
  now += 25 * 60_000
  await report('B1', 'in_progress')
  await report('B1', 'in_progress')
  expect(toasts.slice(1)).toEqual(['„Task B1: Filtr widocznych” w toku, ale od 25 min nic się nie dzieje.'])

  await report('B1', 'completed')
  await report('O1', 'completed')
  expect(toasts.slice(2)).toEqual(['✔ Task B1: Filtr widocznych (25 min)', 'Plan „Plan testowy — sklep” ukończony: 3 zadań, 28 min.'])
})

test('write-back leaves alone a plan Claude only read outside the session, or one changed since shown', { options: { planWriteBack: true } }, async ($, on) => {
  const files: Record<string, string> = { [PLAN_PATH]: PLAN }
  engine(on, files)
  on('clock.now', () => ({ value: 1 }) as never)
  await $.tool.call({ tool: 'Read', file_path: PLAN_PATH } as never)
  await $.tool.call({ tool: 'mcp__usage-limits__plan_progress', task: 'A1', status: 'completed' } as never)
  // read only, and outside C:/elsewhere, the session's folder
  expect(files[PLAN_PATH]).toBe(PLAN)
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /✔ Task A1/ })).toBeDefined()
  await ui.unmount()
})

test('a subagent under way shows under its task with its stage; fix rounds are counted', async ($, on) => {
  engine(on, { [PLAN_PATH]: PLAN })
  let now = 0
  let launch = 0
  on('clock.now', () => ({ value: now }) as never)
  on('turn.complete', () => ({ text: '' }) as never)
  // each one launched in the background
  const dispatch = (description: string, subagent_type?: string) =>
    $.tool.call({
      tool: 'Agent',
      description,
      prompt: '',
      subagent_type,
      resultIs: { status: 'async_launched', agentId: `ag${++launch}`, description, prompt: '' },
    } as never)
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)

  await dispatch('Implement Task B1')
  now += 4 * 60_000
  let ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /▶ Task B1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /↳ implementacja \(Implement Task B1, 4 min\)/ })).toBeDefined()
  await ui.unmount()

  // it ends; a spec reviewer, a fix, a quality reviewer follow, none naming the task
  await $.turn.complete({ turnId: 't1', reason: 'answer', agentId: 'ag1' } as never)
  await dispatch('Spec compliance review')
  await $.turn.complete({ turnId: 't2', reason: 'answer', agentId: 'ag2' } as never)
  await dispatch('Fix the missing test')
  await $.turn.complete({ turnId: 't3', reason: 'answer', agentId: 'ag3' } as never)
  await dispatch('Final pass', 'superpowers:code-reviewer')
  ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /↳ przegląd jakości \(superpowers:code-reviewer, 0 s|↳ przegląd jakości \(superpowers:code-reviewer, 1 s/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /rundy poprawek: 1/ })).toBeDefined()
  await ui.unmount()

  await $.turn.complete({ turnId: 't4', reason: 'answer', agentId: 'ag4' } as never)
  ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /↳ przegląd jakości · rundy poprawek: 1/ })).toBeDefined()
  await ui.unmount()
})

test('write-back writes a plan inside the session folder Claude only read, never through ".." or a link', { options: { planWriteBack: true } }, async ($, on) => {
  const INSIDE = 'C:/elsewhere/plans/p.md'
  const OUTSIDE = 'C:/elsewhere/plans/../../repos/q.md'
  const LINKED = 'C:/elsewhere/linked/r.md'
  const files: Record<string, string> = { [INSIDE]: PLAN, [OUTSIDE]: PLAN, [LINKED]: PLAN }
  engine(on, files, ['C:/elsewhere/linked'])
  on('clock.now', () => ({ value: 1 }) as never)
  const done = async (path: string) => {
    await $.tool.call({ tool: 'Read', file_path: path } as never)
    await $.tool.call({ tool: 'mcp__usage-limits__plan_progress', task: 'A1', status: 'completed', plan: path } as never)
  }
  await done(INSIDE)
  expect(files[INSIDE]).toContain('- [x] **Krok 1:** test')
  await done(OUTSIDE)
  expect(files[OUTSIDE]).toBe(PLAN)
  // a folder on the way that links elsewhere
  await done(LINKED)
  expect(files[LINKED]).toBe(PLAN)
})

test('a press on a task cycles it; → asks Claude in the prompt to carry on from it', async ($, on) => {
  engine(on, { [PLAN_PATH]: PLAN })
  on('clock.now', () => ({ value: 1 }) as never)
  const filled: string[] = []
  on('prompt.fill', (_$, e) => {
    filled.push(e.text)
    return { isFilled: true, text: e.text, cursor: e.text.length } as never
  })
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'usage-limits', surface, component: 'Pane', requestId: 'zadania', props: PANE_PROPS })
    await ui.press({ key: 'tick-1' })
    expect(await ui.find({ type: 'Text', text: /▶ Task B1/ })).toBeDefined()
    await ui.press({ key: 'tick-1' })
    expect(await ui.find({ type: 'Text', text: /✔ Task B1/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /1\/3 zadań/ })).toBeDefined()
    await ui.press({ key: 'tick-1' })
    expect(await ui.find({ type: 'Text', text: /○ Task B1/ })).toBeDefined()
    await ui.press({ key: 'go-2' })
    await ui.unmount()
  }
  expect(filled).toEqual([`Kontynuuj plan ${PLAN_PATH} od zadania O1. `, `Kontynuuj plan ${PLAN_PATH} od zadania O1. `])
})

test('right-clicking a plan file path on desktop shows the plan in the pane', async ($, on) => {
  engine(on, { [PLAN_PATH]: PLAN })
  const menu = (text: string) =>
    $.ui.mount({ plugin: 'usage-limits', surface: 'desktop', component: 'ContextMenu', props: { selection: { text } } as never })
  const other = await menu('just some words')
  expect(await other.find({ type: 'Button' })).toBeUndefined()
  await other.unmount()
  // a path encoded to hide a line break, or stepping up with "..", is refused
  for (const sly of [`C:/repos/docs/plans/x%0A.md`, 'C:/repos/docs/../docs/plans/plugin.md']) {
    const refused = await menu(sly)
    expect(await refused.find({ type: 'Button' })).toBeUndefined()
    await refused.unmount()
  }
  const ui = await menu(` ${PLAN_PATH} `)
  await ui.press({ key: 'load-plan' })
  await ui.unmount()
  const pane = await mountPane($)
  expect(await pane.find({ type: 'Text', text: /Plan testowy — sklep/ })).toBeDefined()
  await pane.unmount()
})

test('recent plans: listed with their progress, picked by number or a press', async ($, on) => {
  const OTHER = 'C:/repos/docs/plans/inny.md'
  engine(on, { [PLAN_PATH]: PLAN, [OTHER]: '# Inny\n## Task 1\n- [ ] a\n## Task 2\n- [x] b\n' })
  const run = async (args: string) =>
    String(((await $.command.run({ command: 'zadania', args, origin: 'user', presentation: {} } as never)) as { text?: string }).text)
  expect(await run('ostatnie')).toBe('Brak ostatnich planów.')
  await run(PLAN_PATH)
  await $.tool.call({ tool: 'mcp__usage-limits__plan_progress', task: 'A1', status: 'completed' } as never)
  await run(OTHER)
  const listed = await run('ostatnie')
  expect(listed).toContain(`1. Inny — 1/2  ${OTHER}`)
  expect(listed).toContain(`2. Plan testowy — sklep — 1/3  ${PLAN_PATH}`)

  expect(await run('2')).toContain('Wczytano plan „Plan testowy — sklep”')
  expect(await run('9')).toBe('Brak ostatnich planów.')
  const ui = await mountPane($)
  expect(await ui.find({ type: 'Text', text: /Inny  1\/2/ })).toBeDefined()
  await ui.press({ key: 'recent-0' })
  expect(await ui.find({ type: 'Text', text: /Plan testowy  1\/3|Plan testowy — sklep  1\/3/ })).toBeDefined()
  await ui.unmount()
})

test('a plan typed by a relative path stays the same plan after Claude moves to another folder', async ($, on) => {
  const dirs = { cwd: 'C:\\repos', root: 'C:\\repos' }
  engine(on, { [PLAN_PATH]: PLAN }, [], dirs)
  const run = async (args: string) =>
    String(((await $.command.run({ command: 'zadania', args, origin: 'user', presentation: {} } as never)) as { text?: string }).text)
  const relative = PLAN_PATH.replace('C:/repos/', '')
  expect(await run(`./${relative}`)).toContain('Wczytano plan')

  // a shell cd: the session's folder moves, the project root stays
  dirs.cwd = 'C:\\repos\\docs'
  await $.tool.call({ tool: 'Read', file_path: PLAN_PATH } as never)
  const listed = await run('ostatnie')
  expect(listed).toContain('1. ')
  expect(listed).not.toContain('2. ')
  expect(await run('1')).toContain('Wczytano plan')
  // typed again from there: not under the new folder, so under the root
  expect(await run(relative)).toContain('Wczytano plan')
  expect(await run('ostatnie')).not.toContain('2. ')
})

test('a press passing through done does not tick the file; one left on done does, once settled', { options: { planWriteBack: true } }, async ($, on) => {
  const files: Record<string, string> = { [PLAN_PATH]: PLAN }
  engine(on, files)
  let now = 1000
  on('clock.now', () => ({ value: now }) as never)
  await $.command.run({ command: 'zadania', args: PLAN_PATH, origin: 'user', presentation: {} } as never)
  const press = async (times: number) => {
    for (let i = 0; i < times; i++) {
      const ui = await mountPane($)
      await ui.press({ key: 'tick-0' })
      await ui.unmount()
    }
  }
  // any later look at the plan
  const look = () => $.tool.call({ tool: 'mcp__usage-limits__plan_progress', task: 'B1', status: 'in_progress' } as never)

  await press(3)
  now += 6000
  await look()
  expect(files[PLAN_PATH]).toBe(PLAN)

  await press(2)
  await look()
  expect(files[PLAN_PATH]).toBe(PLAN)
  now += 6000
  await look()
  expect(files[PLAN_PATH]).toContain('- [x] **Krok 1:** test\n- [x] **Krok 2:** kod\n\n### Task B1')
})
