# Make an automation cheaper: convert an agent routine into a script

Date: 2026-12-18 · Status: design, for approval · Builds on: `2026-12-15-automation-prepare-scripts.md`,
#2888 (multi-project routines: fan-out, `projects`), `2026-09-14-automations-redesign.md` (stats)

Clickable prototype: `2026-12-18-automation-to-script/prototype.html` (three variants, state in `localStorage`).

## Problem

Most routines were written as a prompt, because that is the fastest thing to write. Many of them
then do the same deterministic work every time: list something, compare it, and usually find
nothing. Each occurrence still pays a full agent turn. Prepare scripts (#2876) can already skip the
agent when there is nothing to do, or run without it, but writing that script is work the user has
to do by hand, and they first have to notice which routine deserves it.

## Decision in one paragraph

A routine gets one action, **Make cheaper**. It starts an ordinary cezar task, the *converter*,
with a fixed instruction (below) and read access to the routine's definition and recent runs. The
converter picks one of four outcomes: **script only**, **script gate + agent**, **slimmer prompt**,
or **keep as is**. It files a *proposal* on the routine, not a change. The routine shows the
proposal in place: what changes, the estimated savings, a replay of the script against recent
occurrences, and risks. **Apply** saves the new definition paused and opens the existing script
approval (pins). The previous definition is kept on the routine, so **Revert to agent** is one
click for as long as the user wants. Savings are measured afterwards from the runs themselves.

No script runs on a schedule, by Run now or by Retry until the user approved it with pins. The only
earlier run is **Run replay**, which the user clicks after the script is shown in full, the same
way *Try it* works today (§ 3). The converter writes nothing to the routine. The approval and pin
flow from #2876 is the only path to a scheduled script.

## 1. Where the action lives

One action, three entry points. They all lead to the same place: a new **Cost** section in the
routine's existing sheet (`routine-detail.tsx`). The sheet opens on the right over the goal when you
click a card in the goal panel's Routines dock, and over the Routines page (`routinePath`,
`?routine=<id>`). The section sits between the On/Run now row and **Runs**. The path is: goal chat →
goal panel (right, under the branches) › Routines → routine card → sheet › Cost. The sidebar's
**Routines** entry counts routines that need you ("2 to look at"). A ready proposal, a script
waiting for approval and a failing script each count there. They go through the Routines page's own flags
(`needItems`), and a ready proposal is a new flag there. The goal row itself gets no mark, because #2924 removed the sidebar attention dot on
purpose.

### Fit with the current goal page (#2924)

#2924 rebuilt the goal page after this design started. These choices follow it:
- **Layout.** A full-width goal header (crumb, title, goal ⋯, settings, a show or hide toggle for
  the branches), the goal chat on the left, and a 320 px **branch list** on the right. The
  checklist is retired. The Routines dock stays pinned under the branches, above **See all
  tasks**, at most 45 % of the panel. Routine cards and the routine sheet are unchanged, so the
  Cost section and the card's status line need no new component.
- **The converter is a branch.** It is an ordinary task filed under the goal, so it appears in
  the goal's branch list as *Make "Nightly dependency audit" cheaper*, with its branch chip and
  **Working** while it reads. It folds under **Closed** after it files the proposal. When a long
  script needs a repository file, the row shows that file's PR pill, which replaces a separate
  "waiting for the file" link. Opening the row opens its branch beside the goal chat (Changes,
  Terminal), so the user can read what it looked at. The Cost section's *the converter task*
  link opens the same branch.
- **Goal ⋯ menu.** It now holds the routine actions (Add routine, Add an existing routine…).
  **Make cheaper** stays on the routine itself, because it is about one routine. A goal-level
  "Make routines cheaper" item would be the C variant again.
- **The goal icon's routine jump** (*"Runs every day at 03:00"*, or *"A routine waits for your
  approval"*) already covers a converted script waiting for approval. No new header text is added.
- **Working shimmer.** While a converter runs, the goal's sidebar title shimmers like any working
  goal (`working-shimmer`), because a task of the goal is running.

The Cost section always shows the routine's numbers: tokens this week, tokens per run and how often
it found nothing to do. **Make cheaper…** appears only when cezar suspects a cheaper version exists.
It is a plain text link after a one-line reason, never a primary button. When no signal fires (the
routine is already cheap, or every run did different work), the box shows only its numbers: no
action and no explanatory line.

**Savings signals.** They are computed from data cezar already has (`automationStats`, run records
and the event log) and cost no tokens. Each one also needs the routine to spend ≥ 20 k tokens a week.
- **Often idle:** ≥ 50 % of the last runs ended with nothing to do (no commit, PR or comment, or
  a final message saying so). *"Found nothing to do in 7 of 10 runs."*
