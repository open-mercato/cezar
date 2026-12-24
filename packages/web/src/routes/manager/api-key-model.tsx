import { apiKeyModelIdSchema, DEFAULT_AGENT_ACCOUNT_ID } from '@open-mercato/cezar-api-client'
import { useState } from 'react'
import { useAgentProfiles } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { Runner } from '@open-mercato/cezar-api-client'

export function useApiKeyModels(runner: Runner, profileId?: string) {
  const profiles = useAgentProfiles().data
  const selected = profileId ?? profiles?.defaults?.[runner] ?? DEFAULT_AGENT_ACCOUNT_ID
  return profiles?.profiles.find((account) => account.provider === runner && account.id === selected)?.apiKey?.models
}

export function ApiKeyModelDialog({ model, open, onOpenChange, onSave }: {
  model?: string | undefined
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (id: string) => void
}) {
  const [invalid, setInvalid] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(next) => { setInvalid(false); onOpenChange(next) }}>
      <DialogContent>
        <DialogTitle>Enter a model ID</DialogTitle>
        <DialogDescription>Use the ID your API endpoint expects.</DialogDescription>
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault()
          const checked = apiKeyModelIdSchema.safeParse(new FormData(event.currentTarget).get('model'))
          if (!checked.success) return setInvalid(true)
          onSave(checked.data)
          onOpenChange(false)
        }}>
          <Input name="model" autoFocus aria-label="Model ID" autoComplete="off" spellCheck={false} defaultValue={model} required maxLength={200} />
          {invalid ? <p role="alert" className="text-sm text-danger">Enter a model ID without spaces.</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit">Use model</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
