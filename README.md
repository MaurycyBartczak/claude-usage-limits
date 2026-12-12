# usage-limits

**English** · [Polski](README.pl.md)

A Claude Code mod: a band above the prompt showing how much of your 5-hour session limit and weekly limit is used, with a token burn chart.

```
5h limit ━━━━━━━━━━━╸──────────────   43% resets in 2h 13m   Weekly   ━━━━━─────────────────────   18% resets in 3d 4h
Burn     ▁▂▅▃█▂▁▄▆⠹  last 8.1k tok · avg 5.3k · at this pace 100% in ~1h 40m · cost $1.23
```

- Bars colored by threshold: green below 50%, yellow below 75%, orange below 90%, red above.
- Animations: smooth fill, a shimmer sweep, a pulse above 90%.
- A chart of tokens spent per turn (subagents included), animated while the model works. The turn under way is a live bar that grows with every request, the subagents' too, so the chart moves while subagents work, not only when the main agent answers (`this turn 12.3k`).
- A forecast of when the 5-hour limit reaches 100% at the current pace.
- Live updates: the reading is taken after every request of a turn and shared between sessions; while Claude works, a faint `╍` segment and `~72%` show the estimated use until the next reading (learned from your own readings, so only an estimate). Subagents never refresh the reading themselves, so while they work the estimate follows the session cost, which counts their requests too.
- The session cost in $ (API-price equivalent).
- Notifications when a limit crosses 50%, 75% and 90%, and when it resets.
- A sound at 90% (Windows: PowerShell, macOS: afplay).
- Past 90% of the 5-hour or weekly limit, Claude itself is told, once per window: a short note in the conversation asks it to bring the work to a good stopping point, take cheaper steps and ask before anything large. The system prompt does not change, so its cache holds. Switch it off with **Claude knows at 90% of a limit** in `/config`.
- A `usage_limits` tool for the agent: Claude can check your limits itself when you ask about them or before heavy work.

## History across sessions and /limity

The mod keeps usage in its own store, summed over every session:

- The burn chart and the 5-hour forecast carry on in a new session instead of starting empty, and the band shows today's tokens.
- `/limity` opens (and a second `/limity` hides) a pane with the last 14 days:

```
Last 14 days
Sun 18.10 ━━━━━━━━━━━━━━━━━━━━──────────  120k 5h  80% 7d  30% $3.50
Mon 19.10 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  412k 5h  87% 7d  34% $7.11
7 days: 532k tok · avg 266k/active day · $10.61
```

Each day shows the tokens spent, the highest 5-hour and weekly readings, and the cost. Days follow the machine's local time. Switch it off with **History across sessions** in `/config`.

## The /zadania task pane

`/zadania` opens (and a second `/zadania` hides) a pane with the plan's tasks:

```
Compact mode — implementation plan
━━━━━━━──────────────────── 1/4 tasks
steps: 4/13
✔ Task 1: Config option              3/3
▶ Task 2: One-row layout             1/4
○ Task 3: Translations               0/2
```

- Reads many plan layouts:
  - task headings with steps under them (`### Task 3`, `## Task A1`, `### Stage 2`, `## 4. View`; with phases over tasks it takes the tasks, with `Step` headings under a task it takes the tasks),
  - checkboxes `- [ ]`, `* [x]`, `+ [X]`, `1. [ ]`, bare `[ ]`, Obsidian's `[/]` (in progress) and `[-]` (cancelled),
  - a nested list (`- [ ] Task 1` with steps under it) or a flat list where each item is a task,
  - a table with a `Status` / `Done` column (`✅`, `[x]`, `done`, `in progress`…),
  - a state written on a heading or an item: `✅`, `✔`, `~~struck through~~`, `(done)`, `— done`, `[WIP]`, `(in progress)`,
  - task headings with no checkboxes at all: their state then comes from Claude's tasks or the progress ledger.