- **Repeated collection:** every recent run started with the same read-only commands before deciding
  (the same `gh`/`npm`/`git` calls, or the same files read). *"Every run re-ran npm outdated, which its
  script had already done."*
- **Mechanical outcome:** every recent run made the same kind of change with the same commands.
  *"Every run ran the same five commands and made the same kind of decision."*

The link opens an inline note with the one-time cost and a small **Start**. The section gets its
highlighted outline only when something needs you: a proposal, an approval, or a failing script.

| Entry point | When it shows |
| --- | --- |
| Goal panel, routine row › More › **Make cheaper** | Only when a savings signal fires (below). Schedule routines with an agent prompt, and manager jobs. A job converts into a scheduled script routine under the same goal, and the job is paused on apply |
| Routines/Automations page, row › More › **Make cheaper**, and the **Cost** section of the routine sheet | Same rule: no signal, no action |
| A quiet suggestion line on the routine row | Only when the routine is *costly and repetitive*: ≥ 5 agent runs in 14 days, ≥ 60 % of them ended with no change (no commit, no PR, no comment, final message says nothing to do), and ≥ 50 k tokens a week. At most one suggestion per goal at a time. Dismissing it hides it for 30 days |

The suggestion is computed from data cezar already has (`automationStats` plus run records). It
does not spend tokens. The suggestion text names the fact, not a sales pitch: *"Ran 12 times this
week, changed something twice. A script could check first."*

GitHub and tracker polls cannot have a prepare script yet (prepare is scheduled-only). For them
the converter may only propose **slimmer prompt** or **keep as is**, and the action says so
("Make the prompt cheaper").

## 2. The converter task

