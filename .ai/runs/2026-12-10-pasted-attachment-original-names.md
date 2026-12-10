# Pasted attachments keep their original names

Source doc: none (bug report from the owner, task 6277ef44)

## Goal

A file attached to a task or a follow-up shows in the thread — and lands on disk for the agent —
under the name the user attached it with (`brief.md`), not as `pasted-1.md`.

## Scope

- Run-folder file name: `pasted-<n>-<sanitized name>.<ext>` when the upload carried a name;
  unnamed uploads (clipboard pastes) keep `pasted-<n>.<ext>`. The `<n>` numbering space and its
  readers (`highestImageSeq`) stay intact.
- One contract helper pair: `attachmentFileFromUrl` (URL → decoded file name) and
  `attachmentDisplayName` (`pasted-3-brief.md` → `brief.md`), used by every reader.
- Attachment URLs are minted with an encoded file segment; server readers decode it.
- Thread chip shows the display name; download uses it via `filename*`.

## Non-goals

- The per-project attachment library (#929) — already keeps original names.
- Manager attachments (`pasted-<seq>-<nonce>`) — separate store.
- Composer-side chips — already show the original name before sending.

## Risks

- Old transcripts keep `pasted-<n>.<ext>` URLs: `attachmentDisplayName` returns them unchanged.
- A name with `..` would be refused by the `..` guard in readers: the label collapses dot runs.

## Progress

PR: #2748

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: Name stored attachments after the upload

- [x] 1.1 Contract helpers for stored attachment names — 7b1f3ea14
- [x] 1.2 Persist named uploads as `pasted-<n>-<name>` and read encoded URLs back — 7b1f3ea14
- [x] 1.3 Show and download attachments under their display name — 7b1f3ea14
