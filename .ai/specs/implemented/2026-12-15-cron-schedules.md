# Cron schedules for automations, routines and manager jobs

Status: implemented (#2864, editor follow-up #2875).

Schedules could only be daily, weekdays, one weekday, every N hours or once. Users asked for
"9:00 and 17:30 on weekdays", "the last day of the month", "every 15 minutes in work hours" and a
schedule that keeps its own zone on a travelling laptop. This spec records what PR #2864 built
(the Builder design, variant A).

## Decisions

1. **Storage.** A sixth shape `{ type: 'cron', expr }` (`packages/contract/src/automation-schedule.ts`)
   plus an optional IANA `timeZone` per automation and per manager job; absent = the machine's
   clock, as before. No migration. Editors store a legacy shape whenever an expression fits one
   (`scheduleFromCron`), because an older cezar drops a definition it cannot parse.
2. **Parser.** Our own standard five-field parser (`packages/contract/src/cron.ts`), Node-free, so
   the cockpit preview and the server timer share it. Accepted: `*`, numbers, ranges, lists,
   `/n` steps, month and weekday names, 0 or 7 = Sunday, the `@hourly…@yearly` macros, and `L`
   (last day of the month) in day-of-month. Refused: seconds or years, Quartz `? W #`, Jenkins `H`,
   `@reboot`. Day-of-month and day-of-week follow Vixie cron (both restricted → either matches; a
   field starting with `*` is unrestricted). `croner` is a devDependency used only as the test
   oracle; there is no new runtime dependency.
3. **Limits.** At the input boundary only (API, CLI, editors): a recurring list must run at least
   once, and no two runs of the whole list may be closer than 5 minutes
   (`MIN_SCHEDULE_SPACING_MINUTES`). The check covers all Gregorian calendar patterns and forward
   clock changes projected by the selected zone's time-zone data. Storage reads keep older lists
   even when an edit would require re-spacing them.
4. **Clock changes.** Unchanged: a wall time a spring-forward gap skips runs once, shifted; a
   repeated hour runs once. Two wall times landing on one instant fire once.
5. **Catch-up.** Unchanged rule: only the newest missed occurrence within the catch-up window may
   run. The count starts at the persisted due occurrence, including sparse monthly schedules.
   Above the count cap, the log gives a lower bound and the runner checks the last 24 hours for a
   catch-up candidate.
6. **Time zones.** The schedule runner, the launch's `{{date}}`/`{{time}}`, the overlap and
   catch-up log lines and the one-time "not in the future" check all use the automation's zone
   (`scheduleZoneOf`), falling back to the machine's. Calendar and rail views display those
   instants on the viewer's clock, and sorting uses the same instants. Enable, pause, export and
   copy keep the pinned zone. A schedule edit without a zone unpins it, mirroring #1818's rule
   for `schedules`.
7. **Manager jobs.** Optional `schedules` + `timeZone`; when present they replace `everyMinutes`,
   which stays stored (the gap between the next two runs, or 1440 from the CLI) so an older cezar
   still reads the job. A scheduled job counts from the latest of its last run, its server-owned
   `scheduledSince` timestamp and the manager's reactivation. An occurrence older than a day
   skips to the next. Jobs never take a `once`. The watch cadence
   (`cronMinutes`) stays a fixed list.
8. **CLI.** `automation add --cron` takes any expression and repeats (≤16); `--tz` pins a zone;
   `automation cron "<expr>"… [--tz] [--count N]` previews the sentence and next runs offline.
   `automation update <id> --clear-tz` clears the pin.
   `manager job add --cron … [--tz …]` sits beside `--every`.
9. **Cockpit.** One `ScheduleEditor` in the goal routine editor, New goal form, Routines sheet,
   Jobs dialog and automation editor. The mode row is **Daily · Monthly · Every…**. Daily has
   seven day chips and shortcuts for weekdays and weekends. New schedules start at 09:00 with all
   seven days selected. Monthly includes **Last day**. The sentence and next runs sit on top.
   **Cron & time zone** opens the raw editor for the same schedule and offers **Run once instead**
   for automations. A schedule the Builder cannot show stays editable as cron. Different times on
   one day become one cron line per minute value when stored as cron. The goal routine editor and
   Routines sheet save edits with one **Save schedule** click. Jobs support editing intervals and
   switching in either direction. The goal and Routines editors and Jobs dialog use the browser's
   zone as "this machine".

## Compatibility

`BACKWARD_COMPATIBILITY.md` § Cron schedules records the stored shapes, the downgrade behavior and
the narrowed input rule.