- Started as a normal task in the routine's (first) project, filed under the routine's goal when
  it has one (so it shows as one of the goal's branches), workflow `quick-task`, worktree on, **read-only intent**. It may write files only
  in its own worktree (a script file, see § 6). It must not change the routine. Today any task
  may create, update or pause an automation (only enabling a script is refused to agents), and
  `x-cez-agent` carries just `task`, so the server cannot tell the converter apart. The CLI
  therefore also sends `x-cez-run: $CEZ_TASK_ID`, and the server refuses every automation write
  except `propose` from a run it started as a converter. That is a guard against mistakes, not a
  sandbox: like any task, the converter could reach the API another way. What holds regardless is
  the existing rule that an agent never enables a script, and that a `baseRevision` mismatch voids
  the proposal.
- The runner, model and account follow Manager Settings for the selected account, like any switch
  or retry. The converter is a one-time cost. The panel shows that cost next to the estimated
  savings, so a conversion that will not pay back is visible before it starts.
- Input, put in the task order by the server (no new tool the agent must learn):
  the definition JSON; the last **N = 10** occurrences, each with its log row, run status, tokens,
  cost, final message, the commands its tool calls ran (from the NDJSON event file, capped at 200
  lines a run) and its diff stat; the stats for 14 days.
- Output: one call, `cez automation propose <id> --file proposal.json`, validated against
  `automationConversionProposalSchema` in `packages/contract`. One proposal per routine. A new one
  replaces the old one.

### The instruction (product artifact, verbatim)

> You are making a recurring routine cheaper without changing what it does.
>
> **The routine.** Its definition, its last {{n}} runs and their outcomes are below. Each run
> lists the commands it ran, what it changed, its final message, and the tokens it used.
>
> **Your job.** Find the cheapest way to get the same result on every future occurrence. Pick
> exactly one of:
>
> 1. **script** — a shell script does the whole job. No agent runs unless the script fails. Choose
>    this only when every run you read made the same kind of decision from data a command can
>    read, and nothing needed judgement: no writing prose for people, no reading code to decide
>    what it means, no choosing between options that are not mechanical.
> 2. **gate** — a script runs first and decides whether there is work. When there is, it hands
>    the agent exactly the data the agent needs, and the prompt says what to do with it. Choose
>    this when most runs found nothing to do, or when the agent spent most of its tokens
>    collecting data a command could collect.
> 3. **trim** — keep the agent and cut the prompt: remove instructions the runs never needed,
>    point to the exact files and commands, and name a smaller model only if every run you read
>    was routine work. Choose this when every run needs judgement and the data is cheap to collect.
> 4. **keep** — the routine is already cheap, too varied, or too risky to change. Say why.
>
> **Rules.**
> - Behaviour must stay the same. For each run you read, say what your version would have done
>   (would the agent have started, and with what) and whether that matches what really happened.
>   If any run would differ, either fix the design or name the difference as a risk.
> - Use the gate convention exactly: exit 0 with output means work, exit 0 with no output (or JSON
>   `null`, `[]`, `{}`) means nothing to do, anything else is a failure. Use `--json` output when
>   the agent needs fields. To start one task per item, print a JSON list of items with `key`.
> - Prefer one inline command up to 4,000 characters. Write a file only when the script is longer.
>   If you do, put it in `.ai/cezar/scripts/<routine-slug>.sh` in your worktree, keep it
>   POSIX-sh or bash, and name it in the command so its contents are pinned on approval.
> - Read only what the runs already read. Do not add network calls, credentials, or writes that
>   the agent did not make. Put no secret value in the script or its env. Read secrets from the
>   environment the runs already had.
> - Every script must be safe to run twice. Use `$CEZ_STATE_DIR` for anything it remembers, and
>   `$CEZ_LAST_RUN_AT` / `$CEZ_LAST_WORK_AT` for "since last time".
> - For **script** and **gate**, the fallback is the agent: on failure, it gets the original prompt
>   and the script's error, so a broken script never silently skips the job.
> - If the script changes anything (deletes, pushes, writes outside `$CEZ_STATE_DIR`), it must
>   check `CEZ_REPLAY`: when it is set, print what it would do and change nothing.
> - Do not run the script against the real project with side effects. You may run its read-only
>   parts to check they work, and say which ones you ran.
>
> **Estimate.** From the runs: tokens per occurrence now, and expected tokens per occurrence with
> your version (agent runs you expect per week × tokens per agent run you expect). Give a range
> and your confidence (low, medium, high), and say what it depends on.
>
> **Report** with `cez automation propose {{automationId}} --file proposal.json` and nothing else.
> The proposal holds: the choice, a two-sentence summary a busy person can read, the new
> definition fields, the per-run comparison, the estimate, and the risks, each in one line.
> Then finish. Do not change the routine. The user reviews and applies it.

### Proposal schema (contract, sketch)

```ts
automationConversionProposalSchema = z.object({
  automationId, baseRevision,              // refused if the routine changed since
  choice: z.enum(['script', 'gate', 'trim', 'keep']),
  summary: z.string().max(400),
  change: z.object({ prepare: prepareInputSchema.optional(), prompt: z.string().max(100_000).optional(),
                     model: z.string().optional() }).optional(),          // absent for 'keep'
  scriptFiles: z.array(z.object({ path, branch })).max(5).optional(),     // § 6
  replay: z.array(z.object({ occurrenceAt, runId, actual: z.enum(['acted','nothing','failed']),
                             predicted: z.enum(['agent','nothing','script-only','failed']), note })).max(10),
  estimate: z.object({ tokensPerOccurrenceNow, tokensPerOccurrenceAfter: z.tuple([lo, hi]),
                       agentRunsPerWeekAfter, confidence: z.enum(['low','medium','high']), dependsOn }),
  risks: z.array(z.string().max(300)).max(10),
  sideEffects: z.boolean(),                // the script honours CEZ_REPLAY
  converterRunId,
})
```

## 3. Review and apply

The proposal appears in the routine's **Cost** panel, where the action was clicked, and as one line
on the routine row (*"Cheaper version ready · ~85 % fewer tokens"*). Opening it shows:

1. **The headline**: the choice, the summary, *now ≈ 41 k tokens a run → after ≈ 3–6 k* and the
   converter's own cost.
2. **What changes**: old prompt and new definition side by side. The script is shown in full, the
   same view as script approval.
3. **Replay**: one row per recent occurrence: what really happened, what the new version would
   have done, match or not. The converter's predictions fill it first. **Run replay** then runs the
   script itself through the existing *Try it* path once per occurrence, with `CEZ_OCCURRENCE_AT`,
   `CEZ_LAST_RUN_AT` and `CEZ_LAST_WORK_AT` set to that occurrence's values and a temporary copy of
   the scratch state. It runs against today's checkout, so the panel says that replay shows the
   script works and gates the way the converter expected, not that it reproduces the past exactly.
   A mismatch is a yellow row with the converter's note, never a blocker. A proposal whose script
   lives in a file (§ 5) shows predictions only until the file lands, because *Try it* runs at the
   project root or base ref, where the file does not exist yet.
   *Try it* checks no pins, so replay runs a script nobody has approved yet. Three rules keep
   that safe. The button sits under the full script, never before it. When the proposal says
   `sideEffects: true`, replay starts off: the rows show predictions only, and **Run replay
   anyway** asks once, naming what the script may change, before it runs. The `CEZ_REPLAY` check
   is the script's promise, not cezar's guard, so the panel never says replay is harmless.
4. **Risks**, one line each.
5. **Apply** / **Not now** / **Ask for changes** (a note that starts a new converter run on the same
   proposal).

**Apply** saves the new definition (the routine stays paused, as every script change does today)
and opens the existing script approval with the pins. Approving it turns the routine back on. For a
**trim** there is no script, so Apply saves and the routine keeps its on/off state.

**Revert.** Apply stores the previous `task` and `prepare` on the definition as
`conversion: { previous, appliedAt, appliedRevision, choice, proposalRunId }`.
**Revert to agent version** restores `previous` as a new revision and keeps the conversion record
(marked reverted) so the savings history stays readable. It needs no approval when `previous` had no
script. `conversion` is an additive, optional key, stored like `prepare` under `action`
in `store.ts`, so an older cezar keeps the row it can read and drops nothing it cannot.

## 4. Showing the effect

After a conversion cezar shows **no "saved" figure**. A net-savings number needs a counterfactual
baseline. It reads as a claim, and it starts at 0 k, which looks like failure. The routine shows its
token use over time instead, and the drop speaks for itself.

- **The graph.** The routine sheet's Cost section shows tokens **per week** (default) or **per run**
  (a toggle). The agent version's weeks are muted grey, then a dashed line marks the conversion
  date, then the new version's bars. A round where the script failed and the agent took over is
  amber. Until the new version has run, the right side says *"fills in as it runs"*.
- **Data.** Per occurrence: the run's `tokensUsed` when an agent started, and 0 for `nothing-to-do`
  and `script-ok` rows. Grouped by the cockpit's week (`weekStart`). Derived in `automationStats`,
  never stored, like every other number there. The conversion date comes from
  `conversion.appliedAt`, so the line survives a revert and the graph stays readable afterwards.
- **Elsewhere.** The routine card says what changed and when (*"Script checks first since Dec 4"*),
  with no number. The stats strip keeps *agent runs avoided*, a count of facts rather than an
  estimate.
- The proposal's own estimate (§ 3) is the only predicted number, and it is shown before apply only.

## 5. Edge cases

- **Needs judgement.** The instruction forbids **script** when any run needed judgement. The panel
  labels the gate as *"agent still decides; script only checks first"*. If the converter still
  returns **script** while the replay shows runs the agent changed something in prose or review,
  the panel shows a risk line and makes **Use as gate instead** the primary button (it reuses the
  same script with `agentWhen: output` and the original prompt).
- **Multi-project routines** (`projects`, fan-out). The converter runs in the first project and
  reads runs from all of them. A proposed script must work in each project. Replay runs once per
  project for the newest occurrence, and approval pins per project as today (`pinsByProject`).
  A plain multi-project agent routine without fan-out cannot exist (validation), so nothing new.
- **Failures after conversion.** **script** and **gate** proposals default to `agentWhen: always`
  (gate) or `failure` (script) with the original prompt as the fallback, so a failed script wakes
  the agent with the error rather than skipping the job. After **3 failed rounds in a row**, the
  routine row shows *"Script failing since …, the agent took over 3 times"* with **Fix script**
  (starts the converter with the failures as input) and **Revert to agent version**. Nothing
  reverts automatically: reverting silently would hide a broken script behind token spend.
- **Script file in the repo.** A script longer than the inline limit lives in the converter's branch.
  Apply then needs that file in the project checkout, because pins hash it there. The panel shows
  *"Waiting for .ai/cezar/scripts/x.sh to land on main"*. A task does not open PRs on its own, so
  the panel offers **Open PR** on the converter task, which is the task's ordinary push-as-PR
  action, and then shows the PR link. Apply unlocks when the file is present with the same hash.
- **Routine changed during conversion.** `baseRevision` mismatch: the proposal is marked stale and
  **Refresh proposal** reruns the converter.
- **Not enough history** (< 3 runs). The action is still available. The converter is told that the
  estimate confidence is low, and the panel says so.
- **Manager jobs.** They are chat turns, not tasks, and have no command log. The converter reads the
  job's prompt and its last chat answers. A **script** or **gate** result becomes a new scheduled
  routine under the same goal, and the job is paused on apply. Revert resumes the job and pauses the
  routine. A digest gate needs a goal-scoped "changed since" read that the script can call
  (open question 6).
- **Keep.** Shown as a calm result (*"Already cheap: 3 k tokens a run. Nothing to change."*). The
  suggestion line is not offered again for 90 days.

## 6. Safety

No new execution path. The converter is a task, so it follows task tool access. The proposal is
data. Scripts run only after the existing user approval with pins, on the local cockpit or CLI, and
Run now or Retry still require that approval. The replay uses *Try it*, which is local-only and runs
under the overlap guard. The proposal never carries env values. A proposal whose `change.prepare.env`
has a key matching the redaction patterns is refused.

## 6a. Storage, routes and env

- **Proposals** live in one file per project, `.ai/cezar/automation-proposals.json` (atomic
  tmp/rename, zod-validated, corrupt → empty). It joins the `ensureDataGitignore` allowlist in the
  same change. Deleting a routine deletes its proposal; a proposal whose routine is gone is dropped
  on load. It is never required: delete the file and the routine just has no proposal.
- **Routes**, chained into the automations family, schemas in `packages/contract`
  (`automationConversionProposalSchema`), each inventoried in `BACKWARD_COMPATIBILITY.md` § 2:
  `PUT /automations/:id/proposal` (the converter's `cez automation propose`, the only automation
  write a converter run may make), `GET /automations/:id/proposal`, `DELETE /automations/:id/proposal`
  (**Not now**), and `POST /automations/:id/proposal/apply` and `POST /automations/:id/revert`
  (local cockpit only, refused with `x-cez-agent`). Other automation writes from a converter run
  (`x-cez-run`) are refused; writes from other tasks keep today's rules.
- **Try it** gains optional `occurrenceAt`, `lastRunAt`, `lastWorkAt` and `replay` in
  `prepareTryInputSchema`, so replay can pass each occurrence's dates; `prepareEnv` sets
  `CEZ_REPLAY=1` only when `replay` is true.
- **CLI**: `cez automation propose <id> --file <json>` and, for open question 6, a new `cez goal`
  namespace with `cez goal tasks <goalId> --since <iso> --json`. A prepare script has no
  `CEZ_API_URL` or `CEZ_PROJECT_ID` today, so `prepareEnv` adds both for that read.
- **Env**: `CEZ_REPLAY=1` is a new variable cezar sets for a replay run only. It and the two
  variables above go into the prepare-script block of `.env.example` and the prepare env table in `docs/reference.md` in the
  same commit as the code.
- **Tests** the implementation must add: the panel never starts replay of a `sideEffects: true`
  proposal without the confirmation (cockpit unit test); a converter run's request cannot apply,
  revert or update a routine, while another task's update still works; a stale `baseRevision` is
  refused; revert restores `previous` exactly.

## 7. Variants (prototype)

- **A — Cost section in the routine sheet (recommended).** The action, the proposal, the review and
  the savings all live in one new section of the routine's existing sheet (goal panel › Routines →
  card → sheet). The goal panel and the routine list show one line
  and link to it. One place to look; the machinery (replay, diff, the converter task) is one click
  away. It works the same for goal routines and classic automations.
