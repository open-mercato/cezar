import { describe, expect, it } from 'vitest';
import { CHECKLIST_COMMAND_GUIDANCE, CHECKLIST_GUIDANCE } from './checklist-placement-prompt.ts';

describe('manager checklist placement prompt', () => {
  it('teaches the add, move, list and placement flag rules', () => {
    const [add, move, list] = CHECKLIST_COMMAND_GUIDANCE.split('\n');
    expect(add).toContain('goal item add');
    expect(add).toContain('[--before <item> | --after <item> | --top | --position <n>]');
    expect(add).not.toContain('--bottom');
    expect(move).toContain('goal item move');
    expect(move).toContain('(--before <item> | --after <item> | --top | --position <n> | --bottom)');
    expect(list).toContain('goal item list');
    expect(CHECKLIST_COMMAND_GUIDANCE).toContain('highest priority first');
    expect(CHECKLIST_COMMAND_GUIDANCE).toContain('Positions are one-based');
  });

  it('teaches where to place each request and keeps links, dedup and landed completion', () => {
    expect(CHECKLIST_GUIDANCE).toContain('choose its priority deliberately');
    expect(CHECKLIST_GUIDANCE).toContain('Put user-raised bugs and improvements above the final verify (including audit), review and merge gates');
    expect(CHECKLIST_GUIDANCE).toContain('("totally unacceptable", "now", "first") at or near the top');
    expect(CHECKLIST_GUIDANCE).toContain('Put review follow-ups just before the final gates with --before <item>');
    expect(CHECKLIST_GUIDANCE).toContain('Briefly say where you placed the item in your reply');
    expect(CHECKLIST_GUIDANCE).toContain('--from-message <message id>');
    expect(CHECKLIST_GUIDANCE).toContain('--goal-item <goalId>/<itemId>');
    expect(CHECKLIST_GUIDANCE).toContain('Do not add an item that is already on the checklist');
    expect(CHECKLIST_GUIDANCE).toContain("ticks itself when the task's work lands");
    expect(CHECKLIST_GUIDANCE).toContain('goal item done <item> only when it is solved another way');
    // A lead's own commits never tick its items (item-1ff524).
    expect(CHECKLIST_GUIDANCE).toContain('trailer Goal-Item: <goalId>/<itemId>');
  });
});
