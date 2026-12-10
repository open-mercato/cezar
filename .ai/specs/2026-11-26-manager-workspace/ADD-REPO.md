# Add a repo from the new view (item-5b4756)

The user asked how to add a repo in the new view; before this, only Classic Settings → Add project and
`cezar projects add` could. The new view reuses the cockpit's own Add project menu and dialogs (open a local
folder through the folder browser, clone from GitHub, create a new repo) and their endpoints. Nothing new on
the server.

## Placement, and why

- **Workspace settings › Projects › Add repo** (desktop and phone). Projects is where a workspace's repos are
  listed, added from the known ones and removed, so a brand-new repo belongs on the same block. It is a quiet
  outline button under the list, always there.
- **Say something (desktop modal and phone sheet): "Add a repo" shortcut**, shown only when it helps: the
  target workspace has no repos yet, or the draft reads like adding one ("add the payments repo",
  "clone a repository"). Typing about it is how people ask, so the answer is one tap away there; otherwise
  the composer stays as it was.
- **Phone More › Add a repo to <workspace>**, for the workspace More was opened from (else the active one).
  More already holds that workspace's settings row; the bottom tab bar stays unchanged.

The sidebar was left alone: it lists workspaces and goals, and a repo action there would sit beside every
workspace for something done rarely.

## After adding

The repo joins the workspace on screen through the same `projects` patch Settings writes (`useConnectAddedRepo`
in `packages/web/src/routes/new-view/add-repo.tsx`, which reads the freshest cached workspace), then one toast
confirms: "Added <repo> to <workspace>." A workspace that sees every project only gets the toast. When the
connect fails, the toast says the repo was added but not connected, with the server's reason. The user stays
where they were instead of jumping to the project (the dialogs' `onAdded`).

## Phone

Below `sm` the three dialogs dock to the bottom as a full-width sheet (`ADD_PROJECT_PHONE_SHEET`), at most 90%
of the screen high and scrolling inside. The folder list gets 44px rows and a wider open-folder chevron;
long paths truncate; the footer buttons fill the row.

Prototype: scenario `add-repo` (Workspaces).
