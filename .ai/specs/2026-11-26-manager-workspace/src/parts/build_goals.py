#!/usr/bin/env python3
"""Assemble the self-contained desktop prototype, the index, and the round-1 history page.

Usage: python3 build_goals.py <outdir> [<outdir> ...] [--deploy <outdir> ...]

Outdirs after --deploy get the prototype control bar (parts/devbar.html): the deployed preview only.
To drop the bar, delete devbar.html, DEVBAR and with_devbar.
"""
import html
import json
import pathlib
import re
import sys

P = pathlib.Path(__file__).resolve().parent
CSS = (P / 'goals.css').read_text()
SVG = (P / 'svg.html').read_text()
JS = (P / 'goals.js').read_text()
assert JS.count('/*@REVIEWS@*/') == 1
JS = JS.replace('/*@REVIEWS@*/', (P / 'reviews.js').read_text())
assert JS.count('/*@PHONE@*/') == 1
JS = JS.replace('/*@PHONE@*/', (P / 'phone.js').read_text())
assert JS.count('/*@ONBOARD@*/') == 1
JS = JS.replace('/*@ONBOARD@*/', (P / 'onboard.js').read_text())
assert JS.count('/*@CLASSIC@*/') == 1
JS = JS.replace('/*@CLASSIC@*/', (P / 'classic.js').read_text())
assert JS.count('/*@JOBS@*/') == 1
JS = JS.replace('/*@JOBS@*/', (P / 'jobs.js').read_text())
assert JS.count('/*@START@*/') == 1
JS = JS.replace('/*@START@*/', (P / 'start.js').read_text())
assert JS.count('/*@ROUTINES@*/') == 1
JS = JS.replace('/*@ROUTINES@*/', (P / 'routines.js').read_text())
assert JS.count('/*@WORKFLOWS@*/') == 1
JS = JS.replace('/*@WORKFLOWS@*/', (P / 'workflows.js').read_text())
assert JS.count('/*@WSCHAT@*/') == 1
JS = JS.replace('/*@WSCHAT@*/', (P / 'wschat.js').read_text())
assert JS.count('/*@SORTING@*/') == 1
JS = JS.replace('/*@SORTING@*/', (P / 'sorting.js').read_text())
assert JS.count('/*@FORYOU@*/') == 1
JS = JS.replace('/*@FORYOU@*/', (P / 'foryou.js').read_text())
SCN = json.loads((P / 'scenarios.json').read_text())
assert JS.count('/*@SCN@*/') == 1
JS = JS.replace('/*@SCN@*/', 'const SCN = %s;' % json.dumps({'groups': SCN['groups'], 'chips': [{k: c[k] for k in ('id', 'grp', 'label', 'hint', 'of') if k in c} for c in SCN['chips']]}, ensure_ascii=False))
ROUND1 = (P / 'round1-index.html').read_text()
DEVBAR = (P / 'devbar.html').read_text()
DESIGN = (P / 'design.html').read_text()
assert '</script' not in JS.lower(), 'inline script must not close itself'
# Built pages carry no source comments: they name files and paths of this repository.
JS = re.sub(r'(?m)^[ \t]*/\*.*\*/[ \t]*\n', '', JS)
CSS = re.sub(r'/\*[\s\S]*?\*/\n?', '', CSS)
assert 'packages/' not in CSS + JS
CSS += '\n' + (P / 'brand-font.css').read_text()
SPEC = P.parent.parent
SPEC_DIR = SPEC
HISTORY = sorted(SPEC.glob('concept-*.html'))

PROTO = 'manager-goals-desktop.html'
PHONE = 'manager-goals-phone.html'

