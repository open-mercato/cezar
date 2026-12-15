import { useState } from 'react'

import { defineScenarios } from '../../design/types'
import { ScheduleEditor, type ScheduleValue } from './schedule-editor'

// A fixed clock keeps the next-runs list stable in contact sheets: Mon 4 Jan 2027, 08:00 UTC.
const NOW = Date.UTC(2027, 0, 4, 8, 0)

function Live({ initial, allowOnce = true }: { initial: ScheduleValue; allowOnce?: boolean }) {
  const [value, setValue] = useState(initial)
  return (
    <div className="max-w-[680px] p-4">
      <ScheduleEditor value={value} onChange={setValue} machineTimeZone="Europe/Warsaw" allowOnce={allowOnce} now={NOW} />
    </div>
  )
}

export default defineScenarios({
  component: 'ScheduleEditor',
  tags: ['form', 'input', 'editor'],
  scenarios: [
    { id: 'weekdays-twice', label: 'Weekdays at 09:00 and 17:30', group: 'Builder', render: () => <Live initial={{ schedules: [{ type: 'weekdays', hour: 9, minute: 0 }, { type: 'cron', expr: '30 17 * * 1-5' }] }} /> },
    { id: 'last-day', label: 'Last day of the month', group: 'Builder', render: () => <Live initial={{ schedules: [{ type: 'cron', expr: '0 18 L * *' }] }} /> },
    { id: 'every-15', label: 'Every 15 minutes in work hours', group: 'Builder', render: () => <Live initial={{ schedules: [{ type: 'cron', expr: '*/15 9-17 * * 1-5' }] }} /> },
    { id: 'once', label: 'Once', group: 'Builder', render: () => <Live initial={{ schedules: [{ type: 'once', date: '2027-01-12', hour: 23, minute: 0 }] }} /> },
    { id: 'pinned-zone', label: 'Pinned to New York', group: 'Time zone', render: () => <Live initial={{ schedules: [{ type: 'daily', hour: 9, minute: 0 }], timeZone: 'America/New_York' }} /> },
    { id: 'custom-cron', label: 'Cron the builder cannot show', group: 'Cron', render: () => <Live initial={{ schedules: [{ type: 'cron', expr: '0 9 1 * 1' }] }} /> },
    { id: 'too-often', label: 'Runs too often', group: 'Refused', render: () => <Live initial={{ schedules: [{ type: 'cron', expr: '* * * * *' }] }} /> },
    { id: 'never', label: 'Never runs', group: 'Refused', render: () => <Live initial={{ schedules: [{ type: 'cron', expr: '0 9 30 2 *' }] }} /> },
    { id: 'job', label: 'Manager job (no Once)', group: 'Manager job', render: () => <Live allowOnce={false} initial={{ schedules: [{ type: 'hours', every: 4 }] }} /> },
  ],
})
