import { ChevronRightIcon, FileIcon, FolderIcon, ImageIcon } from 'lucide-react'
import { createContext, useContext, useMemo, useState } from 'react'

import { CommentCount } from '@/components/comment-count'
import { cn } from '@/lib/utils'

import { isJunkPath, partitionJunk, type TreeDir, type TreeFile } from './file-tree'
import { JunkFold } from './junk-fold'
import { isImagePath } from './worktree-files'

/**
 * The Changes tab's file tree (spec #390: "file tree (left, folders collapsible, per-file ±)").
 * Pure presentation over `buildFileTree`'s data — clicking a file tells the parent, which
 * scrolls the diff; the tree itself owns nothing but its collapse state.
 */
export function ChangesTree({
  root,
  selected,
  onSelect,
  commentCounts = NO_COMMENTS,
  githubCounts = NO_COMMENTS,
}: {
  root: TreeDir
  selected: string | null
  onSelect: (path: string) => void
  /** Drafted line comments per file path (the self-review flow) — shown on the file's row, and
   *  summed on a COLLAPSED folder, whose files' own counts are hidden. */
  commentCounts?: ReadonlyMap<string, number>
  /** The task PR's GitHub review comments per file path, counted and summed the same way. */
  githubCounts?: ReadonlyMap<string, number>
}) {
  const counts = useMemo(() => ({ own: commentCounts, github: githubCounts }), [commentCounts, githubCounts])
  return (
    <CommentCountsContext.Provider value={counts}>
    <nav data-slot="changes-tree" aria-label="Changed files" className="min-w-0 text-ui">
      <ul className="flex flex-col gap-px">
        {root.dirs.map((dir) => (
          <DirNode key={dir.path} dir={dir} depth={0} selected={selected} onSelect={onSelect} />
        ))}
        <FileRows files={root.files} depth={0} selected={selected} onSelect={onSelect} />
      </ul>
    </nav>
    </CommentCountsContext.Provider>
  )
}

const NO_COMMENTS: ReadonlyMap<string, number> = new Map()
/** Context rather than one more prop down the recursion — only the leaf badges read it. */
const CommentCountsContext = createContext<{ own: ReadonlyMap<string, number>; github: ReadonlyMap<string, number> }>({
  own: NO_COMMENTS,
  github: NO_COMMENTS,
})

function dirCommentCount(dir: TreeDir, counts: ReadonlyMap<string, number>): number {
  let total = 0
  for (const file of dir.files) total += counts.get(file.path) ?? 0
  for (const child of dir.dirs) total += dirCommentCount(child, counts)
  return total
}

/** ±12/−3 in miniature — the tree's per-row counts (the aggregate label lives in the toolbar). */
function Counts({ adds, dels }: { adds: number; dels: number }) {
  return (
    <span className="shrink-0 font-mono text-meta font-medium tabular-nums">
      {adds > 0 ? <span className="text-success">+{adds}</span> : null}
      {adds > 0 && dels > 0 ? ' ' : null}
      {dels > 0 ? <span className="text-danger">−{dels}</span> : null}
    </span>
  )
}

function DirNode({
  dir,
  depth,
  selected,
  onSelect,
}: {
  dir: TreeDir
  depth: number
  selected: string | null
  onSelect: (path: string) => void
}) {
  const [open, setOpen] = useState(true)
  // Only while collapsed: an open folder's files show their own counts, so a total here would
  // just repeat them. Collapsed, it is the one place that says the folder holds comments.
  const counts = useContext(CommentCountsContext)
  const comments = open ? 0 : dirCommentCount(dir, counts.own)
  const githubComments = open ? 0 : dirCommentCount(dir, counts.github)
  return (
    <li>
      <button
        type="button"
        data-slot="tree-dir"
        data-path={dir.path}
        data-state={open ? 'open' : 'closed'}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left text-muted-foreground hover:bg-muted hover:text-foreground"
        style={{ paddingLeft: `${6 + depth * 14}px` }}
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
        />
        <FolderIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate font-medium">{dir.name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
          <CommentCount count={comments} />
          <CommentCount count={githubComments} variant="github" />
          <Counts adds={dir.adds} dels={dir.dels} />
        </span>
      </button>
      {open ? (
        <ul className="flex flex-col gap-px">
          {dir.dirs.map((child) => (
            <DirNode key={child.path} dir={child} depth={depth + 1} selected={selected} onSelect={onSelect} />
          ))}
          <FileRows files={dir.files} depth={depth + 1} selected={selected} onSelect={onSelect} />
        </ul>
      ) : null}
    </li>
  )
}

/** One folder's files: source rows first, then the junk (images, binaries, OS cruft) muted and,
 *  when there are many, folded — see `JunkFold`. Both lists keep the tree's alphabetical order. */
function FileRows({
  files,
  depth,
  selected,
  onSelect,
}: {
  files: TreeFile[]
  depth: number
  selected: string | null
  onSelect: (path: string) => void
}) {
  const { source, junk } = partitionJunk(files, (file) => isJunkPath(file.path, file.binary))
  return (
    <>
      {source.map((file) => (
        <FileNode key={file.path} file={file} depth={depth} selected={selected} onSelect={onSelect} />
      ))}
      <JunkFold count={junk.length} depth={depth} forceOpen={junk.some((file) => file.path === selected)}>
        {junk.map((file) => (
          <FileNode key={file.path} file={file} depth={depth} junk selected={selected} onSelect={onSelect} />
        ))}
      </JunkFold>
    </>
  )
}

/** The status tint mirrors the diff cards' badges: added grows, deleted shrinks. */
const statusTone: Partial<Record<TreeFile['status'], string>> = {
  added: 'text-success',
  deleted: 'text-danger',
}

function FileNode({
  file,
  depth,
  junk = false,
  selected,
  onSelect,
}: {
  file: TreeFile
  depth: number
  /** De-emphasised: an image, a binary, OS cruft — listed, but in the tertiary ink. */
  junk?: boolean
  selected: string | null
  onSelect: (path: string) => void
}) {
  const active = selected === file.path
  const counts = useContext(CommentCountsContext)
  const comments = counts.own.get(file.path) ?? 0
  const githubComments = counts.github.get(file.path) ?? 0
  const Icon = isImagePath(file.path) ? ImageIcon : FileIcon
  return (
    <li>
      <button
        type="button"
        data-slot="tree-file"
        data-path={file.path}
        data-junk={junk ? 'true' : undefined}
        aria-current={active ? 'true' : undefined}
        onClick={() => onSelect(file.path)}
        className={cn(
          'flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1.5 py-1 text-left hover:bg-muted',
          active
            ? 'bg-muted font-medium text-foreground'
            : junk
              ? 'text-soft-foreground hover:text-muted-foreground'
              : 'text-muted-foreground hover:text-foreground',
        )}
        style={{ paddingLeft: `${24 + depth * 14}px` }}
      >
        <Icon aria-hidden="true" className={cn('size-3.5 shrink-0', !junk && statusTone[file.status])} />
        <span className="min-w-0 truncate">{file.name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
          <CommentCount count={comments} />
          <CommentCount count={githubComments} variant="github" />
          <Counts adds={file.adds} dels={file.dels} />
        </span>
      </button>
    </li>
  )
}
