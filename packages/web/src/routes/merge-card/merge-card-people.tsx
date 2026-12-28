import { CheckIcon, ChevronRightIcon, ClockIcon, MessageSquareIcon, UsersIcon, XIcon, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { GithubPrPeople } from '@open-mercato/cezar-api-client'

import { Dialog, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { GithubAvatar } from '@/routes/github/github-avatar'
import { labelChipStyle } from '@/routes/github/github-filter'
import { SheetContent } from '@/routes/manager/manager-approval'

import { labelWords, reviewWords } from './merge-card-model'

type Reviewer = GithubPrPeople['reviewers'][number]

const STATE: Record<Reviewer['state'], { word: string; icon: LucideIcon; className: string }> = {
  'changes-requested': { word: 'Changes requested', icon: XIcon, className: 'text-danger-strong' },
  waiting: { word: 'Waiting', icon: ClockIcon, className: 'text-pending-strong' },
  commented: { word: 'Commented', icon: MessageSquareIcon, className: 'text-muted-foreground' },
  approved: { word: 'Approved', icon: CheckIcon, className: 'text-success-strong' },
}

/**
 * Who opened the PR, where its review stands and how many labels it has, on one line; the full list
 * is one tap away, in a sheet on a phone and a popover elsewhere. `brief` leaves only the author,
 * beside a status message that needs the room.
 */
export function AuthorLine({ people, number, phone, brief = false, disabled = false, roomy = false }: { people: GithubPrPeople; number: number; phone: boolean; brief?: boolean; disabled?: boolean; /** A full-size target of its own row. */ roomy?: boolean }) {
  const [open, setOpen] = useState(false)
  const onOpenChange = (next: boolean) => { if (!next || !disabled) setOpen(next) }
  const { author, reviewers, labels } = people
  const review = reviewWords(reviewers)
  const trigger = (
    <button type="button" disabled={disabled} data-slot="merge-card-people" aria-label={`People and labels: by ${[author.login, review, labels.length > 0 ? labelWords(labels.length) : 'no labels'].join(', ')}`}
      className={cn('relative inline-flex min-w-0 items-center rounded-md text-label whitespace-nowrap text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
        // A finger needs more than the line's own 20px, without moving anything.
        phone ? 'h-5 after:absolute after:-inset-x-1.5 after:-top-3.5 after:-bottom-2' : '-my-1 h-7 px-2 hover:bg-muted hover:text-foreground data-[state=open]:bg-muted',
        roomy && 'm-0 h-8 rounded-lg px-2 after:hidden hover:bg-muted max-md:h-11 pointer-coarse:h-11',
        brief && 'shrink-0')}>
      <GithubAvatar url={author.avatarUrl} login={author.login} />
      <span data-slot="merge-card-author" title={author.login} className={cn('ml-1.5 min-w-0 truncate font-medium text-foreground', phone ? 'max-w-[7.5rem]' : 'max-w-[11rem]')}>{author.login}</span>
      {brief ? null : (
        <>
          <Dot /><span className="min-w-0 truncate">{review}</span>
          {labels.length > 0 ? <><Dot /><span className="shrink-0">{labelWords(labels.length)}</span></> : null}
          <ChevronRightIcon aria-hidden="true" className="ml-0.5 size-3.5 shrink-0 opacity-70" />
        </>
      )}
    </button>
  )
  if (phone) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogTrigger asChild>{trigger}</DialogTrigger>
        <SheetContent data-slot="merge-card-people-list" showCloseButton>
          <DialogHeader className="pr-8 text-left">
            <DialogTitle>People and labels</DialogTitle>
            <DialogDescription className="sr-only">Pull request #{number}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto overscroll-contain"><PeopleList people={people} /></div>
        </SheetContent>
      </Dialog>
    )
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent side={roomy ? 'bottom' : 'top'} align={roomy ? 'start' : 'end'} aria-label={`People and labels of #${number}`} data-slot="merge-card-people-list" className="max-h-[min(26rem,70dvh)] w-72 overflow-y-auto px-3.5 py-3">
        <PeopleList people={people} />
      </PopoverContent>
    </Popover>
  )
}

const Dot = () => <span aria-hidden="true" className="mx-1.5 shrink-0">·</span>

function PeopleList({ people: { author, reviewers, labels } }: { people: GithubPrPeople }) {
  const approved = reviewers.filter((reviewer) => reviewer.state === 'approved').length
  return (
    <div className="flex min-w-0 flex-col gap-2.5 text-ui">
      <Group label="Author"><Person person={author} /></Group>
      <Group label="Reviewers" aside={reviewers.length > 0 ? `${approved} of ${reviewers.length} approved` : undefined}>
        {reviewers.length === 0 ? <p className="text-muted-foreground">No reviewers</p> : (
          <ul className="flex flex-col">
            {reviewers.map((reviewer, index) => {
              const { word, icon: Icon, className } = STATE[reviewer.state]
              return (
                <li key={reviewer.team ? `team:${index}` : reviewer.login} data-slot="merge-card-reviewer" data-state={reviewer.state} className="flex min-w-0 items-center gap-2">
                  <Person person={reviewer} team={reviewer.team} />
                  <span className={cn('ml-auto inline-flex shrink-0 items-center gap-1 text-label', className)}><Icon aria-hidden="true" className="size-3.5" />{word}</span>
                </li>
              )
            })}
          </ul>
        )}
      </Group>
      <Group label="Labels" aside={labels.length > 0 ? String(labels.length) : undefined}>
        {labels.length === 0 ? <p className="text-muted-foreground">No labels</p> : (
          <ul className="flex flex-wrap gap-1.5">
            {labels.map((label) => <li key={label.name} data-slot="merge-card-label" style={labelChipStyle(label.color)} className="max-w-full rounded-full border px-1.5 py-px text-micro font-medium wrap-anywhere">{label.name}</li>)}
          </ul>
        )}
      </Group>
    </div>
  )
}

function Group({ label, aside, children }: { label: string; aside?: string | undefined; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h3 className="flex items-baseline gap-2 text-label font-semibold text-soft-foreground">{label}{aside ? <span className="ml-auto font-normal">{aside}</span> : null}</h3>
      {children}
    </section>
  )
}

function Person({ person, team }: { person: { login: string; avatarUrl?: string | undefined }; team?: true | undefined }) {
  return (
    <span className="flex min-h-7 min-w-0 items-center gap-2">
      {team && !person.avatarUrl ? <UsersIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> : <GithubAvatar url={person.avatarUrl} login={person.login} />}
      <span className="min-w-0 wrap-anywhere">{person.login}</span>
    </span>
  )
}
