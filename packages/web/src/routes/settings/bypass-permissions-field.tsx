import type { ConfigResponse } from '@open-mercato/cezar-api-client'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useWorkspaceConfig } from '@/api/queries'
import { FormRow, SettingsCard } from './form-row'
import { useConfigSave } from './use-config-save'

const LABEL = 'Skip all permission prompts (Claude Code)'
const MODE_LABEL = 'Claude permission prompts'

type ClaudePermissionMode = NonNullable<ConfigResponse['claudePermissionMode']>

/** Radix Select refuses an empty item value; these stand in for the two states with no mode on the wire. */
const INHERIT = 'inherit'
/** The project's own opt-out: today's behaviour, whatever the machine-wide default says. */
const OFF = 'off'
type ModeChoice = ClaudePermissionMode | typeof INHERIT | typeof OFF

const MODE_OPTIONS: ReadonlyArray<{ value: Exclude<ModeChoice, typeof INHERIT>; label: string }> = [
  { value: OFF, label: 'Deny anything not allowed' },
  { value: 'manual', label: 'Ask me in the cockpit' },
  { value: 'acceptEdits', label: 'Ask me; accept file edits automatically' },
]

/** What the machine-wide default is, short for the "Inherit global (…)" entry and in full for the hint. */
const GLOBAL_LABEL: Record<ClaudePermissionMode | 'none', { short: string; long: string }> = {
  none: { short: 'deny', long: 'deny' },
  manual: { short: 'ask', long: 'ask in the cockpit' },
  acceptEdits: { short: 'ask, accept edits', long: 'ask in the cockpit, accept file edits automatically' },
}

/**
 * Settings → Agents: the project's opt-in `bypassPermissions`. Off by default; the server ignores it
 * when `.ai/cezar/config.json` is tracked by git and says why (`bypassPermissionsBlocked`). Beside it,
 * `claudePermissionMode` lets Claude ask from the cockpit instead of denying (it never outranks the bypass).
 */
export function BypassPermissionsField({ config }: { config: ConfigResponse }) {
  const save = useConfigSave()
  // A blocked bypass is ignored by the server, so the permission mode still applies.
  const bypassActive = config.bypassPermissions && !config.bypassPermissionsBlocked
  // `claudePermissionMode` is the EFFECTIVE value; `Own` says the project's config set it (`off`
  // included, which is why an own key with no effective mode is the explicit opt-out).
  const choice: ModeChoice = config.claudePermissionModeOwn ? (config.claudePermissionMode ?? OFF) : INHERIT
  // Inheriting, the effective value IS the machine-wide default, so no second query is needed. Only an
  // own value hides it, and the workspace config is consulted for that alone (to say whether `off`
  // overrides anything). Unanswered, it reads as unset.
  const workspaceMode = useWorkspaceConfig().data?.agentDefaults.claudePermissionMode ?? null
  const globalMode = config.claudePermissionModeOwn ? workspaceMode : config.claudePermissionMode
  const global = GLOBAL_LABEL[globalMode ?? 'none']
  return (
    <SettingsCard id="permissions" slot="agents-permissions" title="Permissions">
      <FormRow
        saved={save.savedFor('bypassPermissions')}
        htmlFor="agents-bypass-permissions"
        label={LABEL}
        description={
          <>
            Claude Code tasks in this project run with <code>--permission-mode bypassPermissions</code>: every tool
            call is approved without asking, including commands outside the Claude Code Bash sandbox and tools a
            workflow step did not list. Use it only for a repository and agents you trust. Tasks a manager starts
            are included; read-only tasks and the manager's own turns never are. Off by default — Claude denies
            anything not approved.
            {config.bypassPermissionsBlocked ? (
              <span data-slot="agents-bypass-permissions-blocked" className="mt-1 block text-danger">
                {config.bypassPermissionsBlocked}
              </span>
            ) : null}
          </>
        }
      >
        <Switch
          id="agents-bypass-permissions"
          aria-label={LABEL}
          data-slot="agents-bypass-permissions"
          checked={config.bypassPermissions}
          disabled={save.isPending}
          onCheckedChange={(checked) => save.mutate({ bypassPermissions: checked ? true : null })}
        />
      </FormRow>
      <FormRow
        saved={save.savedFor('claudePermissionMode')}
        htmlFor="agents-claude-permission-mode"
        label={MODE_LABEL}
        description={
          <>
            Claude Code denies any tool a step's allow list does not name, MCP servers included. With "Ask me", Claude
            pauses, the task shows Needs you, and a card offers Allow once, Always allow or Reject. Autonomous and
            headless runs still deny. Accepting edits only applies to steps that already allow edits. Read-only tasks
            and managers are never affected.
            {choice === INHERIT ? (
              <span data-slot="agents-claude-permission-mode-hint" className="mt-1 block text-muted-foreground">
                Inheriting the global setting: {global.long}.
              </span>
            ) : null}
            {choice === OFF ? (
              <span data-slot="agents-claude-permission-mode-hint" className="mt-1 block text-muted-foreground">
                Set by this project's config{globalMode ? '; it overrides the global setting' : ''}.
              </span>
            ) : null}
            {bypassActive ? (
              <span data-slot="agents-claude-permission-mode-note" className="mt-1 block text-muted-foreground">
                "Skip all permission prompts" above overrides this setting.
              </span>
            ) : null}
          </>
        }
      >
        <Select
          value={choice}
          disabled={save.isPending || bypassActive}
          onValueChange={(value) =>
            save.mutate({ claudePermissionMode: value === INHERIT ? null : (value as ClaudePermissionMode | typeof OFF) })
          }
        >
          <SelectTrigger
            id="agents-claude-permission-mode"
            size="sm"
            aria-label={MODE_LABEL}
            data-slot="agents-claude-permission-mode"
            data-value={choice}
            className="min-w-44 max-w-72"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value={INHERIT}>Inherit global ({global.short})</SelectItem>
            {MODE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FormRow>
    </SettingsCard>
  )
}