- Matches Claude's task list (`TodoWrite`, `TaskCreate`, `TaskUpdate`) against the plan: a task `Task A1: …` ticks the plan's `Task A1`, and one with no id ticks the plan task with a similar title. Only tasks the plan lacks are listed under it. A subagent's `TodoWrite` (its own private list) does not replace the session's list.
- Loads a plan file by itself when Claude writes, edits or opens one. Neither a file Claude only opened (a README with checkboxes, say) nor a ledger naming another plan pushes aside a plan still under way.
- Follows plans run by `subagent-driven-development`: the progress ledger (`.superpowers/sdd/<plan>/progress.md`) marks tasks done or in progress even though the plan's checkboxes stay unticked, ids with letters included (`Task B4: complete`). The ledger is found in the repo the session works in (a worktree too, wherever the plan file lives), above the plan's folder, in an `sdd/<plan>/` folder beside it, in a suffixed workspace (`<plan>-<folder>`), and wherever a tool call names it (`sdd-workspace`'s output, Git Bash's `/d/...` paths too); one whose first line names another plan is skipped. When Claude writes, reads or appends to a ledger, the pane loads the plan it names.
- Claude keeps it up on its own, with nobody asking: while the pane shows an unfinished plan, a short system prompt section asks Claude to report its progress through the mod's `plan_progress` tool (`task: "A1", status: "completed"`). This works in sessions without `TaskCreate`/`TodoWrite` too. The section holds fixed text and the plan's path, nothing from the file itself (titles from someone else's file never reach the system prompt), and changes only when the plan does, so the prompt cache holds. Reported progress is kept for later sessions on the same plan. Switch it off with **Claude keeps the plan's tasks** in `/config`.
- A subagent dispatched for a plan task (a description like "Implement Task B1") marks that task started at once.
- Each plan task shows how long it took and what it cost (`12 min · $0.84`): its clock runs from when it is first under way to when it is done, and the session's spending while it runs is counted to it (split between tasks running together, subagents' requests included). Under the plan, a forecast of the rest from the done tasks' average: time, dollars and the share of the 5h limit (at the rate the bars learned), with a warning when it will not fit in what is left of the current 5h window. Kept for later sessions on the same plan. Switch it off with **Plan task time and cost** in `/config`.
- Subagents show under the task they work for while they run (`↳ spec review (Spec compliance review, 3 min)`), and a subagent-driven task shows its stage, taken from the subagent's description and type: implementing, spec review, quality review, fixing, with the number of fix rounds. A subagent whose description names no task counts for the one task under way.
- The pane is clickable: press a task to move it along (not started → under way → done → not started), or the `→` beside it to put "Carry on with the plan … from task A1." in the prompt. In the desktop app, right-click a plan file's path in the transcript (a link or a selection) and pick **Show the plan in the tasks pane**.
- Recent plans, from any session, with their progress: `/zadania recent` lists them, `/zadania 2` shows the second, and the pane lists them under the plan to press.
- Notices: when a plan task is done (`✔ Task A1: … (12 min · $0.84)`), once when the whole plan is done (with its time and cost), and once when a task under way has had nothing spent on it for 20 minutes (Claude stopped, or waits for you). Switch them off with **Plan task notifications** in `/config`.
- Optionally the mod ticks the plan file itself: with **Tick tasks in the plan file** on in `/config` (off by default, as it changes your file), a task done gets its checkboxes ticked (`- [x]`, parent items too), or a ✅ after its heading when it has none. Nothing else in the file changes, line endings included. Only a plan you loaded with `/zadania`, Claude wrote or edited, plan mode approved, or one inside the session's folder (reached through no link) is written, and never while the file has changed since the pane read it.
- The pane looks at the plan file and its ledger every 3 seconds while things change, and less often while nothing does (up to every 30 seconds); any tool Claude runs makes it look every 3 seconds again.
- The task list and the loaded plan stay with the conversation: after `/resume` the pane shows the same.
- Shows an approved plan from plan mode.
- `/zadania path/to/plan.md` loads a plan by hand, `/zadania clear` forgets it. The pane follows the file as steps get ticked.
- The pane docks beside the transcript in the fullscreen terminal layout (110+ columns), and opens above the prompt otherwise.

The limit figures come with API responses, so they appear after the first response of a session (Pro/Max subscriptions only).

## Settings

In `/config`:

- **Język / Language**: `pl` (default) or `en`.
- Every feature can be switched on or off (all on by default): the 5-hour and weekly bars, the burn chart, the forecast, the cost, the live estimate, history, animations, threshold notifications, the sound at 90%, the reset notification.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install usage-limits --marketplace MaurycyBartczak/claude-usage-limits
```

Answer `y` to add the marketplace, then pick a scope (Enter = user).

From a shell:

```
claude plugin install usage-limits --marketplace MaurycyBartczak/claude-usage-limits
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `MaurycyBartczak/claude-usage-limits`, then Add plugin.

## License

[MIT](LICENSE)
