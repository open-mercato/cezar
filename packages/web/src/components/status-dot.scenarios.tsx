import { defineScenarios } from '../../design/types'
import { StatusDot, type StatusDotTone } from './status-dot'

const TONES: ReadonlyArray<{ tone: StatusDotTone; label: string }> = [
  { tone: 'violet', label: 'Running' },
  { tone: 'info', label: 'Waiting on you' },
  { tone: 'pending', label: 'Pending' },
  { tone: 'success', label: 'Done' },
  { tone: 'danger', label: 'Failed' },
  { tone: 'neutral', label: 'Idle' },
]

/** Each tone beside its word, as a status line in a row or a card header shows it. */
function ToneList({ pulse }: { pulse: boolean }) {
  return (
    <ul className="flex flex-col gap-2 text-sm">
      {TONES.map(({ tone, label }) => (
        <li key={tone} className="flex items-center gap-2">
          <StatusDot tone={tone} pulse={pulse && (tone === 'violet' || tone === 'info')} />
          <span>{label}</span>
          <span className="ml-auto font-mono text-xs text-muted-foreground">{tone}</span>
        </li>
      ))}
    </ul>
  )
}

/** The dot inside a meta line, at its real size against muted text. */
function InMetaLine() {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-center gap-1.5 text-meta text-muted-foreground"><StatusDot tone="violet" pulse />Running · widget · 2m</span>
      <span className="flex items-center gap-1.5 text-meta text-muted-foreground"><StatusDot tone="info" pulse />Needs your answer · widget · 14m</span>
      <span className="flex items-center gap-1.5 text-meta text-muted-foreground"><StatusDot tone="danger" />Failed · gadget · 1h</span>
    </div>
  )
}

export default defineScenarios({
  component: 'StatusDot',
  tags: ['status', 'badge'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    { id: 'tones', label: 'Every tone', group: 'Tones', render: () => <ToneList pulse={false} /> },
    { id: 'tones-pulsing', label: 'Running and waiting pulse', group: 'Tones', render: () => <ToneList pulse /> },
    { id: 'meta-line', label: 'In a meta line', group: 'In context', render: () => <InMetaLine /> },
  ],
})
