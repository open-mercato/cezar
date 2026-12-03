import { BotIcon, ChevronRightIcon, ListChecksIcon, PlusIcon, RepeatIcon, SearchIcon, SettingsIcon, SlidersHorizontalIcon, SmartphoneIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { useHostTransport } from '@/api/host-usage'
import { useSetupAvailability } from '@/api/new-view-setup'
import { usePhones } from '@/api/phones'
import { useHealth } from '@/api/queries'
import { openCommandPalette } from '@/components/command-palette'
import { PhoneHostUsageWidget } from '@/components/host-usage-widget'
import { CONNECT_PHONE_HREF } from '@/components/phones-summary'
import { phoneIconState } from '@/components/relay-status'
import { ThemeToggle } from '@/components/theme-toggle'

import { NewViewPage } from './new-view-shell'
import { useWorkspaces } from './new-view-sidebar'
import { NEW_VIEW_SETUP, NEW_VIEW_TASKS, NEW_VIEW_WELCOME, workspaceSettingsPath } from './paths'
import { activePhoneWorkspace } from './phone-navigation'
import { useSwitchView } from './view-preference'

// Prototype `.pmore`: one row per destination, a hairline under each, a chevron on the right
// (the Classic switch, an action rather than a destination, goes without).
const ROW = 'flex min-h-12 w-full items-center gap-3 border-b border-border px-1 py-3 text-left text-lead outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50'

function Row({ icon, children, to, onClick, slot, chevron = true }: { icon: ReactNode; children: ReactNode; to?: string; onClick?: () => void; slot?: string; chevron?: boolean }) {
  const body = (
    <>
      <span className="text-muted-foreground [&>svg]:size-[18px]">{icon}</span>
      <span className="min-w-0 flex-1">{children}</span>
      {chevron ? <ChevronRightIcon className="size-4 text-soft-foreground" aria-hidden="true" /> : null}
    </>
  )
  return to ? (
    <Link to={to} className={ROW} data-slot={slot}>{body}</Link>
  ) : (
    <button type="button" className={ROW} onClick={onClick} data-slot={slot}>{body}</button>
  )
}

/**
 * The phone's More tab (prototype `phoneMore()`): the way back to Classic first, this machine's
 * meters, then everything the desktop sidebar's footer and ⚙ menu hold, and the theme.
 */
export function PhoneMore() {
  const switchView = useSwitchView()
  // F7's review: offer the setup only while it can run.
  const setupOn = useSetupAvailability() === 'on'
  // The meters sample this computer; a hosted cockpit reads them from Settings instead.
  const local = useHostTransport() === 'local'
  // Settings hides its phones section without pairing (`CEZ_RELAY=0`), so the row would land elsewhere.
  const phonePairing = useHealth().data?.capabilities.phonePairing === true
  const phones = usePhones(phonePairing).data
  const paired = (phones?.phones.length ?? 0) > 0
  const phoneState = phoneIconState(phones)
  const { workspaces } = useWorkspaces()
  const workspace = activePhoneWorkspace(workspaces)
  return (
    <NewViewPage title="More" slot="new-view-more-tab">
      <Row icon={<ListChecksIcon aria-hidden="true" />} onClick={() => switchView('classic')} slot="more-switch-classic" chevron={false}>
        <span className="block font-semibold">Switch to Classic view</span>
        <span className="block text-label text-muted-foreground">You can come back any time</span>
      </Row>
      {local ? (
        <div className="border-b border-border px-1 py-3" data-slot="more-host">
          <p className="mb-1.5 text-label text-soft-foreground">This machine</p>
          <PhoneHostUsageWidget />
        </div>
      ) : null}
      <Row icon={<ListChecksIcon aria-hidden="true" />} to={NEW_VIEW_TASKS}>All tasks</Row>
      <Row icon={<BotIcon aria-hidden="true" />} to="/settings/global/agents">Agents and accounts</Row>
      <Row icon={<SearchIcon aria-hidden="true" />} onClick={() => openCommandPalette()}>Search everything</Row>
      {workspace ? (
        <Row icon={<SlidersHorizontalIcon aria-hidden="true" />} to={workspaceSettingsPath(workspace.id)}>Settings for {workspace.name}</Row>
      ) : null}
      <Row icon={<SettingsIcon aria-hidden="true" />} to="/settings/global">Global settings</Row>
      <Row icon={<PlusIcon aria-hidden="true" />} to={NEW_VIEW_WELCOME}>New workspace</Row>
      {phonePairing ? (
        <Row icon={<SmartphoneIcon aria-hidden="true" />} to={CONNECT_PHONE_HREF} slot="more-phone">
          <span className="block">{paired ? 'Your phone' : 'Connect a phone'}</span>
          {phones ? <span className="block text-label text-muted-foreground" data-slot="more-phone-status">{phoneState.summary}</span> : null}
        </Row>
      ) : null}
      {setupOn ? <Row icon={<RepeatIcon aria-hidden="true" />} to={NEW_VIEW_SETUP} slot="more-setup">First-visit setup</Row> : null}
      <div className="mt-4 px-1">
        <p className="mb-2 text-label text-soft-foreground">Theme</p>
        <ThemeToggle full />
      </div>
    </NewViewPage>
  )
}