# Mirrors UC in goals.js; the smoke test fails when an id here is unknown there, or the reverse.
USE_CASES = [
    ('Start', [
        ('declare-goal', 'Declare a goal from the dashboard', 'The workspace dashboard starts with one box: say what you want done, Start goal.'),
        ('declare-routine', 'Declare a routine from the dashboard', '“Every night, …” switches the box to Routine and opens it as a sentence to adjust.'),
        ('goal-board', 'See the goals as a board', 'Goals as a list or a board: needs you, working, kept going, done.'),
        ('newgoal', 'Define a new goal', 'More options on the dashboard opens the full goal page: the goal, when it is done, kind, projects, optional routines.'),
        ('first-ready', 'Start from nothing, agent signed in', 'Starts like a chat: a big box with the agent and account as a select inside it; one project list with read or write and a branch each; the workspace is named after the repository or its owner.'),
        ('first', 'Start from nothing, sign in first', 'The very first start with no agent signed in: sign in first, with one button, then one outcome and its projects; the goal opens on its own chat.'),
        ('ob-tasks', 'Existing user, first visit: tasks and projects', 'cezar proposes arranging your projects and tasks into one default workspace. Set it up, or set it up yourself.'),
        ('ob-auto', 'Existing user, first visit: with automations', 'Each automation becomes a job of a recurring goal; untick one before you accept.'),
        ('ob-managers', 'Existing user, first visit: with managers', 'Each manager you had becomes a recurring goal in the smallest workspace that sees its projects, keeping its memory as the goal’s own.'),
        ('narrow', 'A manager lands in the smallest workspace', 'With Mobile (mobile-app only) next to All projects, a manager from before becomes a goal in Mobile, says why, and keeps its memory as the goal’s own.'),
        ('existing', 'An existing user’s default workspace', 'Every project in one default workspace, opening on its chat, with the first goal one tap away.'),
        ('wsprojects', 'Manage a workspace’s projects', 'A regular workspace sees only its own projects: add, remove or switch to read only, from the workspace itself.'),
    ]),
    ('Decide', [
        ('merge', 'Approve a merge', 'Delivery › Ship the checkout redesign. The reply box names the pull request with its chip; merging takes a second click.'),
        ('reject', 'Send a merge back with a note', 'Write what should change in the reply box. A task works on it and the merge question comes back.'),
        ('ghmerge', 'Merge on GitHub instead', 'Merge it on GitHub; when the merge lands there, the question here closes by itself.'),
        ('onebyone', 'Answer two questions, one by one', 'Mobile app › Notifications v2 asks two things; the second takes the first one’s place.'),
        ('delegate', 'Let the workspace decide', 'Triage asks about 12 stale issues; “You decide” takes its recommendation.'),
        ('enable', 'Turn on a job', 'Weekly dependency updates stay off until your second click.'),
        ('design', 'Review a finished design', 'Open the design in the task’s tab; accept it or write what should change, and a revision comes back.'),
        ('retry', 'Retry a failed task', 'The cart badge fix failed; retry it on the CI image and watch it report back.'),
        ('signin', 'Sign in again', 'Mobile app’s App Store Connect session expired; the upload resumes after you sign in.'),
        ('handoff', 'Hand work to another workspace', 'Triage found the login email bug but cannot write to storefront; it becomes a goal in Delivery.'),
    ]),
    ('Follow the work', [
        ('taskview', 'Open a task and see its code changes', 'The task panel on the right; a task opens on its changes in place of the chat, and closes with the back arrow or another click.'),
        ('pinned', 'Find your pull request stack', 'Code changes are pinned at the top of the panel, yours first, with #2341 stacked on #2318. Reviews are not code changes.'),
        ('single', 'A goal with one task', 'Its task sits in the panel, one click from its changes.'),
        ('evidence', 'From a question to its evidence and back', '“See the changes” opens the diff with the question still below it.'),
        ('jobs', 'Add a job to a goal', 'A job is one sentence: when → what runs → how it reports → until. Add one to “Keep main green”.'),
        ('jobedit', 'Edit a job by its sentence', 'Click any part of the nightly tests sentence to change it in place; run it now, pause it or delete it.'),
        ('jobfail', 'A failing job reports in its goal', 'Nightly tests failed and reported in the goal’s chat; the failed run opens its task.'),
        ('goalmemory', 'A goal’s own memory', 'A goal keeps facts of its own, shown apart from what it shares with the workspace.'),
        ('tempjob', 'A done goal’s jobs pause with it', 'The checkout goal checks #2318 every hour; when the goal is done its job turns gray, and reopening the goal asks whether to resume it.'),
        ('goalreached', 'A goal looks reached', 'The manager tracks a goal against what it asked for and proposes closing it; a done goal offers Reopen goal.'),
        ('donegoals', 'Many done goals', 'Tens of done goals sit behind one Done line, in a searchable list grouped by when.'),
        ('tokens', 'Run out of tokens', 'With no backup agent, Mobile app sleeps until its limit resets; the message links to the agent settings.'),
        ('recurring', 'A recurring job reports in', 'The hourly smoke test turns its goal white; its runs live under Recurring.'),
        ('manytasks', 'A goal with hundreds of tasks', 'Hundreds of reviews in one goal: the panel keeps to what is running and the latest three; “All tasks” keeps the full record, with filters and search.'),
        ('limit', 'Hit a usage limit and keep going', 'A quiet (i) by the workspace name; the backup carries on, and you can switch back.'),
        ('notify', 'Something new needs you while you work', 'Docs site turns bold in the sidebar while you read another goal. Nothing pops up.'),
        ('pause', 'Pause a workspace', 'For an hour, until tomorrow, or until you resume; updates wait for you.'),
        ('pausegoal', 'Pause or close a goal', 'The goal’s own controls sit at its top.'),
        ('reviewtab', 'See a review’s result and comments', 'A review task opens on its result and findings, with its proposed inline comments and the GitHub comments (planned).'),
    ]),
    ('Talk', [
        ('goalchat', 'Ask a goal how it is going', 'The answer stays in that goal’s chat.'),
        ('taskchat', 'Talk to a running task', 'Write to it from its tab; it answers in its Activity.'),
        ('addproject', 'Ask the workspace to add a project', 'The chat beside the goals handles setup: projects, rules, recurring work.'),
        ('setup', 'Set up recurring work from the chat', 'A morning summary becomes an ongoing goal of its own.'),
        ('sentence', 'Start a goal from a sentence', 'Its chat opens; the manager plans, works, asks and brings a merge.'),
        ('route', 'A loose message finds its goal', 'A question about search goes to “Make search faster”, after you confirm.'),
    ]),
    ('Assisted review', [
        ('ar-draft', 'Read a drafted review', 'Reviews › Review what is waiting on me. #812 opens on its draft: summary, diff, and each comment under its line, with “Why?” one click away.'),
        ('ar-decide', 'Accept, edit or dismiss each comment', 'Five drafted comments on #812; the bar counts what is left, and “Accept the rest” takes them all.'),
        ('ar-own', 'Add a comment of your own', 'Click a line number in the diff; your comment goes out with the drafted ones.'),
        ('ar-send', 'Send the review under your name', '“Send 3 comments and request changes?” waits in the reply box; posting takes a second click. The author replies, then asks again.'),
        ('ar-all', 'Send a small draft from the chat', 'A new push on #815 drops a suggestion it fixed; “Accept all and send” posts the rest.'),
        ('ar-rereview', 'Re-review: resolve what was handled', '#809 comes back with your three comments answered; resolve the threads and approve.'),
        ('ar-ask', 'Ask the draft to check something', '“Check the migration too” adds a comment marked New under the migration’s line.'),
        ('ar-teach', 'Teach it what not to suggest', 'Dismiss a nit and choose “Don’t suggest this again”: it becomes a rule.'),
        ('ar-mode', 'Send one project’s reviews automatically', 'Per project: admin-web sends as drafted, billing-api still waits for your accept.'),
        ('ar-auto', 'A job drafts a new review', '#817 is checked out, tested and drafted while you watch; its page shows how much of its drafts you kept.'),
    ]),
    ('Notes: changes go straight to main', [
        ('nt-landed', 'See what changed on main', 'No pull request, no merge: each change lands on main, and its card names every doc it touched.'),
        ('nt-owners', 'Give action items an owner, one by one', 'Two action items from a filed meeting need owners; todo.md updates on main.'),
        ('nt-calendar', 'Approve a calendar reminder', 'Calendar changes always ask first, with a second click.'),
        ('nt-calc', 'A quick sum stays in the chat', 'Worked out in the chat beside the goals, and written into the notes only when you say “save it”.'),
        ('nt-capture', 'Save a fact in one sentence', 'One line in the chat beside the goals lands in the right doc on main.'),
        ('nt-revert', 'Undo a change on main', 'Every change can be reverted from its card.'),
        ('nt-prep', 'Get a one-page meeting prep', 'Two weeks of notes become one page on main, summed up in the chat.'),
        ('nt-pick', 'Choose from a comparison', 'A research doc on main; your pick is written into it.'),
    ]),
    ('Routines', [
        ('maint-routines', 'A maintenance instance with 20 routines', 'One line per goal: what its routines achieved this week, a strip of recent runs, a flag when something needs a look.'),
        ('rt-depcheck', 'A nightly dependency check', 'A check with no agent: its runs stay on the routine.'),
        ('rt-prby', 'Auto-review pull requests from one author', 'A plain trigger, “when deps-bot opens a pull request”; the raw event one step away.'),
        ('rt-changelog', 'A weekly changelog draft', 'A routine that serves the workspace itself, moved under a goal.'),
        ('rt-check4h', 'The manager checks in every 4 hours', 'A manager job, owned by the workspace’s manager.'),
        ('rt-failing', 'A failing routine', 'Failed runs explained in plain words, with the next step.'),
        ('rt-approval', 'A routine waiting for your yes', 'Turning on a routine is an approval: two clicks.'),
        ('rt-overlap', 'Merge routines that do the same thing', 'Overlapping routines flagged, with one merge.'),
        ('rt-cancelled', 'Mostly cancelled runs, explained', 'Why runs were cancelled, and the fix.'),
        ('rt-goals', 'Name and edit the goals routines serve', 'Goals for routines can be named and edited in place.'),
        ('rt-new', 'Create a routine and turn it on', 'A new routine waits for your yes.'),
    ]),
    ('Workspaces', [
        ('tour', 'Visit all six workspaces', 'Delivery, Reviews, Notes, Mobile app, Triage and Docs site, each with its own goals and chats.'),
        ('newws', 'Create a new workspace', 'Pick what it is for, a first goal and projects; its manager starts and asks its first question.'),
        ('ws-drawer', 'The workspace, chat in a drawer (recommended)', 'The workspace opens on an overview; Chat opens its chat beside it.'),
        ('ws-dock', 'The workspace, chat docked below', 'The overview with the chat box docked under it and only the latest exchange shown.'),
        ('ws-bar', 'The workspace, chat as a command bar', 'The overview with an “Ask …” bar at the top; the chat opens over the page.'),
        ('settings', 'Change how much a workspace does alone', 'Projects, autonomy, rules, notifications, checks, agent and memory on one page.'),
        ('agents', 'Agents and their accounts', 'An agent icon at the bottom left opens your agents any time: add an account, pick the default, install another agent.'),
        ('classic', 'Switch to Classic and back', 'Manager is a preview: Global Settings › View switches to today’s layout over the same data, and back.'),
        ('classic-same', 'Start a task in Classic, see it in Manager', 'A task, automation or pause made in Classic shows up and keeps working in the manager preview.'),
        ('update', 'A new version is out', 'A subtle dot on ⚙; the version row in its menu opens what changed and the update.'),
        ('diskwarn', 'Something is wrong on this computer', 'No “Healthy” line: only a problem shows, as a banner you can act on or dismiss.'),
        ('gsmenu', 'Settings and more', 'The sidebar’s ⚙ opens the cockpit’s footer menu; Global settings is a page of its own.'),
        ('palette', 'Find anything with ⌘K', 'Every workspace’s goals, tasks and pull requests.'),
        ('empty', 'Nothing needs you', 'Docs site on a calm afternoon.'),
    ]),
    ('Phone', [
        ('pnav-tabs', 'Phone: tab bar, hold for shortcuts', 'The phone’s navigation: the app’s tabs; tap opens, press and hold a tab or a row for its shortcuts.'),
    ]),
]
# The panel and the index follow scenarios.json: one chip per distinct screen (2 Dec).
USE_CASES = [(g, [(c['id'], c['label'], c['desc']) for c in SCN['chips'] if c['grp'] == g]) for g in SCN['groups']]

