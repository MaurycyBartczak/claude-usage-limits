export type Language = 'pl' | 'en'

export type Strings = {
  // bar labels, by window kind
  labels: Record<string, string>
  // window names inside a sentence (toasts), by window kind
  names: Record<string, string>
  burn: string
  info: string
  waiting: string
  noTurns: string
  resetsIn: (duration: string) => string
  resetsNow: string
  lastTurn: (last: string, average: string) => string
  thisTurn: (tokens: string) => string
  paceOk: string
  paceEta: (duration: string) => string
  cost: (dollars: string) => string
  thresholdToast: (name: string, percent: number) => string
  resetToast: (name: string) => string
  // the /zadania pane
  tasks: {
    paneTitle: string
    commandDescription: string
    commandHint: string
    opened: string
    waiting: string
    closed: string
    cleared: string
    loaded: (title: string, tasks: number, steps: number) => string
    cannotLoad: (path: string, reason: string) => string
    tasksDone: string
    steps: (done: number, total: number) => string
    forecast: (tasks: number, time: string, usd: string, fivePercent: number | null) => string
    overLimit: (freePercent: number) => string
    taskDone: (title: string, details: string) => string
    planDone: (title: string, tasks: number, details: string) => string
    stalled: (title: string, minutes: number) => string
    stages: Record<'implement' | 'spec' | 'quality' | 'review' | 'fix', string>
    fixRounds: (rounds: number) => string
    carryOn: (path: string, task: string) => string
    loadInPane: string
    recentTitle: string
    recentHint: string
    noRecent: string
    otherPlans: string
    current: string
    empty: string[]
  }
  // the /limity history pane
  history: {
    paneTitle: string
    commandDescription: string
    opened: string
    waiting: string
    closed: string
    disabled: string
    title: (days: number) => string
    empty: string
    weekdays: string[]
    weekTotal: (tokens: string, perDay: string, cost: string) => string
    today: (tokens: string) => string
  }
}

