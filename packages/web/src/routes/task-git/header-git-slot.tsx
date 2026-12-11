import { createContext, useContext, type ComponentType } from 'react'

import type { ApiRun } from '@open-mercato/cezar-api-client'

import type { RunGitStep } from './run-git-step'

/**
 * Who paints the run header's git step instead of its stock primary/secondary git button. Unset
 * (Classic, and every surface but the new view's task page) the header is unchanged; the new view
 * sets it through `GoalTaskView` (spec 2026-12-11-chat-first-task-view § 1). It gets the header's
 * own `useRunGitStep`, so there is still one policy, one flight and one commit dialog.
 */
export type HeaderGitSlot = ComponentType<{ run: ApiRun; git: RunGitStep }>

export const HeaderGitSlotContext = createContext<HeaderGitSlot | null>(null)

export const useHeaderGitSlot = (): HeaderGitSlot | null => useContext(HeaderGitSlotContext)
