import { BrandLockup } from '@/components/brand-mark'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

import { defineScenarios } from '../../../design/types'
import { NewViewPill, TryNewViewMenuItem } from './new-view-pill'

/** The new view's sidebar header: brand on the left, the pill on the right. */
function Header() {
  return (
    <div className="flex max-w-[280px] items-center gap-2 px-3.5 pt-4 pb-3">
      <BrandLockup />
      <NewViewPill className="ml-auto" />
    </div>
  )
}

/** Classic's footer `⋯` popover, open on its "Try new view" entry. */
function MoreMenu() {
  return (
    <div className="h-40 p-2">
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger asChild>
          <button type="button" className="text-meta text-muted-foreground">⋯</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <TryNewViewMenuItem />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export default defineScenarios({
  component: 'NewViewPill',
  tags: ['badge', 'menu', 'header'],
  widths: [375, 1280],
  scenarios: [
    { id: 'header-pill', label: 'Header pill', group: 'New view', render: () => <Header /> },
    { id: 'try-new-view', label: 'Try new view menu item', group: 'Classic', render: () => <MoreMenu /> },
  ],
})