- **B — Goal chat.** **Make cheaper** sends the instruction to the goal's chat. The manager starts the
  converter, and the proposal arrives as an approval card in the chat (the manager-proposal
  machinery). It fits "ask the goal", but the evidence (replay, diff) is cramped in a chat card, and
  classic automations without a goal get no home.
- **C — Savings review.** A workspace-level list ranks every routine by tokens per week and by how
  often it found nothing, with a **Convert** button per row and a guided three-step dialog. This is
  good for a one-time cleanup, but it is a second place to look and it leaves nothing on the routine
  itself.

Recommendation: **A**, plus C's ranking as the *suggestion line* (no separate page), plus B's
chat as an optional entry point (the goal chat can say "make the nightly audit cheaper" and the
manager calls the same action).

## 8. Open questions (with recommendations)

1. **Default N for history.** Recommend 10 occurrences, capped at 14 days of runs. More costs
   converter tokens for little gain.
2. **Where long scripts live.** Recommend a repo file at `.ai/cezar/scripts/` through a normal PR
   (reviewed, versioned, pinned). The alternative is gitignored local state, which pins could hash,
   but nobody would review it and it would not move with the repo.
3. **Auto-suggest thresholds.** Recommend the ones in § 1, kept as constants, not settings.
4. **Model downgrade in trim.** Recommend allowing it only with high confidence, and showing it as a
   separate checkbox in the review so the user can take the prompt cut without the model change.
5. **Polls.** Recommend shipping trim-only for polls now, and full conversion when prepare supports
   polls (prepare spec § Later).
6. **Goal-scoped task reads for job gates.** `cez task list` cannot serve: it lists only the
   calling task's tree and needs `CEZ_TASK_ID`, which a prepare script does not have. Recommend a
   new read-only `cez goal tasks <goalId> --since <iso> --json` that needs no task id (the tasks
   filed under the goal that changed since then), rather than making scripts call the HTTP API.
