import type { AutomationEnableInput, AutomationScriptFilesResponse } from '@open-mercato/cezar-api-client'

type ScriptFiles = AutomationScriptFilesResponse['files']
type ProjectFiles = NonNullable<AutomationScriptFilesResponse['projects']>

const pinsOf = (files: ScriptFiles) => files.flatMap(({ path, sha256 }) => sha256 ? [{ path, sha256 }] : [])

export function scriptReviewOf(revision: number, files: ScriptFiles, projects?: ProjectFiles): NonNullable<AutomationEnableInput['scriptReview']> {
  return {
    revision,
    pins: pinsOf(files),
    // A routine across projects: what was shown in each other project is what gets pinned there.
    ...(projects?.length ? { pinsByProject: Object.fromEntries(projects.map((project) => [project.projectId, pinsOf(project.files)])) } : {}),
  }
}

/** A project of a routine across projects could not be read: approval waits until it can. */
export const scriptReviewBlocked = (projects?: ProjectFiles): string | undefined => projects?.find((project) => project.error)?.error

function FileList({ files }: { files: ScriptFiles }) {
  return files.length ? <div className="space-y-1.5">
    {files.map(file => (
      <details key={file.path} className="rounded-md border border-border px-2.5 py-1.5">
        <summary className="cursor-pointer break-all"><span className="font-mono">{file.path}</span>{file.sha256 ? ' · will be pinned' : ' · missing'}</summary>
        {file.content !== undefined ? (
          <><pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-all">{file.content}</pre>{file.truncated ? <p className="text-muted-foreground">First 64 KB shown.</p> : null}</>
        ) : <p className="text-muted-foreground">The file no longer exists.</p>}
      </details>
    ))}
  </div> : <p className="text-muted-foreground">No repository files to pin.</p>
}

export function ScriptReview({ command, files, projects, home }: { command: string; files: ScriptFiles; projects?: ProjectFiles; home?: string }) {
  return (
    <div data-slot="script-review" className="min-w-0 space-y-2 rounded-xl border border-border p-3 text-meta">
      <p className="font-medium">Script to approve</p>
      <pre className="max-h-40 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono whitespace-pre-wrap break-all">{command}</pre>
      <p className="text-muted-foreground">Repository files{projects?.length && home ? ` in ${home}` : ''}</p>
      <FileList files={files} />
      {projects?.map((project) => (
        <div key={project.projectId} data-slot="script-review-project" className="space-y-1.5">
          <p className="text-muted-foreground">Repository files in {project.projectId}</p>
          {project.error ? <p role="alert" className="text-danger">{project.error}</p> : <FileList files={project.files} />}
        </div>
      ))}
    </div>
  )
}
