# Next round: assisted review

Requested 28 Nov: a second way to review, in its own workspace. An automation finds pull requests, reviews them locally and drafts findings and comments; the person reads the diff with the comments in place, accepts, edits or dismisses each one, and sends the review.

## Working rules

- Local only: no push, no pull request. Publish to the task's assets (see README.md). Conventional Commits.
- Check only the scenarios a change touches; run the whole suite and the sandbox run only when a round closes.
- Keep the agreed direction: goals as the backbone with a chat each, questions in the reply box one at a time, nothing pops up, needs-you is bold, one chip component everywhere, tasks open in tabs next to Chat, All tasks for long goals.
- Made-up data only.

## The workspace

"Reviews" (id `rv`), second in the sidebar. Projects billing-api and admin-web, read only. Locked rule: "Never post on GitHub without my send." Memory: money is integer cents; tables need keyboard access and labels; you write short comments.

Goal "Review what is waiting on me" (ongoing). Automation "Find reviews requested from you": when your review is requested, it checks out the branch, runs the changed tests and drafts a summary, comments on lines and a suggested verdict. It posts nothing. Its page shows how much of its drafts you kept: as drafted, edited, dismissed.

A light second goal: "Watch changes to payments code". It looks at any pull request touching payments and only reports.

## Drafts waiting (reply box, kind `send`)

- #812, mara-k, "Invoices: prorate plan changes". Five comments:
  - important: an off-by-one bills one extra day; the local test fails;
  - suggestion: round once, after multiplying by seats;
  - question: two plan changes in one month drop a line;
  - suggested test for a change on the 31st;
  - nit: let versus const.
  Its migration adds `seats NOT NULL` without a default; leave that for the "ask" scenario. Suggests Request changes.
- #809, oli-b, re-review of "Credit notes". Your three earlier comments are addressed or answered; resolve their threads. Suggests Approve.
- #815, jun-h, admin-web "Users: bulk actions". Two suggestions: label the row checkbox, confirm bulk delete. Suggests Comment. A later push fixes one of the two, and the draft updates.
- #817, ines-v, "Webhooks: retry with jitter". Drafting at the start; an event makes it ready with one suggestion: cap the delay. Suggests Approve.
- About 40 sent reviews as history, so All tasks shows.

## The draft review tab

The task tab's first sub-tab, "Draft review", contains:

- **Summary:** editable, posted as the review's body, plus what ran locally.
- **Bar:** "N proposed · to decide · accepted · dismissed", with "Accept the rest".
- **File list.**
- **Diff:** old and new line numbers. Files without comments are folded.
- **Comment cards** under their line, each with:
  - severity and the text as it will be posted;
  - a suggested change;
  - "Why?" with evidence;
  - Accept, Edit (inline) and Dismiss. Dismiss then offers Undo and "Don't suggest this again", which adds a rule.
- **Your own comments:** click a line number to add one.

The other sub-tabs are On GitHub (the pull request's conversation, then your posted review) and Activity.

## The reply box

- **On a draft tab** it shows that task's question:
  - "Send 3 comments and request changes?";
  - a note when some comments are undecided: those are not sent;
  - a verdict select;
  - Send review, which needs a second click: "post it under your name".
- **From Chat** it offers Open the draft, or Accept all and send.
- **Free text** asks the draft to check something. "Check the migration too" adds a new comment, marked New.

## After sending

The task becomes Sent, with a pill such as "Changes requested". The author replies on GitHub, later asks again, and "Re-review #812" suggests Approve.

## Scenarios (group "Assisted review")

`ar-draft`, `ar-decide`, `ar-own`, `ar-send`, `ar-all` (#815), `ar-rereview` (#809), `ar-ask`, `ar-teach`, `ar-auto`.

Also update the tour to six workspaces and the index lede to "Six workspaces".
