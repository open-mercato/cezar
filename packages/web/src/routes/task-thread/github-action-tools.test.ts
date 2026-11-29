import { describe, expect, it } from 'vitest'
import type { UiToolItem } from '@open-mercato/cezar-api-client'
import { githubActionObservations } from './github-action-tools'

const shell = (command: string | string[], extras?: Partial<UiToolItem>): UiToolItem => ({
  kind: 'tool', id: 'shell', name: 'Bash', toolKind: 'execute', title: 'Ran shell',
  status: 'completed', input: { command }, ...extras,
})

describe('GitHub Actions observations from tool calls', () => {
  it('reads the result from the watch and jq view command used in the chat', () => {
    const command = "gh run watch 46237733064 --exit-status --interval 30 >/dev/null 2>&1; gh run view 46237733064 --json conclusion,jobs -q '.conclusion, [.jobs[]|[.name,.conclusion]]'"
    expect(githubActionObservations(shell(['/bin/zsh', '-lc', command], {
      output: 'failure\n[["lint","success"],["tests","failure"]]',
    }))).toMatchObject([
      { id: '46237733064', kind: 'watch' },
      { id: '46237733064', kind: 'view', result: {
        conclusion: 'failure', jobs: [{ name: 'lint', conclusion: 'success' }, { name: 'tests', conclusion: 'failure' }],
      } },
    ])
  })

  it('requires a concrete dispatch result and ignores a declined tool', () => {
    const command = 'gh workflow run ci.yml --ref feature'
    expect(githubActionObservations(shell(command, { output: 'Successfully requested workflow_dispatch' }))).toEqual([])
    expect(githubActionObservations(shell(command, {
      output: 'https://github.com/acme/demo/actions/runs/123\n',
    }))).toMatchObject([{ id: '123', repo: 'acme/demo', kind: 'dispatch', workflow: 'ci.yml' }])
    expect(githubActionObservations(shell('gh run watch 123', { status: 'declined' }))).toEqual([])
  })

  it('ignores command fragments from quoted text, comments and unrelated IDs', () => {
    const command = "echo 'see; gh run watch 555'; # gh run view 42\ncd worktree && gh run view -R acme/demo 123 --json status,jobs"
    expect(githubActionObservations(shell(command, {
      output: '{"databaseId":999,"status":"completed","conclusion":"success"}',
    }))).toEqual([{ id: '123', repo: 'acme/demo', kind: 'view', result: undefined }])
    expect(githubActionObservations(shell('gh run view 42 --job 123'))).toEqual([])
    expect(githubActionObservations(shell('gh run watch "$RUN_ID"'))).toEqual([])
  })

  it('can read a settled watch without extra requests, without inheriting a compound shell exit code', () => {
    expect(githubActionObservations(shell('gh run watch 123 --exit-status', {
      status: 'failed',
      output: "X Run Test Suite (123) completed with 'failure'\n",
      exitCode: 1,
    }))[0]?.result).toEqual({ workflowName: 'Test Suite', status: 'completed', conclusion: 'failure' })
    expect(githubActionObservations(shell('gh run watch 123 --exit-status', { exitCode: 0 }))[0]?.result)
      .toEqual({ status: 'completed', conclusion: 'success' })
    expect(githubActionObservations(shell('gh run watch 123 --exit-status; echo done', { exitCode: 0 }))[0]?.result)
      .toBeUndefined()
  })
})
