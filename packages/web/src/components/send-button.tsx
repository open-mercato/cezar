import * as React from 'react'
import { ArrowUpIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

/**
 * The one send button every chat composer uses: a primary fill with an up arrow, a spinner while
 * busy, and a neutral (still legible) fill when there is nothing to send. Icon-only unless
 * `children` give it a label. Composers must not hand-roll their own, so they cannot drift.
 */
function SendButton({
  busy = false,
  className,
  children,
  'aria-label': ariaLabel,
  type = 'button',
  ...props
}: Omit<React.ComponentProps<typeof Button>, 'variant' | 'size' | 'asChild'> & { busy?: boolean }) {
  const labelled = children != null && children !== false
  return (
    <Button
      type={type}
      variant="primary"
      size={labelled ? 'sm' : 'icon-sm'}
      data-slot="send-button"
      aria-label={ariaLabel ?? (labelled ? undefined : 'Send')}
      aria-busy={busy || undefined}
      className={cn(
        labelled ? 'h-8 pointer-coarse:max-md:h-11' : 'size-8 pointer-coarse:max-md:size-11',
        // The default half-opacity violet nearly vanished on a light card; a neutral fill with
        // full-strength muted ink keeps the disabled control legible.
        'disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-[inset_0_0_0_1px_var(--border)]',
        className,
      )}
      {...props}
    >
      {busy ? <Spinner className="text-current" /> : <ArrowUpIcon aria-hidden="true" />}
      {children}
    </Button>
  )
}

export { SendButton }
