import { FileCode2Icon } from 'lucide-react'
import { useState } from 'react'

import {
  attachScriptsRepo,
  detachScriptsRepo,
  migrateRoutineScripts,
  pullScriptsRepo,
  pushScriptsRepo,
  setScriptsAutoPush,
  useRoutineScripts,
  useScriptsMutation,
} from '@/api/routine-scripts'
import { CenteredState } from '@/components/centered-state'
import { LoadingState, SettingsSkeleton } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/toaster'
import { gitStatusText } from '@/routes/new-view/routine-scripts-ui'
import { CardNote, FormRow, SettingsCard } from './form-row'

/** Settings › Scripts: where routine scripts are kept and the git repository they push to. The scripts themselves live on Routines › Scripts. */

// The store is one repository for the machine; the boot project answers for it.
const PROJECT = 'default'
const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : 'That did not work')
const report = (done: string) => ({
  onSuccess: (result: { ok: boolean; error?: string }) => toast(result.ok ? (result.error ? `${done} ${result.error}` : done) : result.error ?? 'That did not work', result.ok && !result.error ? undefined : { tone: 'danger' }),
  onError: (cause: unknown) => toast(errorText(cause), { tone: 'danger' }),
})

export function ScriptsSection() {
  const scripts = useRoutineScripts(PROJECT, { fresh: true })
  const [kind, setKind] = useState<'remote' | 'local'>('remote')
  const [target, setTarget] = useState('')
  const [branch, setBranch] = useState('')
  const attach = useScriptsMutation(() => attachScriptsRepo(PROJECT, { kind, target, ...(branch.trim() ? { branch: branch.trim() } : {}) }))
  const detach = useScriptsMutation(() => detachScriptsRepo(PROJECT))
  const push = useScriptsMutation(() => pushScriptsRepo(PROJECT))
  const pull = useScriptsMutation(() => pullScriptsRepo(PROJECT))
  const autoPush = useScriptsMutation((on: boolean) => setScriptsAutoPush(PROJECT, on))
  const migrate = useScriptsMutation((ids: string[]) => migrateRoutineScripts(PROJECT, ids))

  if (scripts.isPending) return <LoadingState label="Loading scripts…"><SettingsSkeleton /></LoadingState>
  if (scripts.isError) return <CenteredState icon={<FileCode2Icon />} tone="danger" heading="h2" title="Scripts did not load" subtitle={scripts.error.message} />
  const { dir, commits, git, files, routines } = scripts.data
  const inProject = routines.filter((routine) => routine.refs.some((ref) => ref.kind === 'project' && ref.exists))
  const status = gitStatusText(git)
  const busy = attach.isPending || detach.isPending || push.isPending || pull.isPending || autoPush.isPending

  return (
    <div className="flex flex-col gap-4" data-slot="scripts-settings">
      <SettingsCard title="Where scripts live" description="Every routine script is kept here with its history, so a reset, a branch switch or a removed task worktree cannot lose it.">
        <FormRow label="Folder" description={`${files.length} ${files.length === 1 ? 'file' : 'files'}, ${commits} ${commits === 1 ? 'saved version' : 'saved versions'}. A tests/ folder can sit beside the project folders.`}>
          <code className="font-mono text-meta">{dir}</code>
        </FormRow>
        {inProject.length ? (
          <FormRow label="Scripts still in this project" description={`${inProject.length === 1 ? '1 routine runs' : `${inProject.length} routines run`} a script from the project folder or a task worktree.`} slot="scripts-settings-migrate">
            <Button size="sm" variant="outline" disabled={migrate.isPending} onClick={() => migrate.mutate([inProject.map((routine) => routine.id)], {
              onSuccess: (result) => toast(result.failed.length ? `Moved ${result.moved.length}; ${result.failed[0]!.error}` : `Moved ${result.moved.length} into cezar’s scripts.`, result.failed.length ? { tone: 'danger' } : undefined),
              onError: (cause) => toast(errorText(cause), { tone: 'danger' }),
            })}>Move them here</Button>
          </FormRow>
        ) : null}
        <CardNote>Stored in ~/.cezar</CardNote>
      </SettingsCard>

      <SettingsCard title="Git repository" description="Optional. Each change is committed; with a repository attached it is pushed there too." slot="scripts-settings-git">
        {git ? (
          <>
            <FormRow label={git.kind === 'local' ? 'Local folder' : 'Remote'} description={<span className={status.tone === 'warn' ? 'text-warning' : undefined}>{status.text}</span>}>
              <code className="max-w-72 truncate font-mono text-meta">{git.target}</code>
            </FormRow>
            <FormRow label="Branch"><code className="font-mono text-meta">{git.branch}</code></FormRow>
            <FormRow label="Push after every change" htmlFor="scripts-autopush">
              <Switch id="scripts-autopush" checked={git.autoPush} disabled={busy} onCheckedChange={(on) => autoPush.mutate([on], report(on ? 'Pushing after every change.' : 'Push by hand from here.'))} />
            </FormRow>
            <div className="flex flex-wrap gap-2 px-4 py-3">
              <Button size="sm" variant="outline" disabled={busy} onClick={() => push.mutate([], report('Pushed.'))}>Push now</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => pull.mutate([], report('Up to date with the repository.'))}>Pull</Button>
              <span className="flex-1" />
              <Button size="sm" variant="danger-ghost" disabled={busy} onClick={() => detach.mutate([], {
                onSuccess: () => toast('Detached. Scripts and their history stay in ~/.cezar/scripts.'),
                onError: (cause) => toast(errorText(cause), { tone: 'danger' }),
              })}>Detach</Button>
            </div>
          </>
        ) : (
          <form className="flex flex-col gap-3 px-4 py-3" onSubmit={(event) => {
            event.preventDefault()
            attach.mutate([], report('Attached and pushed.'))
          }}>
            <div className="flex gap-1" role="radiogroup" aria-label="Repository kind">
              <Button type="button" size="sm" role="radio" aria-checked={kind === 'remote'} variant={kind === 'remote' ? 'outline' : 'ghost'} onClick={() => setKind('remote')}>Remote URL</Button>
              <Button type="button" size="sm" role="radio" aria-checked={kind === 'local'} variant={kind === 'local' ? 'outline' : 'ghost'} onClick={() => setKind('local')}>Local folder</Button>
            </div>
            <Input aria-label={kind === 'remote' ? 'Remote URL' : 'Local folder'} placeholder={kind === 'remote' ? 'git@example.com:you/scripts.git' : '~/code/scripts'} value={target} onChange={(event) => setTarget(event.target.value)} />
            <Input aria-label="Branch" placeholder={`Branch (default ${kind === 'remote' ? 'main' : 'cezar-scripts'})`} value={branch} onChange={(event) => setBranch(event.target.value)} />
            <p className="text-meta text-muted-foreground">{kind === 'local' ? 'A git repository on this computer; scripts go to their own branch there.' : 'cezar pushes with your own git credentials.'}</p>
            <div><Button type="submit" size="sm" disabled={busy || !target.trim()}>Attach</Button></div>
          </form>
        )}
      </SettingsCard>
    </div>
  )
}