# The model every screen follows (round 3c). Shown above the prototype's controls; not part of the design.
TERMS = [
    ('Workspace', 'A group of goals that share settings. It does not own work itself.', 'Shared settings: project access, rules, notifications, the agent and accounts, memory', 'Top level. Contains goals and the workspace chat.', 'You create it, pick its projects and change its settings.'),
    ('Workspace chat', 'The workspace’s own chat, for setup and quick questions. Not a sidebar item: the workspace opens on an overview (what needs you, its goals, projects) and the chat is one click away, in a drawer beside it (recommended; a docked box and a command bar are the alternatives).', 'Adding projects, rules and jobs; turning new work into a goal', 'Inside a workspace, behind its overview', 'Its manager answers a question itself and starts no task; new work becomes a goal after you confirm.'),
    ('Goal', 'An outcome you want. It owns the work and acts like a manager for it.', 'Its chat, its questions, its tasks and jobs, and its own memory; talking to you; starting tasks and jobs', 'Inside one workspace, using its projects and settings. One-off ◎ or recurring ⟳.', 'Its manager plans, starts tasks and jobs, and asks you; you state it and steer it.'),
    ('Manager', 'The agent behind a chat: the one that plans, decides and talks to you.', 'Nothing of its own: it acts for its goal, or for the workspace chat', 'Every goal has one; so does the workspace chat. All run on the workspace’s agent setting.', 'It acts within the workspace’s rules and the goal’s settings.'),
    ('Project', 'A repository a workspace can see, with read or write access.', 'Nothing; it is code', 'Can be in several workspaces. You point cezar at a project (Add project); nothing is added on its own.', 'You add or remove it (Manage, or the question when it appears).'),
    ('Routine', 'Anything that runs on its own, written as one sentence: when → what runs → how it reports. Two kinds: the manager checks in (today’s manager job) or a workflow runs in a project (today’s automation). Older screens call it a job.', 'What starts it (a schedule or a GitHub event, in plain words, raw event one step away), what it does, where its results land, its state, and what its runs achieved', 'Serves one goal, or the workspace itself. Owned by the workspace’s manager (manager job) or by a project (automation).', 'It runs by itself; you create, edit, pause, merge, and turn it on (an approval).'),
    ('Task', 'One agent session (Claude Code, Codex, …) doing one piece of work in its own worktree.', 'Its changes, its pull request or change on main, its log', 'Inside exactly one goal; listed in All tasks', 'Its agent does the work; started by the goal or one of its jobs.'),
    ('Light check', 'A routine run that needs no agent, like the hourly smoke test or the nightly dependency check.', 'A pass or fail', 'Shows only in its routine’s runs, not in All tasks', 'The routine runs it.'),
    ('Question', 'Something a goal or the workspace chat waits on you for, in its reply box, one at a time. Everywhere it shows (the sidebar, Now, a notification) it is named by the goal that asks.', 'Nothing moves on that point until you answer', 'Inside a goal or the workspace chat', 'You answer, write your own answer, or let the manager decide.'),
    ('Approval', 'A question whose yes changes something outside cezar: merge, send a review, turn on a job, write through a connector.', 'The last step before anything leaves cezar', 'A kind of question', 'Only you; it always takes a second click.'),
    ('Review task', 'A task that reads a pull request and reports findings. In Reviews it drafts the review you send.', 'Findings, draft comments, a suggested verdict', 'A task, inside a goal', 'Its agent drafts; you accept, edit or dismiss each comment.'),
    ('Sending reviews', 'A per-project workspace setting: “Ask before sending” or “Send automatically”.', 'Whether a drafted review needs your approval', 'A workspace setting, per project', 'You choose; with “Send automatically” the goal sends.'),
    ('Rule', 'A standing instruction for every goal in a workspace. A locked rule cannot be switched off.', 'What the goals may do alone', 'Inside a workspace', 'You add it; every goal follows it.'),
    ('Memory', 'Facts kept between sessions, at two levels: shared memory every goal of a workspace keeps, and a goal’s own facts, used only there.', 'Context for the next decisions', 'Shared: in the workspace’s settings. Own: in each goal (⋯ › Memory).', 'Goals write it; you add or make it forget at either level.'),
    ('Earlier work', 'A done goal that holds what cezar did before the manager view.', 'The pre-manager history, for the record', 'Inside the default workspace', 'Nobody: nothing in it re-runs.'),
    ('Automation, manager (today)', 'What cezar has today: automations launch tasks; managers watch projects.', '—', 'On a first visit an automation becomes a job of a recurring goal, and a manager becomes a goal, in the workspace that can see its projects.', 'Onboarding moves them; how they run does not change.'),
]
CHOICES = [
    'The goal is the unit that owns work: it talks to you, starts tasks and jobs. A workspace only groups goals and shares settings.',
    '“Manager” names the agent behind a chat, not an object of its own. Every goal has one, and so does the workspace chat.',
    'An existing manager becomes a goal in the smallest workspace whose projects cover its own, else All projects. What it remembered becomes the goal’s own memory.',
    'Projects never appear by themselves: you point cezar at one, with Add project or in a workspace’s settings.',
    'The workspace page shows only what the workspace adds (2 Dec): what changed since you last looked and what needs you, a line each; one line to say what you want next (it comes back as a goal, routine or task preview to confirm; a question is answered in place); and one row of settings. Goals stay in the sidebar. (the Brief; chosen 2 Dec, the Launcher direction was removed).',
    'One rule for every task dot: queued, in progress (also while it waits on CI or another task), waiting on you (an open question, review or draft names it), done, failed, cancelled (stopped by you or replaced), closed after 7 days without activity (not a failure, and not final: write to it to reopen it). The ⓘ by Tasks explains them.',
    'A workflow lives in its project as a file next to the code, reviewed like code; built-ins ship with cezar. Workspace settings list every workflow of the workspace’s projects; a routine or task opens the one it runs, shows what it may do (read only, push, open pull requests, post on GitHub), and edits its steps.',
    'Every routine run says where its result went (a goal’s chat, a pull request, a task, or nowhere if silent) and opens it.',
    'Merges are proposed as a card, as a one-line chip, or not at all: a workspace setting each goal can override. Every proposal can be dismissed and links to that setting.',
    'A workspace opens on its overview, the one place to look; its chat is one step away in a drawer (recommended over a docked box or a command bar, both switchable in the prototype). New goal opens its own definition page: the goal, when it is done, kind, projects and optional jobs.',
    'The first run starts like a chat: one big box with the agent and account as a select inside it, then every project in one list with read or write and a branch (HEAD by default). The first workspace is named after its repository, or after the owner when several of its repositories are picked.',
    'Jobs and automations are one concept to the user: a routine. Each serves a goal (or the workspace itself) and says what its runs achieved (pull requests opened and merged, alerts and issues fixed, or nothing to do), with a strip of recent runs. Cancelled and failed runs are explained in plain words; routines that do the same thing are flagged with an offer to merge them. Turning a routine on is an approval. They live on one Routines page with one line per goal (the goal digest, chosen 1 Dec over showing them inside each goal or as day lanes).',
    'Goals are tracked against what they asked for: when the outcome looks reached, the manager proposes closing the goal; a done goal shows why and offers Reopen goal.',
    'A light check is an automation whose workflow has only check steps (no agent). Its runs show on the job, not in the goal’s All tasks; Classic still lists them as runs.',
    'A question in the workspace chat that belongs to no goal is answered by its manager, with no task.',
    'The manager view is a preview: only a presentation and connection layer over the existing tasks, workflows and automations. Nothing is migrated away or deleted, it only adds its own settings (workspaces, goals, managers), and Classic stays one switch away.',
    'What needs you is named by the goal that asks: in the sidebar (“Ship the checkout redesign” asks you), in Now and in notifications.',
    'Memory has two levels: shared by a workspace’s goals, and a goal’s own. The goal’s own facts are shown apart from the shared ones.',
    '“Approval” is a yes that changes something outside cezar, always with a second click. A document is “accepted”. “Review” is only a review task and the review you send.',
]
def parse_questions(text):
    """OPEN-QUESTIONS.md: '## id · question', '- key: value' lines, then context lines."""
    out, cur, fence = [], None, False
    for line in text.split('\n'):
        if line.startswith('```'):
            fence = not fence
            continue
        if fence:
            continue
        if line.startswith('## ') and ' · ' in line:
            qid, q = line[3:].split(' · ', 1)
            cur = {'id': qid.strip(), 'q': q.strip(), 'ctx': []}
            out.append(cur)
        elif cur is not None and line.startswith('- ') and ':' in line:
            k, v = line[2:].split(':', 1)
            k = k.strip()
            cur[k] = [x.strip() for x in v.split('|')] if k == 'options' else [x.strip() for x in v.split(',') if x.strip()] if k == 'scenarios' else v.strip()
        elif cur is not None and line.strip() and not line.startswith('#'):
            cur['ctx'].append(line.strip())
    for x in out:
        x['ctx'] = ' '.join(x['ctx'])
        assert x.get('default') and x.get('options'), 'question %s needs default and options' % x['id']
    return out
