import { Link } from 'react-router'

import { useProjects } from '@/api/queries'

import { NEW_VIEW_WELCOME } from './paths'
import { SaySomethingButton } from './say-something-button'

/**
 * Desktop first run with no workspace (item-7d3375: no home page): one sentence and the same Say
 * something button. Sending makes the workspace; the step-by-step setup stays one link away.
 */
export function SayFirstRun() {
  const projects = useProjects().data
  const repo = projects?.projects.find((project) => project.id === projects.bootProject)?.name ?? 'this repository'
  return (
    <div data-slot="say-first-run" className="flex h-full items-center justify-center p-6">
      <div className="flex max-w-[420px] flex-col items-center gap-3 text-center">
        <h1 className="m-0 text-[17px] font-semibold">Nothing here yet</h1>
        <p className="m-0 text-muted-foreground">Say what you want done in <b className="text-foreground">{repo}</b>. cezar sets up a workspace for this repository and starts on it.</p>
        <SaySomethingButton className="mt-1 w-[220px]" />
        <span className="text-label text-soft-foreground">or <Link to={NEW_VIEW_WELCOME} className="text-muted-foreground underline decoration-foreground/30 underline-offset-2 hover:text-foreground">set up a workspace step by step</Link></span>
      </div>
    </div>
  )
}
