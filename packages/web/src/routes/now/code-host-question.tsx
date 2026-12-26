import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ForgeSetting } from '@open-mercato/cezar-api-client'
import { detectCodeHost } from '@/api/client'
import { useCodeHost } from '@/api/code-host'
import { queryKeys, useUpdateProject } from '@/api/queries'
import { Button } from '@/components/ui/button'

export function CodeHostQuestion({ projectId }: { projectId: string }) {
  const { data } = useCodeHost()
  const client = useQueryClient()
  const key = queryKeys.codeHost()
  const update = useUpdateProject()
  const check = useMutation({
    mutationFn: () => detectCodeHost(true, undefined, key[0]),
    onSuccess: () => { void client.invalidateQueries({ queryKey: key, exact: true }) },
  })
  if (data?.question !== 'ask' || !data.remote) return null
  const { host } = data.remote
  const choose = (forge: ForgeSetting) => update.mutate({ id: projectId, forge, rememberForgeFor: host }, {
    onSuccess: () => { void client.invalidateQueries({ queryKey: queryKeys.codeHost() }) },
  })
  const disabled = update.isPending || check.isPending
  const error = update.error ?? check.error
  return (
    <section aria-label="Code host" data-slot="code-host-question" className="mx-3 mt-3 rounded-lg border border-border bg-card p-3 md:mx-6">
      <h2 className="break-words text-ui font-medium">What runs on {host}?</h2>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => choose({ kind: 'gitlab', host })}>GitLab</Button>
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => choose({ kind: 'github', host })}>GitHub</Button>
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => choose({ kind: 'none' })}>Neither</Button>
        <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => check.mutate()}>Check again</Button>
      </div>
      {error ? <p role="alert" className="mt-2 text-meta text-danger">{error.message}</p> : null}
    </section>
  )
}