QUESTIONS = parse_questions((SPEC_DIR / 'OPEN-QUESTIONS.md').read_text())
_UC_IDS = set(re.findall(r"^  \{ id: '([^']+)', grp:", JS, re.M))
for _q in QUESTIONS:
    _q['scenarios'] = _q.get('scenarios') or ([_q['scenario']] if _q.get('scenario') else [])
    for _s in _q['scenarios']:
        assert _s in _UC_IDS, 'question %s names unknown scenario %s' % (_q['id'], _s)
def questions_html():
    n = sum(1 for x in QUESTIONS if x.get('status', 'open') != 'decided')
    return ('<aside class="qpanel" id="questions" hidden aria-label="Open questions"><div class="cx-h"><h2>Open questions</h2>'
            '<span class="soft" id="q-sum"></span><span class="grow"></span><button class="btn btn-quiet btn-sm" type="button" id="q-copy">Copy answers as text</button>'
            '<button class="btn btn-ghost btn-sm" type="button" id="q-close" aria-label="Close open questions">Close</button></div>'
            '<p class="soft q-lede">Only choices that change the product. Pick one (recommended first) and add a note if you like; it stays in this browser and goes into Design mode’s Copy as Markdown, under Decisions.</p>'
            '<div id="q-list"></div><textarea id="q-out" readonly hidden aria-label="Answers as text"></textarea></aside>'), n