export const STRINGS: Record<Language, Strings> = {
  pl: {
    labels: { five_hour: 'Sesja 5h', seven_day: 'Tydzień' },
    names: { five_hour: 'sesji 5h', seven_day: 'tygodniowy' },
    burn: 'Spalanie',
    info: 'Info',
    waiting: 'Limity: brak odczytu (pojawi się po pierwszej odpowiedzi)',
    noTurns: 'brak tur',
    resetsIn: d => `reset za ${d}`,
    resetsNow: 'reset teraz',
    lastTurn: (last, average) => `ostatnia ${last} tok · śr. ${average}`,
    thisTurn: tok => `ta tura ${tok}`,
    paceOk: 'tempo OK do resetu',
    paceEta: d => `w tym tempie 100% za ~${d}`,
    cost: d => `koszt ${d}`,
    thresholdToast: (name, percent) => `Limit ${name}: ${percent}% zużyte`,
    resetToast: name => `✅ Limit ${name} zresetowany, możesz działać dalej`,
    tasks: {
      paneTitle: 'Zadania',
      commandDescription:
        'Panel z listą zadań; /zadania <plik.md> wczytuje plan, /zadania ostatnie listuje ostatnie plany, /zadania wyczyść zapomina plan',
      commandHint: '[plik planu .md | ostatnie | numer | wyczyść]',
      opened: 'Panel zadań otwarty.',
      waiting: 'Panel zadań czeka na miejsce w terminalu.',
      closed: 'Panel zadań schowany.',
      cleared: 'Zapomniałem wczytany plan.',
      loaded: (title, tasks, steps) =>
        `Wczytano plan „${title}”: ${tasks} zadań${steps > 0 ? `, ${steps} kroków` : ''}.`,
      cannotLoad: (path, reason) => `Nie mogę wczytać pliku ${path}: ${reason}`,
      tasksDone: 'zadań',
      steps: (done, total) => `kroki: ${done}/${total}`,
      forecast: (tasks, time, usd, five) =>
        `Reszta (${tasks}): ~${time} · ~${usd}${five === null ? '' : ` · ~${five}% limitu 5h`}`,
      overLimit: free => `Nie zmieści się w tym oknie 5h: zostało ${free}%.`,
      taskDone: (title, details) => `✔ ${title}${details ? ` (${details})` : ''}`,
      planDone: (title, tasks, details) => `Plan „${title}” ukończony: ${tasks} zadań${details ? `, ${details}` : ''}.`,
      stalled: (title, minutes) => `„${title}” w toku, ale od ${minutes} min nic się nie dzieje.`,
      stages: {
        implement: 'implementacja',
        spec: 'przegląd specyfikacji',
        quality: 'przegląd jakości',
        review: 'przegląd',
        fix: 'poprawki',
      },
      fixRounds: n => `rundy poprawek: ${n}`,
      carryOn: (path, task) => `Kontynuuj plan ${path} od zadania ${task}. `,
      loadInPane: 'Pokaż plan w panelu zadań',
      recentTitle: 'Ostatnie plany:',
      recentHint: 'Wczytasz go przez /zadania <numer>.',
      noRecent: 'Brak ostatnich planów.',
      otherPlans: 'Ostatnie plany',
      current: 'Bieżące zadania',
      empty: [
        'Brak zadań.',
        'Pojawią się, gdy Claude rozpisze pracę na zadania albo zatwierdzisz plan.',
        'Plik planu wczytasz przez /zadania ścieżka/do/planu.md',
      ],
    },
    history: {
      paneTitle: 'Historia',
      commandDescription: 'Panel z historią zużycia z ostatnich 14 dni',
      opened: 'Panel historii otwarty.',
      waiting: 'Panel historii czeka na miejsce w terminalu.',
      closed: 'Panel historii schowany.',
      disabled: 'Historia jest wyłączona w /config.',
      title: n => `Ostatnie ${n} dni`,
      empty: 'Brak historii. Pojawi się po pierwszych turach.',
      weekdays: ['nd', 'pon', 'wt', 'śr', 'czw', 'pt', 'sob'],
      weekTotal: (tok, perDay, cost) => `7 dni: ${tok} tok · śr. ${perDay}/dzień aktywny · ${cost}`,
      today: tok => `dziś ${tok}`,
    },
  },
  en: {
    labels: { five_hour: '5h limit', seven_day: 'Weekly' },
    names: { five_hour: '5-hour', seven_day: 'weekly' },
    burn: 'Burn',
    info: 'Info',
    waiting: 'Limits: no reading yet (arrives with the first response)',
    noTurns: 'no turns yet',
    resetsIn: d => `resets in ${d}`,
    resetsNow: 'resets now',
    lastTurn: (last, average) => `last ${last} tok · avg ${average}`,
    thisTurn: tok => `this turn ${tok}`,
    paceOk: 'pace OK until reset',
    paceEta: d => `at this pace 100% in ~${d}`,
    cost: d => `cost ${d}`,
    thresholdToast: (name, percent) => `${name.charAt(0).toUpperCase()}${name.slice(1)} limit: ${percent}% used`,
    resetToast: name => `✅ ${name.charAt(0).toUpperCase()}${name.slice(1)} limit has reset, you're good to go`,
    tasks: {
      paneTitle: 'Tasks',
      commandDescription:
        'Task list pane; /zadania <file.md> loads a plan, /zadania recent lists recent plans, /zadania clear forgets the plan',
      commandHint: '[plan file .md | recent | number | clear]',
      opened: 'Tasks pane opened.',
      waiting: 'Tasks pane is waiting for room in the terminal.',
      closed: 'Tasks pane hidden.',
      cleared: 'Forgot the loaded plan.',
      loaded: (title, tasks, steps) =>
        `Loaded plan "${title}": ${tasks} tasks${steps > 0 ? `, ${steps} steps` : ''}.`,
      cannotLoad: (path, reason) => `Cannot load ${path}: ${reason}`,
      tasksDone: 'tasks',
      steps: (done, total) => `steps: ${done}/${total}`,
      forecast: (tasks, time, usd, five) =>
        `The rest (${tasks}): ~${time} · ~${usd}${five === null ? '' : ` · ~${five}% of the 5h limit`}`,
      overLimit: free => `It will not fit in this 5h window: ${free}% left.`,
      taskDone: (title, details) => `✔ ${title}${details ? ` (${details})` : ''}`,
      planDone: (title, tasks, details) => `Plan "${title}" done: ${tasks} tasks${details ? `, ${details}` : ''}.`,
      stalled: (title, minutes) => `"${title}" is under way, but nothing has happened for ${minutes} min.`,
      stages: {
        implement: 'implementing',
        spec: 'spec review',
        quality: 'quality review',
        review: 'review',
        fix: 'fixing',
      },
      fixRounds: n => `fix rounds: ${n}`,
      carryOn: (path, task) => `Carry on with the plan ${path} from task ${task}. `,
      loadInPane: 'Show the plan in the tasks pane',
      recentTitle: 'Recent plans:',
      recentHint: 'Load one with /zadania <number>.',
      noRecent: 'No recent plans.',
      otherPlans: 'Recent plans',
      current: 'Current tasks',
      empty: [
        'No tasks yet.',
        'They appear when Claude breaks the work into tasks or you approve a plan.',
        'Load a plan file with /zadania path/to/plan.md',
      ],
    },
    history: {
      paneTitle: 'History',
      commandDescription: 'Pane with usage history from the last 14 days',
      opened: 'History pane opened.',
      waiting: 'History pane is waiting for room in the terminal.',
      closed: 'History pane hidden.',
      disabled: 'History is switched off in /config.',
      title: n => `Last ${n} days`,
      empty: 'No history yet. It appears after the first turns.',
      weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      weekTotal: (tok, perDay, cost) => `7 days: ${tok} tok · avg ${perDay}/active day · ${cost}`,
      today: tok => `today ${tok}`,
    },
  },
}

export function languageOf(value: unknown): Language {
  return value === 'en' ? 'en' : 'pl'
}
