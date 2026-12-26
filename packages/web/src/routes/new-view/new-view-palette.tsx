import { useLocation } from 'react-router'
import { BotIcon, CircleDotIcon, LayersIcon, ListIcon, PlusIcon, RepeatIcon, SettingsIcon } from 'lucide-react'
import { GoalIcon } from './goal-icon'

import { CommandGroup, CommandItem } from '@/components/ui/command'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'

import { goalIdOf, goalPath, NEW_VIEW_HOME, NEW_VIEW_NOW, NEW_VIEW_WELCOME, newGoalPath, routinesPath, workspaceChatPath, workspaceSettingsPath } from './paths'
import { isNewViewPhoneViewport } from './phone-navigation'
import { buildSettingsIndex, scopeLabel } from './settings-index'
import { useSwitchView } from './view-preference'
import { useWorkspaceIndex } from './workspace-index'

/**
 * ⌘K in the new view (prototype `palItems`): workspaces, then goals and routines of every workspace,
 * then settings. Tasks stay Classic's own group below, so a task is found the same way in both views.
 * No All tasks item: it opens from a goal's "See all tasks" and the phone Tasks tab.
 * Goals and routines appear once you type, like the prototype's palette.
 */
export function NewViewPaletteGroups({ searching, go, close }: { searching: boolean; go: (to: string) => void; close: () => void }) {
  const index = useWorkspaceIndex({ routines: searching })
  const switchView = useSwitchView()
  const { pathname } = useLocation()
  const goalId = goalIdOf(pathname)
  const goalOn = goalId ? index.workspaces.flatMap((w) => (index.goals.get(w.id) ?? []).map((g) => ({ workspaceId: w.id, id: g.id, title: g.title }))).find((g) => g.id === goalId) : undefined
  const settings = searching ? buildSettingsIndex({ workspaces: index.workspaces, goal: goalOn }) : []
  return (
    <>
      <CommandGroup heading="Workspaces">
        {isNewViewPhoneViewport() ? (
          <CommandItem value="view workspaces goals" data-slot="palette-view" onSelect={() => go(NEW_VIEW_HOME)}>
            <LayersIcon aria-hidden="true" />Workspaces
          </CommandItem>
        ) : (
          <CommandItem value="view Now what needs you" data-slot="palette-view" onSelect={() => go(NEW_VIEW_NOW)}>
            <CircleDotIcon aria-hidden="true" />Now
          </CommandItem>
        )}
        {index.workspaces.map((workspace) => (
          <CommandItem key={workspace.id} value={`workspace ${workspace.name} ${workspace.id}`} data-slot="palette-workspace" onSelect={() => go(workspaceChatPath(workspace.id))}>
            <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-4 rounded-sm" sizes="16px" />
            {workspace.name}
          </CommandItem>
        ))}
      </CommandGroup>
      {searching ? (
        <CommandGroup heading="Goals">
          {index.workspaces.flatMap((workspace) => (index.goals.get(workspace.id) ?? []).map((goal) => (
            <CommandItem key={`${workspace.id}:${goal.id}`} value={`goal ${goal.title} ${workspace.name} ${goal.id}`} data-slot="palette-goal" onSelect={() => go(goalPath(workspace.id, goal.id))}>
              <GoalIcon kind={goal.kind} color={goal.color} />
              <span className="min-w-0 flex-1 truncate">{goal.title}</span>
              <span className="shrink-0 text-label text-muted-foreground">{workspace.name}{goal.status === 'done' ? ' · done' : ''}</span>
            </CommandItem>
          )))}
        </CommandGroup>
      ) : null}
      {searching ? (
        <CommandGroup heading="Routines">
          {index.workspaces.flatMap((workspace) => (index.routines.get(workspace.id) ?? []).map((routine) => (
            <CommandItem key={`${workspace.id}:${routine.id}`} value={`routine ${routine.name} ${workspace.name} ${routine.id}`} data-slot="palette-routine" onSelect={() => go(routinesPath(workspace.id))}>
              <RepeatIcon aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{routine.name}</span>
              <span className="shrink-0 text-label text-muted-foreground">{workspace.name}{routine.enabled ? '' : ' · off'}</span>
            </CommandItem>
          )))}
        </CommandGroup>
      ) : null}
      {searching ? (
        <CommandGroup heading="Find a setting">
          {settings.map((entry) => (
            <CommandItem key={entry.id} value={`setting ${entry.title} ${scopeLabel(entry, index.workspaces, goalOn?.title)}`} keywords={entry.synonyms} data-slot="palette-setting" onSelect={() => go(entry.href)}>
              <SettingsIcon aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{entry.title}</span>
              <span className="shrink-0 text-label text-muted-foreground">{scopeLabel(entry, index.workspaces, goalOn?.title)}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      ) : null}
      <CommandGroup heading="Settings">
        {index.workspaces.map((workspace) => (
          <CommandItem key={workspace.id} value={`settings for ${workspace.name} ${workspace.id}`} data-slot="palette-settings" onSelect={() => go(workspaceSettingsPath(workspace.id))}>
            <SettingsIcon aria-hidden="true" />
            Settings for {workspace.name}
          </CommandItem>
        ))}
        {searching ? index.workspaces.map((workspace) => (
          <CommandItem key={`new-goal-${workspace.id}`} value={`new goal in ${workspace.name}`} data-slot="palette-action" onSelect={() => go(newGoalPath(workspace.id))}>
            <PlusIcon aria-hidden="true" />
            New goal in {workspace.name}
          </CommandItem>
        )) : null}
        <CommandItem value="new workspace" data-slot="palette-action" onSelect={() => go(NEW_VIEW_WELCOME)}>
          <PlusIcon aria-hidden="true" />
          New workspace
        </CommandItem>
        <CommandItem value="settings agents and accounts" data-slot="palette-settings" onSelect={() => go('/settings/global/agents')}>
          <BotIcon aria-hidden="true" />
          Agents and accounts
        </CommandItem>
        <CommandItem value="view global settings" data-slot="palette-settings" onSelect={() => go('/settings/global')}>
          <SettingsIcon aria-hidden="true" />
          Global settings
        </CommandItem>
        <CommandItem value="switch to classic view" data-slot="palette-action" onSelect={() => { close(); switchView('classic') }}>
          <ListIcon aria-hidden="true" />
          Switch to Classic view
        </CommandItem>
      </CommandGroup>
    </>
  )
}
