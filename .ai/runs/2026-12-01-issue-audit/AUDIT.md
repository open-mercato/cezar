# Issue audit — 2026-12-01 (scheduled "Issue resolver" run, task 999ac9f8)

Base: `origin/main` @ ad1c81d92. 100+ open issues scanned.

## Finding: the urgent bugs already have fix PRs
Every priority-high bug is covered by an open, mergeable PR waiting on review — not on code:
#2105→#2106, #2005→#2007, #2006→#2008, #2036→#2064, #1936→#1955, #2296→#2301, #2289→#2298,
#2382→#2391, #2368→#2418 (conflicting), #2467→#2470, #1957→#1965, #1945→#1954 (approved),
#2057→#2058, #1959→#1964 (conflicting), #1579→#1793 (conflicting), #2102→#2121, #2331→#2341.
Opening duplicates would only add review load, so this run leaves them alone and lists them
for the maintainer: **the highest-leverage action this week is reviewing those PRs.**

## Selected: the 10 most relevant open issues with NO PR in flight
| # | Issue | Why now | Child |
|---|---|---|---|
| 1 | #1117 flaky `store.test.ts` lease-reclaim race | turns unrelated PRs' CI red; seen again 2026-11-28 on #2547 | A |
| 2 | #2542 global pause queue / graceful drain | user-requested; no way to drain the queue for maintenance | B |
| 3 | #2053 "Mark as done" for idle-closed tasks | design settled in comments; stats under-count | C |
| 4 | #1308 user create-and-wait sends the waiter no notice | bug: stale monitoring wake timer, needless nudge | D |
| 5 | #1170 landing-check follow-ups (prefix ids, --ack, stale comment) | CLI bugs in `cez task land-check` | D |
| 6 | #1285 diff range-drag re-renders every file | interaction perf bug in Changes tab | E |
| 7 | #989 chip label vs wire name in the type system | prevents a re-run of a fixed attachment bug | E |
| 8 | #577 parse Origin once in the request guard | trust-boundary simplification | F |
| 9 | #576 unbracketed expanded IPv6 Host authorities | trust-boundary normalization edge | F |
| 10 | #2570 `npm run check:agents` missing | weekly maintenance context check cannot run | G |

Skipped on purpose: #2558/#2557 (depend on unmerged #2447/#2480), #977 (owner cost decision),
#2095 (duplicate), #1449 (needs macOS host), blocked-labelled issues, large feature specs.

Child rules: `CHILD_RULES.md`. Results are appended below as children report.

## Results
