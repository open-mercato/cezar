/** The global composer's label (item-7d3375). Temporary wording: change it here only. */
export const SAY_SOMETHING_LABEL = 'Say something'

/**
 * The global composer's keyboard shortcut, as a `KeyboardEvent.key` with modifiers, or null for none.
 * Fires only with no modifier held and no text field, textarea or contenteditable focused.
 */
export const SAY_SOMETHING_SHORTCUT: { key: string; meta?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean } | null = { key: 'c' }

/** How long a sent message can be undone before it is delivered, as on the phone. */
export const SAY_SOMETHING_UNDO_MS = 4_000