def concepts_html():
    rows = ''.join('<div class="cx-t"><h4>%s</h4><p>%s</p><dl><dt>Owns</dt><dd>%s</dd><dt>Where</dt><dd>%s</dd><dt>Who acts</dt><dd>%s</dd></dl></div>' % tuple(html.escape(x) for x in t) for t in TERMS)
    tree = ('<pre class="cx-tree" aria-label="Structure">'
            '<b>Workspace</b>   shared settings: projects · rules · agent · memory\n'
            '│           workspace chat: setup and quick answers, no tasks\n'
            '└─ <b>Goal</b>     owns the work · its manager and chat · one-off ◎ or recurring ⟳\n'
            '   ├─ <b>Job</b>   schedule or trigger · on a one-off goal, ends with it\n'
            '   │   └─ starts tasks (light checks are only runs)\n'
            '   └─ <b>Task</b>  one agent session · a pull request or a change on main</pre>')
    who = '<p class="cx-who"><b>Who acts:</b> you state goals, answer questions and set the workspace · a goal’s manager plans, starts tasks and jobs · jobs start runs · tasks do the work.</p>'
    ch = '<h3>Choices made</h3><ol class="cx-ch">%s</ol>' % ''.join('<li>%s</li>' % html.escape(c) for c in CHOICES)
    return ('<div class="cx-line"><span class="soft">Structure</span> <b>Workspace</b> › <b>Goal</b> › <b>Job</b> / <b>Task</b>'
            '<button class="btn btn-ghost btn-sm" type="button" id="concepts-open" aria-expanded="false" aria-controls="concepts">Concepts</button>'
            '<button class="btn btn-ghost btn-sm" type="button" id="q-open" aria-expanded="false" aria-controls="questions">Open questions <b id="q-n">%d</b></button></div>' % questions_html()[1]
            + questions_html()[0] +
            '<aside class="concepts" id="concepts" hidden aria-label="Concepts"><div class="cx-h"><h2>Concepts</h2><span class="soft">The model every screen uses. Not part of the design.</span>'
            '<button class="btn btn-ghost btn-sm" type="button" id="concepts-close" aria-label="Close concepts">Close</button></div>'
            + tree + who + '<div class="cx-grid">' + rows + '</div>' + ch + '</aside>')
QUESTIONS_JS = '<script>window.__QUESTIONS = %s;</script>\n<script>\n%s</script>\n' % (json.dumps(QUESTIONS, ensure_ascii=False).replace('</', '<\\/'), (P / 'questions.js').read_text())
CONCEPTS_JS = """<script>
(function () {
  var box = document.getElementById('concepts'), open = document.getElementById('concepts-open'); if (!box || !open) return;
  function set(v) { box.hidden = !v; open.setAttribute('aria-expanded', String(v)); if (v) box.scrollTop = 0; }
  window.__concepts = function (v) { set(v == null ? box.hidden : v); };
  open.addEventListener('click', function () { set(box.hidden); });
  document.getElementById('concepts-close').addEventListener('click', function () { set(false); open.focus(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !box.hidden) { set(false); e.stopPropagation(); } }, true);
})();
</script>
"""


HEAD = '''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
<title>{title}</title>
<style>
{css}
</style>
</head>
<body>
'''


import datetime as _dt
BUILD_ISO = _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat()
# The build time, shown in the reader's local time; set when the pages are built.
BUILD_JS = ("<script>(function () { var iso = %s; var M = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];"
            " var d = new Date(iso); var t = d.getDate() + ' ' + M[d.getMonth()] + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');"
            " window.__BUILD = t; document.querySelectorAll('[data-build]').forEach(function (e) { e.textContent = (e.dataset.build === 'short' ? '' : 'Build ') + t; e.title = 'Built ' + d.toString(); }); })();</script>") % json.dumps(BUILD_ISO)

def topbar(current):
    links = [('index.html', 'Overview'), ('variants.html', 'Variants'), (PROTO, 'Desktop prototype'), (PHONE, 'Phone prototype')]
    nav = ''.join('<a href="%s"%s>%s</a>' % (h, ' aria-current="page"' if h == current else '', t) for h, t in links)
    return ('<header class="doc-top"><a class="brand" href="index.html">Workspaces and goals</a>'
            '<nav aria-label="Pages">%s</nav><span class="grow"></span>'
            '<span class="build" data-build="long">Build</span>'
            '<span class="seg" role="group" aria-label="Theme"><button type="button" data-theme="dark" aria-pressed="true">Dark</button>'
            '<button type="button" data-theme="light" aria-pressed="false">Light</button></span></header>\n' + BUILD_JS) % nav


THEME_JS = '''<script>
document.addEventListener('click', function (ev) {
  var th = ev.target.closest('[data-theme]'); if (!th) return;
  document.documentElement.classList.toggle('light', th.dataset.theme === 'light');
  document.querySelectorAll('[data-theme]').forEach(function (b) { b.setAttribute('aria-pressed', String(b === th)); });
});
if (/theme=light/.test(location.hash)) { document.documentElement.classList.add('light'); document.querySelectorAll('[data-theme]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.theme === 'light')); }); }
</script>
'''


