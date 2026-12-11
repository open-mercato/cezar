import { ChevronRightIcon, PlusIcon } from 'lucide-react'

import { useWorkspaceConfig } from '@/api/queries'
import { DeviceAvatar } from '@/components/device-avatar'
import { isCezarShell, shellRequest } from '@/lib/phone-app'

/**
 * The CezarBot shell owns the paired servers and pairing (switcher spec, parent task 2fb255e3):
 * the page names only its own server and opens the native list, whose "Connect another cezar"
 * starts the existing QR/code pairing. Outside the shell there is one server and nothing to switch.
 */
export const SERVERS_URL = 'cezar://servers'

export const openServers = () => shellRequest.open(SERVERS_URL)

export function useServerSwitching(): { available: boolean; name: string | undefined } {
  const name = useWorkspaceConfig().data?.computerName
  return { available: isCezarShell(), name }
}

const ROW = 'flex min-h-[52px] w-full items-center gap-3 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50'

/** Top of the phone's Workspaces list (item-dfdb84): the server you are on, then the way to another. */
export function PhoneServerSwitcher() {
  const { available, name } = useServerSwitching()
  if (!available) return null
  return (
    <section aria-label="Server" data-slot="phone-server-switcher" className="mb-3 border-b border-border">
      <button type="button" className={ROW} onClick={openServers} data-slot="phone-server-current" aria-label={name ? `Switch server: ${name}` : 'Switch server'}>
        <DeviceAvatar name={name} size={32} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-[650]">{name ?? 'This server'}</span>
          <span className="block truncate text-label text-muted-foreground">Switch server</span>
        </span>
        <ChevronRightIcon className="size-4 shrink-0 text-soft-foreground" aria-hidden="true" />
      </button>
      <button type="button" className={`${ROW} text-muted-foreground`} onClick={openServers} data-slot="phone-server-connect">
        <span className="grid size-8 shrink-0 place-items-center"><PlusIcon className="size-4" aria-hidden="true" /></span>
        <span className="min-w-0 flex-1">Connect a new server</span>
      </button>
    </section>
  )
}
