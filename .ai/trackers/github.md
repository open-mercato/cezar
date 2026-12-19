# Tracker provider: GitHub

This file is the GitHub implementation of the tracker operations contract (see `TEMPLATE.md` for the contract itself). Skills perform issue/PR state management through **named tracker operations** — `**get-issue**`, `**comment-pr**`, and so on — and this file defines what each operation means for GitHub, using the `gh` CLI.

At runtime: `om-setup-agent-pipeline` copies this file into the repository at `.ai/trackers/github.md`, and the config's `tracker` field selects it. When a skill says "tracker operation **get-pr**", execute the command documented under that operation heading in the repo's copy. The repo's copy is authoritative: teams extend or override any operation by editing it, and every skill picks the change up on its next run. An operation not covered by an edit keeps its behavior from this file's text as copied.

## Prerequisites

- `gh` CLI installed and authenticated, and `jq` available (the label guards and several operations parse JSON with it). Verify with the **auth-check** operation before a batch run; fail fast when unauthenticated.
- **Minimum `gh` version: 2.82.1** (released 2025-10-22). Older clients abort every label, assignee, and title/body edit on the retired Projects (classic) API — see the next section. **auth-check** warns when the installed client is older.
- All operations accept an optional `{repo}` (`owner/name`); when omitted, `gh` infers it from the current checkout's git remote. Pass `--repo {owner}/{repo}` explicitly whenever a skill operates on a repository other than the current one.

### Projects (classic) deprecation — the failure that silently leaves a PR unlabeled