def proto_page(phone=False):
    body = topbar(PHONE if phone else PROTO) + '''<main class="wrapdoc%s">''' % (' phonedoc' if phone else '') + '''
<h1 class="ptitle">Workspaces, goals, and a chat for each</h1>
<p class="lede">Six workspaces on one afternoon; “Start from nothing” shows the first run. Every goal holds its tasks, pull requests, files and recurring work, and has its own chat; questions and approvals sit in its chat, answered with a click or in your own words. Click anything: what you do sticks, and new things arrive while you work, about one every twenty seconds. Pick a scenario for a one-line hint.</p>
''' + concepts_html() + '''
<div class="ctl"><span>Time</span><span class="clock" id="clock">12:10</span><button class="btn btn-quiet" id="next" type="button">Next event</button><button class="btn btn-ghost" id="auto" type="button" aria-pressed="true">Stop the clock</button><button class="btn btn-ghost" id="reset" type="button">Start the afternoon over</button><span id="left"></span></div>
<button class="btn btn-quiet uc-toggle" id="uc-toggle" type="button" aria-expanded="false">Scenarios</button>
<div class="uc" id="uc" aria-label="Scenarios"></div>
<div class="hint" id="hint" hidden></div>
<div id="proto"></div>
</main>
'''
    title = 'Workspaces and goals · %s prototype · design (2026-11-26)' % ('phone' if phone else 'desktop')
    pre = "<script>window.PROTO_LAYOUT = 'phone';</script>\n" if phone else ''
    return (HEAD.format(title=title, css=CSS) + SVG + body + pre
            + '<script>\n' + JS + '\n</script>\n' + CONCEPTS_JS + QUESTIONS_JS + '</body>\n</html>\n')


