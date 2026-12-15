import type { AutomationEnableInput, AutomationScriptFilesResponse } from '@open-mercato/cezar-api-client'

type ScriptFiles = AutomationScriptFilesResponse['files']

export function scriptReviewOf(revision: number, files: ScriptFiles): NonNullable<AutomationEnableInput['scriptReview']> {
  return { revision, pins: files.flatMap(({ path, sha256 }) => sha256 ? [{ path, sha256 }] : []) }
}

export function ScriptReview({ command, files }: { command: string; files: ScriptFiles }) {
  return (
    <div data-slot="script-review" className="min-w-0 space-y-2 rounded-xl border border-border p-3 text-meta">
      <p className="font-medium">Script to approve</p>
      <pre className="max-h-40 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono whitespace-pre-wrap break-all">{command}</pre>
      {files.length ? <div className="space-y-1.5">
        <p className="text-muted-foreground">Repository files</p>
        {files.map(file => (
          <details key={file.path} className="rounded-md border border-border px-2.5 py-1.5">
            <summary className="cursor-pointer break-all"><span className="font-mono">{file.path}</span>{file.sha256 ? ' · will be pinned' : ' · missing'}</summary>
            {file.content !== undefined ? (
              <><pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-all">{file.content}</pre>{file.truncated ? <p className="text-muted-foreground">First 64 KB shown.</p> : null}</>
            ) : <p className="text-muted-foreground">The file no longer exists.</p>}
          </details>
        ))}
      </div> : <p className="text-muted-foreground">No repository files to pin.</p>}
    </div>
  )
}