GitHub [sunset Projects (classic)](https://github.blog/changelog/2024-05-23-sunset-notice-projects-classic/), and its GraphQL fields (`repository.pullRequest.projectCards`, `repository.issue.projectCards`, `organization.projects`) now answer with an error instead of data. `gh pr edit` and `gh issue edit` reach the API through GraphQL and, on clients older than 2.82.1, request those retired fields **unconditionally** — no `--add-project` flag involved. `gh` treats the error as fatal, so the command exits non-zero **before applying the edit**, printing only:

```text
GraphQL: Projects (classic) is being deprecated in favor of the new Projects experience, see: https://github.blog/changelog/2024-05-23-sunset-notice-projects-classic/. (repository.pullRequest.projectCards)
```

That text reads like a deprecation warning, but the label was never applied and the PR keeps its previous state.

**Diagnose it correctly.** Any operation failing with `Projects (classic) is being deprecated` is reporting a **stale `gh` client**, not a repository or organization misconfiguration: no classic project has to be attached to anything for it to fire, and it is not specific to one repo, one owner, or one token.

**Why this descriptor does not hit it.** Every label, assignee, and title/body mutation below is written against the REST API (`gh api`), which never touches the GraphQL project fields and therefore behaves identically on every client version. That is deliberate — do not "simplify" the guards back to `gh pr edit --add-label`.

**Upgrade the client anyway.** Read paths keep the coupling: `gh issue view` / `gh pr view` without `--json` render the classic project column, and `projectCards` is still offered as a fetchable `--json` field (cli/cli#11769), so a field list that names it errors on any version. Distribution packages lag years behind — Debian bookworm ships 2.23, Ubuntu 2.45, Alpine stable 2.72, all affected — so install from [GitHub's own package repositories](https://github.com/cli/cli/blob/trunk/docs/install_linux.md#recommended-official) or Homebrew rather than the distro's:

```bash
gh --version                                   # must report >= 2.82.1
brew upgrade gh                                # macOS / Linuxbrew
sudo apt update && sudo apt install --only-upgrade gh   # after adding GitHub's apt repo
```

Upstream references: cli/cli#11983 (`gh pr edit` aborts without any project flag), cli/cli#11986 → fixed in [v2.82.1](https://github.com/cli/cli/releases/tag/v2.82.1) ("Fix `gh pr edit` not detecting classic projects feature deprecation"), cli/cli#11992 / #12476 / #12640 (the same error from `gh issue view`; the maintainers' answer is to upgrade), cli/cli#11769 (open: drop `projectCards` as a fetchable field).

## Conventions

- Issue and PR identifiers are numbers; in text they are written `#123`.
- A `--json` field list must never include `projectCards`: it is a Projects (classic) relic that errors on every client version (see above). Request only the fields the calling skill names.
- A PR is linked to the issue it resolves with `Fixes #{issueId}` (or `Closes #{issueId}`) in the PR body; GitHub then closes the issue on merge. To reference without auto-closing, use a plain issue link.
- PRs open as **drafts** when a skill says so; a human (or **mark-pr-ready**) promotes them.
- GitHub ownership is the create-only `refs/om-locks/{kind}-{number}` ref. Acquire it first, then retain run/comment ids and the lock SHA in a `🤖` claim comment, assign when supported, and verify guarded `in-progress` as the second check. Same-login runs still compete. Assignees, labels and legacy active comments remain additional conflict signals. The `ci-monitoring` label is **not** a claim signal — it marks work that is finished and reported while its CI-result follow-up is still owed, and never makes another skill back off.
- Long, multi-line comment bodies are posted with `--body-file` (or a heredoc via process substitution) so formatting is preserved.
- CI status truth comes from **get-pr-checks**; the set of *required* checks comes from **get-required-checks** (branch protection). When branch protection is not readable (404), treat every reported check as required.
- **A short `get-pr-checks` result is not evidence of green.** It reports *check runs*, and a workflow run GitHub has already created contributes no rows until its jobs register — so on a freshly pushed head the list is legitimately partial, and every job still to appear is neither passing nor pending but simply absent. Before concluding "green" or "nothing pending", cross-check the workflow level: **list-runs** on the PR head branch, keep the runs whose `headSha` is the PR head SHA, and count any whose `status` is not `completed` as PENDING. Green requires both — every reported check passing *and* every workflow run at that SHA completed. A workflow that has not been created at all is indistinguishable from one the path filters skipped; that residue is disclosed as pending CI, never resolved by guessing.

## Label guards

Every label mutation goes through an existence guard so a missing label degrades to a logged skip instead of a failure, and `labels.enabled: false` in the config skips label operations entirely.

The guards mutate through the **REST API**, not `gh pr edit` / `gh issue edit`. Those two route through GraphQL, which requests the retired Projects (classic) fields on clients older than 2.82.1 and aborts the whole edit before the label lands (see Prerequisites). REST never touches those fields, so labels apply on any client version. Keep it that way.

```bash
# Target repository: $REPO when a skill addresses another repository (set by repo-info),
# otherwise the current checkout's.
tracker_repo() {
  if [ -n "${REPO:-}" ]; then printf '%s' "$REPO"
  else gh repo view --json nameWithOwner --jq .nameWithOwner; fi
}

label_exists() {
  gh api --paginate "repos/$(tracker_repo)/labels" --jq '.[].name' | grep -Fxq "$1"
}

# PR labels. $1 = label, $2 = PR number.
apply_label() {
  if [ "$LABELS_ENABLED" != "true" ]; then return 0; fi
  if label_exists "$1"; then
    gh api -X POST "repos/$(tracker_repo)/issues/$2/labels" -f "labels[]=$1" >/dev/null
  else
    echo "Skipping label '$1' (not defined in this repo). Create it with: gh label create '$1'"
  fi
}

# Issue labels. GitHub labels issues and PRs through the same /issues/ endpoint, so this
# delegates; it keeps its own name because skills call the guards by name. $1 = label,
# $2 = issue id.
apply_issue_label() { apply_label "$1" "$2"; }

# Removal. $1 = label, $2 = PR or issue number. A label that is not currently applied
# answers 404 — a no-op, not a failure, so removal needs no existence check.
remove_label() {
  if [ "$LABELS_ENABLED" != "true" ]; then return 0; fi
  gh api -X DELETE \
    "repos/$(tracker_repo)/issues/$2/labels/$(printf '%s' "$1" | jq -sRr @uri)" \
    >/dev/null 2>&1 || true
}
remove_issue_label() { remove_label "$1" "$2"; }

# Pipeline labels are mutually exclusive: setting one removes the others first.
# Note the argument order, unchanged: $1 = PR number, $2 = label.
#
# $PIPELINE_LABELS is a space-separated string, and `for label in $PIPELINE_LABELS`
# iterates it once as a single word under zsh, which does not word-split an unquoted
# parameter expansion (setting IFS does not change that; only the non-default
# SH_WORD_SPLIT option does). The competing labels are then never removed and the
# mutual exclusion silently does not hold. Splitting on newlines through `read` behaves
# identically in sh, bash and zsh; the trailing newline from `printf` matters, because
# `read` returns non-zero on an unterminated last line and drops it.
set_pipeline_label() {
  if [ "$LABELS_ENABLED" != "true" ]; then return 0; fi
  printf '%s\n' "$PIPELINE_LABELS" | tr ' ' '\n' | while IFS= read -r label; do
    [ -z "$label" ] && continue
    [ "$label" = "$2" ] && continue
    remove_label "$label" "$1"
  done
  apply_label "$2" "$1"
}
```

Cross-repository targets need no extra flags: `tracker_repo` resolves `$REPO` when a skill set it, and every guard interpolates the result, so the existence check and the mutation always address the same repository.

Read the labels back (`gh pr view {prNumber} --json labels`) whenever the label state gates a later decision — a mutation the guard logged as skipped is a normal outcome, and a run that assumes it landed will branch wrongly.

## Bot assignment limitations

A GitHub App installation token may be unable to assign its own `[bot]` account.
A confirmed assignment restriction permits the skill's bot-assignment fallback:
elect and verify the timestamped claim comment identifying the bot and run/chain,
then retain verified `in-progress` as the second check without assignment. A generic HTTP 403 alone does
not establish this restriction; distinguish endpoint permissions from an
unassignable account. Do not change authentication or request a user token just
to self-assign. Existing claims, label/comment permissions and other gates still
apply; never remove human assignees during bot-claim cleanup.

## Operations

### Identity and repository

#### auth-check
Verify the CLI is authenticated and new enough. → exit status (non-zero when unauthenticated), plus a warning on stdout when the client predates the Projects (classic) fix.
```bash
gh auth status || exit 1

# Clients older than 2.82.1 abort `gh pr edit` / `gh issue edit` on the retired Projects
# (classic) GraphQL fields (see Prerequisites). The guards mutate through REST, so a run
# still works — but read paths stay affected, so warn instead of failing silently.
GH_VERSION=$(gh --version | sed -n '1s/.*gh version \([0-9][0-9.]*\).*/\1/p')
MIN_GH_VERSION=2.82.1
if [ "$(printf '%s\n%s\n' "$MIN_GH_VERSION" "$GH_VERSION" | sort -V | head -n1)" != "$MIN_GH_VERSION" ]; then
  echo "WARNING: gh $GH_VERSION predates $MIN_GH_VERSION — 'gh pr edit'/'gh issue edit' fail on the Projects (classic) deprecation. Upgrade: https://github.com/cli/cli/blob/trunk/docs/install_linux.md#recommended-official"
fi
```
`sort -V` exists on GNU and BSD/macOS `sort`; where it does not, compare `gh --version` against 2.82.1 by inspection and report the same warning.

#### current-user
→ the automation user's login.
```bash
CURRENT_USER=$(gh api user --jq '.login')
```

#### repo-info
→ `owner/name` handle and default branch of the current repository.
```bash
gh repo view --json nameWithOwner,defaultBranchRef
REPO=$(gh repo view --json nameWithOwner --jq '.nameWithOwner')
```

#### default-branch
→ the repository's default branch name (used when the config's `baseBranch` is `"auto"`).
```bash
BASE_BRANCH=$(gh repo view --json defaultBranchRef --jq '.defaultBranchRef.name' 2>/dev/null || true)
[ -z "$BASE_BRANCH" ] && BASE_BRANCH=$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's@^refs/remotes/origin/@@')
[ -z "$BASE_BRANCH" ] && BASE_BRANCH="main"
```

### Issues

#### get-issue
`{issueId}`, field list → issue data. Request only the fields the calling skill names.
```bash
gh issue view {issueId} --repo {owner}/{repo} --json number,title,body,state,author,url,labels,assignees,comments,createdAt,updatedAt
```

#### search-issues
Query (text, `in:title,body`, state) → matching issues. Empty text enumerates issues in that state. The cap defaults to 1000; disclose a result that reaches it as incomplete.
```bash
ISSUE_STATE="{state}"
case "$ISSUE_STATE" in open|closed|all) ;; *) exit 1 ;; esac
ISSUE_QUERY="<query>"
ISSUE_SEARCH_LIMIT=${ISSUE_SEARCH_LIMIT:-1000}
case "$ISSUE_SEARCH_LIMIT" in ''|*[!0-9]*|0) echo "Invalid issue search limit" >&2; exit 1 ;; esac
if [ -n "$ISSUE_QUERY" ]; then
  gh issue list --repo {owner}/{repo} --state "$ISSUE_STATE" --search "$ISSUE_QUERY in:title,body" --json number,title,url,createdAt --limit "$ISSUE_SEARCH_LIMIT"
else
  gh issue list --repo {owner}/{repo} --state "$ISSUE_STATE" --json number,title,url,createdAt --limit "$ISSUE_SEARCH_LIMIT"
fi
```

#### create-issue
Title, body, assignee, labels → created issue URL.
```bash
gh issue create --repo {owner}/{repo} --title "<title>" --assignee <login> --label <labels> --body "<body>"
```

#### close-issue
`{issueId}`, reason, closing comment.
```bash
gh issue close {issueId} --repo {owner}/{repo} --reason completed --comment "<comment>"
```

#### comment-issue
`{issueId}`, body (use a heredoc/body-file for multi-line bodies).
```bash
gh issue comment {issueId} --repo {owner}/{repo} --body "<body>"
```

#### update-issue
`{issueId}`, new title and/or body. Edits the issue's own fields; does not touch labels or assignees (those have their own operations). Pass only what changed; read the body from a file so multi-line content survives.
```bash
gh api -X PATCH repos/{owner}/{repo}/issues/{issueId} -f title="<title>"
gh api -X PATCH repos/{owner}/{repo}/issues/{issueId} -F body=@<file>
```
`gh issue edit {issueId} --title "<title>" --body-file <file>` does the same on `gh` >= 2.82.1 and is fine interactively; older clients fail before writing anything (see Prerequisites), so script the REST form.

#### assign-issue / unassign-issue
```bash
gh api -X POST   repos/{owner}/{repo}/issues/{issueId}/assignees -f "assignees[]=<login>"
gh api -X DELETE repos/{owner}/{repo}/issues/{issueId}/assignees -f "assignees[]=<login>"
```

#### label-issue / unlabel-issue
Always through the guards: `apply_issue_label "<label>" {issueId}` / `remove_issue_label "<label>" {issueId}`.

#### get-issue-comment
Comment id → body, author, URL.
```bash
gh api repos/{owner}/{repo}/issues/comments/{commentId} --jq '{body,user:.user.login,url:.html_url}'
```

#### list-issue-comments
`{issueId or prNumber}` → conversation comments (PR conversation comments are issue comments on GitHub).
```bash
gh api --paginate repos/{owner}/{repo}/issues/{number}/comments --jq '.[] | {id,user:.user.login,body,createdAt:.created_at,updatedAt:.updated_at}'
```

#### update-comment
`{commentId}`, new body → rewrite an existing conversation comment in place (works for issue and PR conversation comments alike). This is how marker-idempotent comments (label rationale, verification, claim take-overs) are updated on re-runs: find your `🤖 …` marker via **list-issue-comments**, then update that comment instead of posting a new one. Use a body file so multi-line bodies survive.
```bash
gh api -X PATCH repos/{owner}/{repo}/issues/comments/{commentId} -F body=@<path>
```

#### get-lock

`{kind}` (`issue` or `pr`), `{item}` → `null` for an absent exact lock, or
`{ref,sha,repo,kind,item,runId,actor,createdAt}`. The authoritative GitHub lock is
`refs/om-locks/{kind}-{item}`. Its SHA points to an otherwise empty metadata
commit using the configured base's existing tree, with no branch/history edits.
The commit message binds the unique run id and actor; a base SHA alone cannot
identify two runs sharing a bot login. `createdAt` comes from the server commit
metadata, not a comment timestamp. Unknown/malformed refs and failed reads block.
Load these helpers before **acquire-lock** or **release-lock**:

```bash
gh_lock_target() {
  case "$1" in issue|pr) ;; *) return 1 ;; esac
  case "$2" in ''|*[!0-9]*) return 1 ;; esac
  LOCK_REPO=$(tracker_repo) || return 1
  LOCK_REF="refs/om-locks/$1-$2"
}
gh_get_lock() {
  gh_lock_target "$1" "$2" || return 1
  lock_refs=$(gh api "repos/$LOCK_REPO/git/matching-refs/om-locks/$1-$2") || return 1
  lock_entry=$(printf '%s' "$lock_refs" | jq -c --arg ref "$LOCK_REF" '
    if type != "array" then error("Invalid ref list") else
    [.[] | select(.ref == $ref)] | if length == 0 then null
    elif length == 1 and .[0].object.type == "commit" then .[0]
    else error("Ambiguous lock ref") end end') || return 1
  if [ "$lock_entry" = "null" ]; then printf 'null\n'; return 0; fi
  lock_sha=$(printf '%s' "$lock_entry" | jq -er '.object.sha | select(test("^[0-9a-f]{40}$"))') || return 1
  lock_commit=$(gh api "repos/$LOCK_REPO/git/commits/$lock_sha") || return 1
  printf '%s' "$lock_commit" | jq -ce --arg repo "$LOCK_REPO" --arg kind "$1" --arg item "$2" --arg ref "$LOCK_REF" --arg sha "$lock_sha" '
    .committer.date as $created |
    .message | select(startswith("om-claim-v1\n")) | ltrimstr("om-claim-v1\n") | fromjson |
    select(.repo == $repo and .kind == $kind and .item == $item and
      (.runId | type == "string" and length > 0) and
      (.actor | type == "string" and length > 0) and ($created | type == "string")) |
    . + {ref:$ref,sha:$sha,createdAt:$created}'
}
gh_get_lock "{kind}" "{number}"
```

#### acquire-lock

`{kind}`, `{item}`, unique run id, authenticated actor, resolved base SHA →
`{status: acquired|owned|conflict, lock: <get-lock result>}`. On GitHub this is
mandatory, including for unassignable bots and PRs in split-provider setups.
Requires contents-write and authenticated Git transport for eventual release.
Never switch to comments on 403/422/transport errors: an existing ref is a
conflict only after an exact successful read proves its owner. Reconcile an
uncertain POST through **get-lock** before retrying. No labels/assignment/comment
candidate or work is produced by a losing fresh run.

```bash
gh_acquire_lock() {
  # kind, item, run id, authenticated actor, configured base SHA
  gh_lock_target "$1" "$2" || return 1
  case "$3" in ''|*[!A-Za-z0-9._-]*) return 1 ;; esac
  [ -n "$4" ] || return 1
  printf '%s' "$5" | grep -Eq '^[0-9a-f]{40}$' || return 1
  lock_before=$(gh_get_lock "$1" "$2") || return 1
  if [ "$lock_before" != "null" ]; then
    printf '%s' "$lock_before" | jq --arg run "$3" --arg actor "$4" '
      {status:(if .runId == $run and .actor == $actor then "owned" else "conflict" end),lock:.}'
    return 0
  fi
  lock_tree=$(gh api "repos/$LOCK_REPO/git/commits/$5" --jq '.tree.sha') || return 1
  lock_message=$(jq -cn --arg repo "$LOCK_REPO" --arg kind "$1" --arg item "$2" --arg run "$3" --arg actor "$4" '
    "om-claim-v1\n" + ({repo:$repo,kind:$kind,item:$item,runId:$run,actor:$actor}|tojson)') || return 1
  lock_created=$(jq -n --argjson message "$lock_message" --arg tree "$lock_tree" --arg parent "$5" '
    {message:$message,tree:$tree,parents:[$parent]}' |
    gh api -X POST "repos/$LOCK_REPO/git/commits" --input -) || return 1
  lock_proposed=$(printf '%s' "$lock_created" | jq -er '.sha | select(test("^[0-9a-f]{40}$"))') || return 1
  # Create-only POST is the ownership decision; never PATCH/update an existing ref.
  if gh api -X POST "repos/$LOCK_REPO/git/refs" -f "ref=$LOCK_REF" -f "sha=$lock_proposed" >/dev/null 2>&1; then
    lock_posted=true
  else
    lock_posted=false
  fi
  lock_after=$(gh_get_lock "$1" "$2") || return 1
  [ "$lock_after" != "null" ] || return 1
  printf '%s' "$lock_after" | jq --arg run "$3" --arg actor "$4" --arg sha "$lock_proposed" --arg posted "$lock_posted" '
    {status:(if .sha == $sha and .runId == $run and .actor == $actor then "acquired"
      elif .runId == $run and .actor == $actor then "owned"
      elif $posted == "false" then "conflict" else error("Lock replaced after creation") end),lock:.}'
}
gh_acquire_lock "{kind}" "{number}" "$CLAIM_RUN_ID" "$CURRENT_USER" "$BASE_SHA"
```

Persist the returned lock SHA plus run id before comment/label writes; reconcile
the same run on resume. A metadata commit created by a losing contender may be
unreferenced and garbage-collected; it contains no secrets or new project content.

#### release-lock

`{kind}`, `{item}`, exact expected lock SHA, expected owner run id/actor → delete
only that exact ref. Normal callers pass their own verified identity; recovery
passes the observed previous owner only after the shared stale/force/UI recovery
authorization checks. Keep the lock while cleaning up owned labels and marking
the comment released; delete the ref last. A loser never calls this operation.

```bash
gh_release_lock() (
  # kind, item, expected SHA, expected owner's run id and actor
  gh_lock_target "$1" "$2" || exit 1
  printf '%s' "$3" | grep -Eq '^[0-9a-f]{40}$' || exit 1
  lock_current=$(gh_get_lock "$1" "$2") || exit 1
  [ "$lock_current" != "null" ] || { printf 'absent\n'; exit 0; }
  printf '%s' "$lock_current" | jq -e --arg sha "$3" --arg run "$4" --arg actor "$5" '
    .sha == $sha and .runId == $run and .actor == $actor' >/dev/null || exit 1
  lock_url=$(gh repo view "$LOCK_REPO" --json url --jq .url) || exit 1
  # Git's explicit expected-SHA lease is atomic compare-and-delete. REST DELETE
  # has no expected-SHA condition and can remove a successor during recovery.
  lock_temp=$(mktemp -d) || exit 1
  trap 'rm -rf "$lock_temp"' EXIT
  git init --bare -q "$lock_temp" || exit 1
  git -C "$lock_temp" push --porcelain --force-with-lease="$LOCK_REF:$3" "$lock_url.git" ":$LOCK_REF" || exit 1
  lock_remaining=$(gh_get_lock "$1" "$2") || exit 1
  if [ "$lock_remaining" = "null" ]; then printf 'released\n'
  elif printf '%s' "$lock_remaining" | jq -e --arg sha "$3" '.sha != $sha' >/dev/null; then
    printf 'released; successor retained\n'
  else exit 1; fi
)
gh_release_lock "{kind}" "{number}" "$CLAIM_LOCK_SHA" "$CLAIM_RUN_ID" "$CURRENT_USER"
```

This narrowly scoped lease-deletion is authorized lock housekeeping, never a
force-push of project branches. Resolve the target repository's GitHub URL as
above rather than assuming `origin` is the target. Use a temporary bare repository
so release works outside a checkout and does not invoke the caller's worktree hooks.
Global Git policy, transport authentication and server hooks still apply. Do not change credentials,
remove hooks or retry with an unconditional REST DELETE when Git transport fails.
Absent is idempotent; a changed SHA/owner blocks and preserves the successor.

#### get-claim-reset

`{kind}`, `{item}` → latest tracker-audited human `claim-reset` label application
as `{id,createdAt,actor}`, or `null` if none. Read every event page, including past
applications after label removal. Verify the event actor is a human permitted to
manage item labels; bot applications and comment/body text never authorize reset.
A failed/unsupported audit read is not `null`: stop recovery and report the gap.
This cutoff permanently retires claim comments created strictly before it;
same-second/unknown timestamps are uncertain and remain blocking. It does not
relax QA, merge, scheduler reservations or command/process isolation.

```bash
gh_get_claim_reset() {
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  reset_pages=$(gh api --paginate --slurp "repos/$(tracker_repo)/issues/$1/events?per_page=100") || return 1
  printf '%s' "$reset_pages" | jq -e 'type == "array" and all(.[]; type == "array")' >/dev/null || return 1
  reset_event=$(printf '%s' "$reset_pages" | jq '
    [ .[][] | select(.event == "labeled" and .label.name == "claim-reset" and .actor.type == "User") ]
    | sort_by(.created_at, .id) | .[-1] // null') || return 1
  if [ "$reset_event" = "null" ]; then printf 'null\n'; return 0; fi
  reset_actor=$(printf '%s' "$reset_event" | jq -r '.actor.login') || return 1
  case "$reset_actor" in ''|*[!A-Za-z0-9-]*) return 1 ;; esac
  reset_permission=$(gh api "repos/$(tracker_repo)/collaborators/$reset_actor/permission") || return 1
  printf '%s' "$reset_permission" | jq -e '
    (.permission == "admin" or .permission == "write" or .permission == "maintain" or .permission == "triage")
    or (.user.permissions | .admin == true or .maintain == true or .push == true or .triage == true)' >/dev/null || return 1
  printf '%s' "$reset_event" | jq '{id: (.id | tostring), createdAt: .created_at, actor: .actor.login}'
}
gh_get_claim_reset "{number}"
```

The platform event plus repository-permission read proves human label authority.
A label still present is an operator-visible recovery breadcrumb, not a permanent
bypass. Removing it does not revive retired claims; remove and reapply to request
a later reset. Never apply this label automatically.

#### claim-winner

`{kind}`, `{item}`, `LIVE_CLAIM_IDS` (JSON array of comment handles from a complete
fresh **list-issue-comments** read, selected by the skill's live/stale policy) →
`{id,user,body}` for the lowest server creation-order candidate, or `null` when
none is visible. Missing/unreadable/incomplete data is an error, never an empty
success. Require the caller's own id in the fresh candidate set before proceeding.
Ignore explicitly `released`/`withdrawn` comments even if passed as live. Do not
filter by actor: two contenders may share one bot account. Numeric ids compare
numerically; opaque ids use creation time then stable id. The caller repeats the
read/election and performs the post-label ownership check; this is not atomic.

```bash
gh_claim_winner() {
  # $1 = item number; $2 = LIVE_CLAIM_IDS as JSON string handles.
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  printf '%s' "$2" | jq -e 'type == "array" and all(.[]; type == "string")' >/dev/null || return 1
  claim_pages=$(gh api --paginate --slurp "repos/$(tracker_repo)/issues/$1/comments?per_page=100") || return 1
  printf '%s' "$claim_pages" | jq -e 'type == "array" and all(.[]; type == "array")' >/dev/null || return 1
  printf '%s' "$claim_pages" | jq --argjson live "$2" '
    [ .[][] | select((.id | tostring) as $id | $live | index($id))
      | select((.body | test("(?m)^Claim-State: (released|withdrawn)\\r?$")) | not)
      | {id: (.id | tostring), user: .user.login, body} ]
    | sort_by(.id | [length, .]) | .[0] // null'
}
gh_claim_winner "{number}" "$LIVE_CLAIM_IDS"
```

All comment pages are read before ranking. Preserve REST numeric ids as string
handles at the operation boundary (do not substitute GraphQL node ids).

#### withdraw-claim

`{kind}`, `{item}`, `{commentId}`, full terminal body file, expected authenticated
actor and `Claim-Run` → rewrite only that run's original candidate through **update-comment**,
then read it back through **list-issue-comments**. Retain its legacy first line,
marker and run id; change `Claim-State: active` to `withdrawn` (loser) or `released`
(owner after cleanup), with the reason/winner. Before writing, verify exact item,
comment id, authenticated author and run id; a mismatch stops cleanup. Do not
edit a foreign candidate or delete its label. Return the same id and verified
terminal state; failed update/read-back is a blocker. Never fall back to a new
comment leaving the old active candidate in place.

### Pull requests

#### get-pr
`{prNumber}`, field list → PR data. Request only the fields the calling skill names; the full field set skills use:
```bash
gh pr view {prNumber} --json number,title,url,body,state,author,isDraft,baseRefName,baseRefOid,headRefName,headRefOid,headRepository,headRepositoryOwner,isCrossRepository,maintainerCanModify,mergeable,mergeStateStatus,reviewDecision,labels,latestReviews,reviews,commits,files,assignees,comments,mergedAt,mergeCommit,closingIssuesReferences,createdAt,closedAt,additions,changedFiles
```

#### list-prs
State/search filters, field list, limit → PRs.
```bash
gh pr list --state open --json number,title,url,author,labels,reviewDecision,mergeable,mergeStateStatus,headRefName,baseRefName,updatedAt,isDraft,assignees --limit 100
gh pr list --state merged --search "merged:>=${SINCE_DATE}" --json number,title,url,body,author,createdAt,mergedAt,mergeCommit,baseRefName,headRefName,closingIssuesReferences,labels --limit {limit}
gh pr list --state closed --search "closed:>=${SINCE_DATE} is:unmerged" --json number,createdAt,title,url,body,author,closedAt,baseRefName,headRefName,closingIssuesReferences,labels --limit {limit}
```

#### search-prs
Free-text query (for example an issue reference) and state → matching PRs.
```bash
gh search prs --repo {owner}/{repo} "#{issueId}" --state open --json number,title,url,state
```

#### create-pr
Base branch, draft flag, title, body → PR.
```bash
gh pr create --repo {owner}/{repo} --base "$BASE_BRANCH" --draft --title "<title>" --body "<body>"
PR_URL=$(gh pr view --json url --jq .url)
PR_NUMBER=$(gh pr view --json number --jq .number)
```

#### update-pr
`{prNumber}`, new title and/or new body → the PR's own title/body rewritten in place (not a comment), e.g. describing what a PR actually ships once its scope changed. Pass whichever of title / body changed; omit the other. Read the body from a file so multi-line content survives.
```bash
gh api -X PATCH repos/{owner}/{repo}/pulls/{prNumber} -f title="<title>"
gh api -X PATCH repos/{owner}/{repo}/pulls/{prNumber} -F body=@<path>
```
`gh pr edit {prNumber} --title … --body-file …` does the same on `gh` >= 2.82.1. On older clients it exits non-zero with the Projects (classic) error and writes nothing (see Prerequisites) — which reads like a no-op, so script the REST form above.

#### close-pr
`{prNumber}` → close without merging; preserve the head branch, linked issues,
title and body. Post/update the caller's evidence note before calling. A fresh
**get-pr** must confirm `CLOSED` and no merge before reporting success; an
already merged PR is never reported as closed-obsolete.
```bash
gh api -X PATCH repos/{owner}/{repo}/pulls/{prNumber} -f state=closed
```

#### comment-pr
`{prNumber}`, body. For long structured comments:
```bash
gh pr comment {prNumber} --body-file <path-or-process-substitution>
```

#### attach-image-evidence
`{prNumber}`, a markdown comment body (without the images), a `{slug}` (e.g. `pr-{prNumber}`), and a list of local PNG paths → post one comment with the images embedded **inline**, and return the comment URL.

GitHub does not accept image bytes through the comment API, so make the images referenceable first. For a **public** repo, upload them to a dedicated **slash-free** evidence branch (never the change's own branch) via the Contents API and reference `raw.githubusercontent.com` URLs — those render inline in comments:

```bash
OWNER_REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
EVIDENCE_BRANCH="qa-evidence-{slug}"                 # slash-free: some raw URLs 404 on slashed refs
DEFAULT_BRANCH=$(gh repo view --json defaultBranchRef --jq .defaultBranchRef.name)

# create the evidence branch if missing (branched from the default branch head)
gh api "repos/${OWNER_REPO}/git/refs/heads/${EVIDENCE_BRANCH}" >/dev/null 2>&1 || {
  SHA=$(gh api "repos/${OWNER_REPO}/git/refs/heads/${DEFAULT_BRANCH}" --jq .object.sha)
  gh api -X POST "repos/${OWNER_REPO}/git/refs" -f ref="refs/heads/${EVIDENCE_BRANCH}" -f sha="$SHA" >/dev/null
}

# upload each image. An image-sized base64 string blows the shell arg limit, so it
# must never touch a command line — write it to a temp file and let `jq --rawfile`
# read it into the JSON body, which `gh api --input -` sends over stdin. Pass the
# existing blob sha to overwrite on re-runs.
BODY_IMAGES=""
for img in <image-paths>; do
  path="{slug}/$(basename "$img")"
  base64 < "$img" | tr -d '\n' > /tmp/ev-content.b64            # portable across GNU/BSD; no newlines
  existing=$(gh api "repos/${OWNER_REPO}/contents/${path}?ref=${EVIDENCE_BRANCH}" --jq .sha 2>/dev/null || true)
  jq -n --rawfile c /tmp/ev-content.b64 --arg m "qa evidence {slug}" --arg b "$EVIDENCE_BRANCH" --arg s "$existing" \
     'if $s == "" then {message:$m,branch:$b,content:$c} else {message:$m,branch:$b,content:$c,sha:$s} end' \
     | gh api -X PUT "repos/${OWNER_REPO}/contents/${path}" --input - >/dev/null
  url="https://raw.githubusercontent.com/${OWNER_REPO}/${EVIDENCE_BRANCH}/${path}"
  BODY_IMAGES="${BODY_IMAGES}\n![$(basename "$img")](${url})"
done

# assemble the comment (caller's body + the image markdown) and post it
{ cat <body-file>; printf "%b" "$BODY_IMAGES"; } | gh pr comment {prNumber} --body-file -
gh pr view {prNumber} --json url --jq .url
```

Fallbacks: for a **private** repo the raw URLs need auth and will not render — post the comment with the image links plus the local artifact paths and note that inline rendering is unavailable (a private-visibility limit), rather than failing. When even the evidence branch cannot be pushed (no write access), degrade to listing the artifact paths in the comment. Never store evidence on the change's own branch, and never force-push.

#### assign-pr / unassign-pr
Assignees live on the shared `/issues/` endpoint for PRs too — `{prNumber}` is the path segment.
```bash
gh api -X POST   repos/{owner}/{repo}/issues/{prNumber}/assignees -f "assignees[]=<login>"
gh api -X DELETE repos/{owner}/{repo}/issues/{prNumber}/assignees -f "assignees[]=<login>"
```

#### label-pr / unlabel-pr
Always through the guards: `apply_label "<label>" {prNumber}` / `set_pipeline_label {prNumber} "<label>"` for the mutually exclusive pipeline group; direct removal: `remove_label "<label>" {prNumber}`.

#### get-pr-diff
`{prNumber}` → full diff, or the changed-file list with `--name-only`.
```bash
gh pr diff {prNumber}
gh pr diff {prNumber} --name-only
```

#### get-pr-files
`{prNumber}` → changed files with per-file status (added/modified/removed), paginated.
```bash
gh api "repos/{owner}/{repo}/pulls/{prNumber}/files" --paginate --jq '.[] | {path: .filename, status: .status}'
```

#### get-pr-author-association
`{prNumber}` → `{login, association}`, normalized from GitHub's `author_association`. GitHub reports `COLLABORATOR` for anyone with explicit repository access who is not an organization member, so on an organization-owned repository that is an `outside-collaborator`. `FIRST_TIMER` (first PR anywhere on GitHub) folds into `first-time-contributor`, and `MANNEQUIN` folds into `none`.
```bash
gh api "repos/{owner}/{repo}/pulls/{prNumber}" --jq '{login: .user.login, association: (
  .author_association as $a | .base.repo.owner.type as $t |
  if $a == "OWNER" then "owner"
  elif $a == "MEMBER" then "member"
  elif $a == "COLLABORATOR" then (if $t == "Organization" then "outside-collaborator" else "collaborator" end)
  elif $a == "CONTRIBUTOR" then "contributor"
  elif $a == "FIRST_TIME_CONTRIBUTOR" or $a == "FIRST_TIMER" then "first-time-contributor"
  else "none" end)}'
```

#### get-label-events
`{prNumber}`, `{label}` → the complete label history of that one label on the PR, every page read, as a JSON array sorted oldest first: `[{label, action: "labeled"|"unlabeled", actor: {login, isBot}, createdAt}]`. `isBot` is `true`/`false` when the host says, else `null`. An unreadable or partial history is an error (non-zero exit), never `[]`. Consumers (the review gate in `om-review-pr`, `om-auto-review-pr`, `om-auto-merge-buddy`) use it to verify who added an acceptance label; a descriptor without this operation makes them fail closed (no acceptance).
```bash
gh_get_label_events() {
  case "$1" in ''|*[!0-9]*) return 1 ;; esac
  case "$2" in ''|*[!A-Za-z0-9._:/-]*) return 1 ;; esac
  label_pages=$(gh api --paginate --slurp "repos/$(tracker_repo)/issues/$1/events?per_page=100") || return 1
  printf '%s' "$label_pages" | jq -ce --arg label "$2" 'if type == "array" and all(.[]; type == "array") then [.[][] | select((.event == "labeled" or .event == "unlabeled") and .label.name == $label) | {label: .label.name, action: .event, actor: {login: (.actor.login // ""), isBot: (if .actor.type == null then null else .actor.type == "Bot" end)}, createdAt: .created_at}] | sort_by(.createdAt) else error("unreadable label history") end'   # label-events normalizer
}
gh_get_label_events "{prNumber}" "{label}"
```

#### get-collaborator-permission
`{login}` → `{login, permission}` for that account on this repository, `permission` normalized to `admin`, `maintain`, `write`, `triage`, `read` or `none`. A failed or ambiguous read is an error (non-zero exit), never a guessed level. Consumers treat an error as "not core" (fail closed). Used by the review gate only when `prTriage.coreTeamFile` is `null`.
```bash
gh_get_collaborator_permission() {
  case "$1" in ''|*[!A-Za-z0-9-]*) return 1 ;; esac
  perm_json=$(gh api "repos/$(tracker_repo)/collaborators/$1/permission") || return 1
  printf '%s' "$perm_json" | jq -ce --arg login "$1" '{"admin": "admin", "maintain": "maintain", "write": "write", "triage": "triage", "read": "read", "none": "none"} as $known | (if (.role_name | type) == "string" and $known[.role_name] != null then .role_name else .permission end) as $p | if ($p | type) != "string" then error("unreadable permission") else {login: $login, permission: ($known[$p] // error("unknown permission"))} end'   # permission normalizer
}
gh_get_collaborator_permission "{login}"
```
GitHub's `role_name` distinguishes `maintain` and `triage`; the legacy `permission` field folds them into `write` and `read`. An organization custom repository role reports its own name in `role_name`, so the read falls back to the base level in `permission`. Bot accounts (`*[bot]`) are not looked up: consumers rule them out before the permission check.

#### checkout-pr
`{prNumber}` → the PR's head available locally (needed for cross-repository fork PRs where the head branch cannot be fetched from `origin`).
```bash
gh pr checkout {prNumber} --recurse-submodules=no
```

#### review-pr
`{prNumber}`, verdict (approve / request changes), body.
```bash
gh pr review {prNumber} --approve --body "<body>"
gh pr review {prNumber} --request-changes --body "<body>"
```
GitHub rejects self-approval (reviewing your own PR); surface that instead of working around it.

#### merge-pr
`{prNumber}`; squash is the default merge strategy. `--auto` merges when checks pass; `--delete-branch` only when asked.
```bash
gh pr merge {prNumber} --squash
gh pr merge {prNumber} --squash --match-head-commit "<headRefOid>" --admin   # head-SHA guard + bypass-protection
```
`--match-head-commit` refuses the merge when a newer commit landed after the caller's gate.
`--admin` requests a bypass as the authenticated actor. The actor must have
bypass rights for the applicable repository branch protection and rulesets.
A repository ruleset can grant bypass to selected roles, teams or GitHub Apps.
An installation token acts as the app, even when an administrator launched the
run. Use the verified configured merge actor and surface GitHub's reason if
it refuses. Consult [GitHub's ruleset bypass documentation](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository).
The only permitted retry is one plain guarded squash (`--match-head-commit`
without `--admin`) after a missing-bypass-permission refusal when the caller's
documented flow allows it and the host's requirements can hold. A refusal that
identifies an outstanding required review must be surfaced as a host review
blocker for the caller. A fresh guarded attempt after a verified change in the
blocking facts is evaluated under the caller's normal finish gates.

#### mark-pr-ready
Promote a draft PR.
```bash
gh pr ready {prNumber}
```

#### get-pr-checks
`{prNumber}` → CI check runs with name, state, and link.
```bash
gh pr checks {prNumber} --json name,state,link
```

#### get-required-checks
Base branch → the set of required status checks. A 404 means branch protection is not readable — treat all reported checks as required.
```bash
gh api repos/{owner}/{repo}/branches/{baseRefName}/protection/required_status_checks --jq '.contexts[]' 2>/dev/null
```

#### get-pr-comment / get-review-comment
Conversation comment id (`issuecomment-<id>` links) vs inline review comment id (`discussion_r<id>` links) → body, author, URL.
```bash
gh api repos/{owner}/{repo}/issues/comments/{commentId} --jq '{body,user:.user.login,url:.html_url}'
gh api repos/{owner}/{repo}/pulls/comments/{commentId} --jq '{body,user:.user.login,url:.html_url}'
```

#### list-review-comments
`{prNumber}` → every inline review comment on the diff (the conversation comments come from **list-issue-comments**; these are the ones anchored to a file and line).
```bash
gh api --paginate repos/{owner}/{repo}/pulls/{prNumber}/comments \
  --jq '.[] | {id,user:.user.login,path,line:(.line // .original_line),body,url:.html_url,reply_to:.in_reply_to_id}'
```
REST does not expose a thread's resolved state (that lives in GraphQL's review threads), so treat every returned comment as potentially open and judge it against the current diff. `reply_to` is non-null on replies, which is what lets you reconstruct a thread. Consumers treat an unavailable operation as "inline feedback out of reach", not as a failure: they fall back to review bodies plus conversation comments and state the gap in their report.

### CI runs

CI status for a *PR* comes from **get-pr-checks** / **get-required-checks** above. The operations here address CI runs directly — needed when working from a bare branch, or when a failure diagnosis needs the actual logs.

#### list-runs
Branch (or head SHA) → recent workflow runs with id, workflow name, status, and conclusion.
```bash
gh run list --branch {branch} --limit 20 --json databaseId,workflowName,name,status,conclusion,headSha,url,createdAt
```

#### get-run
Run id → status, conclusion, and per-job breakdown.
```bash
gh run view {runId} --json status,conclusion,workflowName,headSha,url,jobs
```

#### get-run-failed-logs
Run id → the log output of failed steps only. This is the primary diagnosis input for CI failures.
```bash
gh run view {runId} --log-failed
```

#### rerun-failed
Run id → re-execute only the failed jobs of that run. Use to disambiguate flaky failures before changing any code.
```bash
gh run rerun {runId} --failed
```

#### approve-pending-runs
Head SHA → approve every workflow run on that commit that is waiting for maintainer approval (`conclusion` `action_required` — GitHub holds runs from first-time or outside contributors until a maintainer approves them). Prints the approved run ids. An empty result with exit status 0 means nothing was waiting. A listing or approval failure returns nonzero even when some approvals succeeded. Approving lets the contributor's workflow code run with this repository's CI, so callers approve only on a PR a human has authorized for automation (an `automerge` label, or the repository's `ci.approveHeldRunsOnReview` opt-in on a head `om-auto-review-pr` has just reviewed) and read the diff's workflow changes first.

**Reviewed-SHA binding:** `sha-bound` — every approval names a run id GitHub created for `{headSha}`, and the listing re-checks each run's `head_sha`, so a push made after the caller's head check gets new runs that stay held. `om-auto-review-pr` releases automatically only through operations that declare `sha-bound`.
```bash
(
  runs=$(gh api --paginate "repos/{owner}/{repo}/actions/runs?head_sha={headSha}&status=action_required&per_page=100" \
    --jq '.workflow_runs[] | select(.head_sha == "{headSha}") | .id') || exit 1
  failed=0
  while IFS= read -r run; do
    [ -n "$run" ] || continue
    if gh api -X POST "repos/{owner}/{repo}/actions/runs/$run/approve" >/dev/null; then
      printf '%s\n' "$run"
    else
      failed=1
    fi
  done <<EOF
$runs
EOF
  exit "$failed"
)
```

#### watch-run
Run id → block until the run completes, exiting non-zero on failure. Prefer this over sleep-polling; fall back to periodic **get-run** when watching is unavailable.
```bash
gh run watch {runId} --exit-status
```

### Labels

#### list-labels
→ all label names defined in the repo. Paginated, so repositories with large taxonomies are not truncated the way a fixed `gh label list --limit` is.
```bash
gh api --paginate repos/{owner}/{repo}/labels --jq '.[].name'
```

#### create-label
Name, color, description. Never delete, rename, or recolor existing labels.
```bash
gh label create <name> --color <hex> --description "<description>"
```

#### ensure-label-taxonomy
Create every label from the config's taxonomy that does not exist yet (used by `om-setup-agent-pipeline`; skip ones that already exist per **list-labels**):
```bash
gh label create review            --color 0366d6 --description "Ready for code review"
gh label create changes-requested --color b60205 --description "Reviewer requested changes"
gh label create qa                --color fbca04 --description "Manual QA in progress"
gh label create qa-failed         --color b60205 --description "Manual QA failed"
gh label create merge-queue       --color 0e8a16 --description "Approved, ready to merge"
gh label create blocked           --color b60205 --description "Blocked by a dependency"
gh label create do-not-merge      --color b60205 --description "Hard merge block"
gh label create bug               --color d73a4a --description "Bug fix"
gh label create feature           --color a2eeef --description "New capability"
gh label create refactor          --color cfd3d7 --description "No behavior change"
gh label create security          --color b60205 --description "Security-relevant change"
gh label create dependencies      --color 0366d6 --description "Dependency update"
gh label create documentation     --color 0075ca --description "Docs only"
gh label create needs-qa          --color fbca04 --description "Requires manual QA before merge"
gh label create skip-qa           --color 0e8a16 --description "Low risk, QA not required"
gh label create qa-approved       --color 0e8a16 --description "Manual QA passed"
gh label create qa-self-verified  --color c5def5 --description "Self-QA exception used"
gh label create in-progress       --color c5def5 --description "An automated skill is working on this"
gh label create claim-reset      --color e4e669 --description "Human-only: retire older stalled claims after stopping the runner"
gh label create ci-monitoring     --color d4c5f9 --description "Work complete and reported; agent is watching CI results"
gh label create do-not-close      --color c5def5 --description "Humans only: never auto-close this issue"
gh label create "${AUTOFIX_LABEL:-cez-autofix}" --color 5319e7 --description "Human-confirmed issue ready for the configured autofix worker"
gh label create "${AUTOMERGE_LABEL:-automerge}" --color 5319e7 --description "Human-confirmed: drive this PR to merge once every gate is green"
gh label create automerge-signal-1-cr --color 1d76db --description "om-auto-merge-buddy: code review signal holds for the current head"
gh label create automerge-signal-2-qa --color 1d76db --description "om-auto-merge-buddy: QA signal holds for the current head"
gh label create automerge-signal-3-ci --color 1d76db --description "om-auto-merge-buddy: CI signal holds for the current head"
gh label create automerge-signal-3-passes-local-ci-checks --color 1d76db --description "automerge mode: local CI passed on the current head; no host check failed"
gh label create automerge-blocked --color b60205 --description "om-auto-merge-buddy parked this PR; a human removes this label to retry"
gh label create priority-low      --color e4e669 --description "Cosmetic or follow-up work"
gh label create priority-medium   --color fbca04 --description "Ordinary bug or feature"
gh label create priority-high     --color d93f0b --description "Release-blocking"
gh label create priority-extreme  --color b60205 --description "Outage or security incident"
gh label create risk-low          --color 0e8a16 --description "Isolated, low blast radius"
gh label create risk-medium       --color fbca04 --description "Ordinary change with tests"
gh label create risk-high         --color b60205 --description "Wide blast radius, review deeply"
```