def index_page():
    groups = []
    for name, items in USE_CASES:
        rows = ''.join('<a href="%s#uc=%s"><b>%s</b><span>%s</span></a>' % (PROTO, i, html.escape(l), html.escape(d)) for i, l, d in items)
        groups.append('<h3>%s</h3>%s' % (html.escape(name), rows))
    body = topbar('index.html') + '''<div class="ix">
<p class="kicker">Manager design · 26 Nov 2026 · local only</p>
<h1>Workspaces, goals, and a chat for each</h1>
<p>One deep, clickable desktop prototype. A workspace has a manager, a workspace chat for setting things up, and goals. Every task, pull request, file, recurring job and question belongs to a goal, and each goal has its own chat, so updates about one thing never bury another.</p>
<p class="bigs"><a class="big" href="%s">Open the desktop prototype →</a> <a class="big ghost" href="manager-goals-phone.html">Open the phone prototype →</a></p>
<h2>Concepts</h2>
<p>One model for every screen; the prototype pages show it above their controls (“Concepts”).</p>
<pre class="cx-tree">Workspace   shared settings: projects · rules · agent · memory
│           workspace chat: setup and quick answers, no tasks
└─ Goal     owns the work · its manager and chat · one-off or recurring
   ├─ Routine  when → what runs → how it reports · serves the goal
   └─ Task  one agent session · a pull request or a change on main</pre>
<h2>Routines: jobs and automations as one thing</h2>
<p>cezar schedules work in three ways today: a <b>manager’s saved job</b> (<code>cez manager job add --name … --every &lt;minutes&gt; "&lt;prompt&gt;"</code>: a prompt the manager itself runs as a model turn on an interval, proposed and approved in the chat, stored with the manager); a <b>project automation</b> (<code>cez automation</code>: a schedule or a GitHub/tracker event that launches a task with a workflow, created paused, enabling is an approval, optionally reporting to a manager); and checks, which are not a scheduler of their own but workflow check steps (shell commands, no agent) inside such a task.</p>
<p><b>The job model (30 Nov): a job is owned by its goal, not by a project, and reads as one sentence with editable parts: when → what runs → how it reports → until.</b> <i>When</i> is every N minutes or hours, daily, weekdays or weekly at a time, once at a set time, or an event (a review requested works today; a pull request opening and CI failing are shown as coming later). <i>What runs</i> is one target: <b>ask the manager</b> (a prompt answered in the goal’s chat, no task and no worktree, the cheapest; this is today’s manager saved job) or <b>run a task</b> (one project, one workflow, an optional skill; the agent and effort follow the workspace unless the job overrides them; this is today’s project automation). <i>How it reports</i> is after every run, only on failure, or silent, always into the goal’s chat. <i>Until</i> is the goal being done (the default), a date, or a number of runs. When the goal closes its jobs pause and turn gray; reopening the goal asks whether to resume them. Under the hood an ask job maps to a manager saved job and a task job to an automation linked to the goal; what still needs cezar: a goal id on both, and an end condition. A light check (the smoke test) is a task job whose workflow has only check steps, so its runs stay on the job.</p>
<p><b>Routines (1 Dec).</b> To the user a manager job and a project automation are both “something that runs on its own”, so the manager view calls both a <b>routine</b> and shows, in one sentence, who owns it (the workspace’s manager, or a project), what starts it (a schedule, or a GitHub event written in plain words, such as “when someone asks me for a review”, with the raw event one step away), what it does, where its results land (the chat, failures only, or silent) and its state (on, paused, waiting for your yes, last run failed). Each routine serves a goal, or the workspace itself. The stress case is a maintenance workspace with 15 automations and a few manager jobs: one line per goal says what its routines achieved this week, with a strip of recent runs; a flag names what needs a look, such as runs cancelled because a run takes longer than its interval, a stuck run, a failed run explained, or three routines that keep picking the same alerts (with Merge into one). They live on one <b>Routines</b> page: one line per goal, routines one click away, machinery two (the goal digest; chosen on 1 Dec over showing them inside each goal or as day lanes, which were removed).</p>
<h2>Phone navigation</h2>
<p>Decided 30 Nov: the phone keeps the app’s tab bar (Now, Tasks, Manager, More) as its only navigation. A tap opens; press and hold (450 ms, as the app’s tab shortcuts) a tab, goal, workspace, task or Now item for its shortcuts, and tapping Manager again goes up a level. A one-time tip teaches the hold. The alternative, one home screen without a tab bar, was tried and dropped: it pushed Now, Tasks and More a level deeper and added a model the app does not have.</p>
<h2>Classic and the manager preview</h2>
<p>The manager view is a <b>preview</b>, and only a presentation and connection layer over the models cezar already has. Tasks, workflows and automations stay where they are and keep working; nothing is migrated away or deleted. The manager view adds its own settings on top (workspaces, goals, managers, jobs that point at automations). A switch in Global Settings › View goes back to Classic at any time, and anything made in either view shows up in the other: a task started in Classic lands in “Started in the classic view” in the workspace that sees its project, and an automation created there is a job of a recurring goal.</p>
<h2>New in this round: chat first, tasks to the side</h2>
<ul>
<li><b>Onboarding an existing user.</b> On a first visit to the manager view, cezar shows what it found (projects, tasks, automations, managers) and what it would create: one default workspace with every project, goals made from your managers, jobs made from your automations, open tasks in “Finish open work” and the rest kept in “Earlier work”. One click sets it up; “Set it up myself” leads to the empty start. Adjust any line first.</li>
<li><b>A first run.</b> With no workspace and no goal, cezar asks for one outcome and its projects; a workspace is made for them and the goal opens on its chat. An existing user instead lands in one default workspace with every project.</li>
<li><b>No workspace overview.</b> A workspace opens on its chat; the sidebar lists its goals. A regular workspace sees only its own projects, managed right there (Manage, next to them).</li>
<li><b>A goal is its chat.</b> No tabs and no “Chat” label. Its tasks sit in a panel on the right that folds away and scrolls; code changes are pinned on top, your pull requests first, with stacks shown, and a search finds a task or pull request. Reviews are not code changes.</li>
<li><b>A task opens in place of the chat,</b> on its changes with their comments. The back arrow or another click on the task closes it. “Open in cezar” is now “Open full task”, and the model it ran on shows only on hover.</li>
<li><b>Task cards in the chat are smaller.</b></li>
<li><b>One-off or recurring, at a glance.</b> An icon by every goal; recurring is set per goal (⋯ → Kind), and a recurring goal can run several jobs at their own intervals: “Keep main green” has nightly tests and an hourly smoke test, and you can add more. “All tasks” keeps the full record of what ran.</li>
<li><b>Reviews send per project.</b> Drafted comments go to GitHub only after you accept them, unless a project is set to send automatically.</li>
<li><b>Out of tokens</b> says what happens next (sleep, or switch to the backup) and links to the agent settings where that is chosen.</li>
<li>Kept for later, as discussed: the full task view, choosing a model from the chat, and the status dots.</li>
</ul>
<h2>Earlier in round 2: assisted review</h2>
<ul>
<li><b>A phone version.</b> The same prototype, the same afternoon and the same scenarios, drawn as stacked screens: workspaces, then a workspace’s goals, then a goal’s chat with Tasks one tap away. Questions still wait in the reply box at the bottom. On a phone, the desktop link opens it too.</li>
<li><b>A sixth workspace, Reviews.</b> A job finds the reviews requested from you, checks each branch out, runs the changed tests and drafts a summary, line comments and a verdict. It posts nothing: “Never post on GitHub without my send” is a locked rule.</li>
<li><b>A draft review is a tab of its own.</b> The task opens on “Draft review”: the summary you can edit, a bar that counts what is left to decide, the files, and the diff with each comment under its line. Files without comments stay folded.</li>
<li><b>Every comment is yours to decide.</b> Accept, edit in place or dismiss; “Why?” shows the evidence (the failing test, the fixture, your memory). Dismissing offers Undo and “Don’t suggest this again”, which adds a rule. Click a line number to add your own.</li>
<li><b>Sending sits in the reply box.</b> On the draft it asks “Send 3 comments and request changes?”, notes what is undecided and will not be sent, and lets you change the verdict; posting takes a second click. From the chat it offers Open the draft, or Accept all and send.</li>
<li><b>Ask the draft to check more.</b> Free text in the reply box goes to the draft: “Check the migration too” comes back as a new comment, marked New.</li>
<li><b>After you send,</b> the task turns into Sent with its verdict pill, On GitHub shows your posted review, and when the author asks again a re-review arrives with your threads ready to resolve.</li>
</ul>
<h2>From the round before</h2>
<ul>
<li><b>Nothing pops up.</b> Updates and questions no longer appear as notifications inside cezar. What needs you turns bold in the sidebar and waits there, and questions wait in their goal’s reply box. Phone and desktop notifications, outside cezar, stay a setting per goal.</li>
<li><b>A goal can hold hundreds of tasks.</b> “Keep pull requests reviewed” now has 385 reviews since August, and “Keep main green” 118 nightly runs. The task list beside the chat shows what is running and the latest three, then “381 earlier · All tasks”.</li>
<li><b>All tasks</b> is a tab next to Chat once a goal has more than eight tasks: every task by day, newest first, with filters (Running, Failed, With findings, Clean), search and 40 at a time. A task opened from it closes back to the list.</li>
<li><b>Recurring work shows its last 30 runs</b> as a strip that stays quiet unless a run failed. The job’s page counts every run since it started and opens them all.</li>
<li><b>The chat stays short.</b> It posts only the runs that need you, and one line at the top says how many came before, with a link to all of them.</li>
</ul>
<h2>Earlier in this round</h2>
<ul>
<li><b>The overview drops “Needs you”.</b> The sidebar already shows what needs you, in bold. The overview is now the goals table, with the workspace chat beside it at a third of the width, so setup, quick facts and new goals happen next to the goals they touch.</li>
<li><b>A second kind of workspace: Notes.</b> Its notes repo is trunk-based, so there is no pull request and no merge gate. Each change lands on main, its card in the chat names every doc it touched, and any change can be reverted. Built from the use cases of a real notes manager (filing meetings, preparing summaries, quick facts, research, paperwork, money), with made-up content.</li>
<li><b>Review results are easy to find.</b> A review task opens on its result and findings, and a verdict pill (Clean, 1 important, Reviewing) sits on the task row, the tab and the chat card. Proposed inline comments and the comments from GitHub have their place there too, marked Planned.</li>
<li><b>One chip everywhere.</b> Every PR, commit and file chip is the same clickable chip, as in the cockpit, wherever it appears.</li>
<li><b>The PR-based docs workspace is now “Docs site”,</b> so the two kinds of docs work stay apart.</li>
<li><b>A merge question names its pull request</b> (chip, title, checks); merging on GitHub closes the question by itself.</li>
<li><b>No type line and no step chips;</b> the goals table shows Work instead of made-up progress.</li>
<li><b>The backup account is a quiet (i)</b> by the workspace name; Settings and your phone are back in the sidebar footer.</li>
<li><b>Questions live in the reply box,</b> one at a time (“1 of 2”). There is no “Not now”: you answer with a button, write your own answer, or let the workspace decide.</li>
<li><b>Tasks open in tabs next to the chat,</b> with their changes, activity and files. A goal with a single task keeps that tab ready, so its changes are one click away; nothing else is shown until you ask.</li>
<li><b>The work list is tasks with PR chips,</b> the same chips the cockpit uses today. Pull requests and files no longer have a list of their own.</li>
<li><b>Needs you is bold white.</b> The dots are gone everywhere.</li>
<li><b>A goal’s controls sit at its top:</b> Pause goal, and ⋯ for its settings and Close.</li>
<li><b>Managers are now workspaces,</b> each with a workspace chat for projects, rules and recurring work. New work typed there becomes a goal, after you confirm.</li>
<li><b>The step-by-step bar is gone.</b> Scenarios show a one-line hint above the frame instead.</li>
</ul>
<h2>How it is organised</h2>
<ul>
<li><b>A workspace’s overview</b> is its goals table (where each goal stands, its work, the next step, its last update) with the workspace chat beside it. What needs you is bold in the sidebar.</li>
<li><b>A goal</b> says what it is for, where it stands and what comes next. Below that, its chat and its tasks in tabs; on the right, when there is more than one task, the tasks with their PR chips and the goal’s recurring work.</li>
<li><b>Two kinds of workspace.</b> Code workspaces work through pull requests, so a merge is your call. A notes workspace is trunk-based: changes land on main, the chat shows which docs changed, and anything can be reverted.</li>
<li><b>Nothing interrupts you.</b> What needs you is bold in the sidebar, new updates turn their goal white, and questions wait in the reply box until you get to them.</li>
<li><b>Long-running goals stay light.</b> The task list keeps to what is running and the latest few; All tasks holds everything else, and recurring work shows its recent runs as a strip.</li>
<li><b>Power stays one step away:</b> ⌘K finds any goal, task or pull request in any workspace.</li>
</ul>
<p class="soft">Noted for later, out of scope here: cards a workspace can add to its overview (a GitHub card, say), and switching between a workspace’s repositories.</p>
<h2>Scenarios to click through</h2>
<p>Each link opens the prototype at the right place, with a one-line hint above the frame. If the afternoon has already moved past it, that scenario starts over.</p>
<div class="ucl">%s</div>
<h2>Earlier rounds</h2>
<p>Round 1 explored five calm concepts; this prototype grew out of Goals and its table. The phone version and the written spec come later.</p>
<ul class="hist">
<li><a href="round-1-overview.html">Round 1 overview</a>: the principles, why Now piles up, the comparison and the round-1 recommendation.</li>
<li><a href="concept-1-today-recommended.html">Today</a>: one sentence, one decision, five goals. The calm column.</li>
<li><a href="concept-2-focus.html">Focus</a>: one decision fills the screen; the next appears when you act.</li>
<li><a href="concept-3-goals.html">Goals</a>: outcomes in plain lines, tasks and pull requests only inside. The seed of this prototype.</li>
<li><a href="concept-4-brief.html">Brief</a>: a chief of staff’s note, three points with one button each.</li>
<li><a href="concept-5-quiet.html">Quiet</a>: one line that grows only when needed.</li>
</ul>
</div>
''' % (PROTO, ''.join(groups))
    return HEAD.format(title='Workspaces and goals · design (2026-11-26)', css=CSS) + body + THEME_JS + '</body>\n</html>\n'


def round1_page():
    banner = ('<div style="padding:10px 24px;border-bottom:1px solid #2a2a2a;font:13px/1.5 system-ui,sans-serif;color:#a3a3a3">'
              'Round 1 overview, kept for history. The current design is <a href="index.html" style="color:inherit">the workspaces and goals prototype</a>.</div>')
    assert '<body>' in ROUND1
    return re.sub(r'/\*[^*]*packages/[^*]*\*/', '', ROUND1.replace('<body>', '<body>\n' + banner, 1))


def with_devbar(text):
    import json
    ucs = json.dumps([[i, g, l] for g, items in USE_CASES for i, l, _ in items])
    bar = '<script>window.__DEVBAR_UC = %s;</script>\n%s' % (ucs, DEVBAR)
    bar += DESIGN
    assert text.count('</body>') == 1
    if 'rel="icon"' not in text:
        text = text.replace('</head>', '<link rel="icon" href="data:,">\n</head>', 1)
    return text.replace('</body>', bar + '</body>')


VARIANTS = [
]
def variants_page():
    secs = []
    for name, note, items in VARIANTS:
        rows = ''.join('<div class="vrow"><b>%s%s</b><a href="%s#uc=%s%s">Desktop</a><a href="%s#uc=%s%s">Phone</a></div>' % (html.escape(l), ' <span class="star">★ recommended</span>' if r else '', PROTO, i, q, PHONE, i, q) for i, l, r, q in items)
        secs.append('<h2>%s</h2><p class="soft">%s</p>%s' % (html.escape(name), html.escape(note), rows))
    body = topbar('variants.html') + '<div class="ix"><p class="kicker">Variants to compare · 3 Dec 2026</p><h1>Every design item and its variants</h1><p>Each link opens the prototype on that variant. On the page, the small <b>Variants</b> bar next to the design flips between them in place, on the same data.</p>' + ''.join(secs) + '</div>'
    return HEAD.format(title='Variants · manager workspace prototype', css=CSS) + body + THEME_JS + '</body>\n</html>\n'

def main(args):
    pages = {PROTO: proto_page(), PHONE: proto_page(True), 'index.html': index_page(), 'variants.html': variants_page(), 'round-1-overview.html': round1_page()}
    deploy = args[args.index('--deploy') + 1:] if '--deploy' in args else []
    outs = (args[:args.index('--deploy')] if '--deploy' in args else args) + deploy
    for out in outs:
        d = pathlib.Path(out)
        d.mkdir(parents=True, exist_ok=True)
        for name, text in pages.items():
            (d / name).write_text(with_devbar(text) if out in deploy else text)
        if d.resolve() != SPEC.resolve():
            for h in HISTORY:
                page = re.sub(r'/\*[^*]*packages/[^*]*\*/', '', h.read_text())
                (d / h.name).write_text(with_devbar(page) if out in deploy else page)
        if out in deploy:
            # Always revalidate: a stale page must never hide a change.
            (d / '_headers').write_text('/*\n  Cache-Control: no-cache\n')
        print('wrote', ', '.join(sorted(pages)), 'to', d)


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    main(sys.argv[1:])
