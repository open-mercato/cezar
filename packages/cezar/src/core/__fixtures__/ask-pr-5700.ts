/**
 * The shape of the PR 5700 manager reply (synthetic text): two stacked `CEZ:ASK` lines, the first a
 * publish-review card with `"body":""`, a long `non-blocking` severity, backticks, escaped drafts
 * and a `[[pr:…]]` marker. Only the last line used to become a card; the first stayed raw JSON.
 */
export const PR_5700_CARD = {
  id: 'pr-5700-final-post',
  about: [{ pr: 5700 }],
  preview: {
    summary: 'APPROVE on shop 5700 at abc1234, with up to 3 non-blocking inline comments and no body text',
    recommendation: { state: 'approve', reason: 'Every earlier point is fixed and nothing new is blocking.' },
    body: '',
    prUrl: 'https://github.com/acme/shop/pull/5700',
    items: [
      { file: 'src/Widget/WidgetRoute.php', line: 249, severity: 'non-blocking', body: 'This turns every `WidgetError` into a 400, and `/api/widget` still returns 500.' },
      { file: 'src/Widget/schema/widget.json', line: 1339, severity: 'non-blocking', body: 'Have you considered a `widget-expired` error here?' },
      { file: 'src/Widget/schema/widget.json', line: 1364, severity: 'nit', body: 'Use `const` for fixed aliases (`"apiAlias": {"type": "string", "const": "widget"}`). Suggest `"const": "widget_confirm"`.' },
    ],
  },
  questions: [{
    header: '5700 post',
    question: 'Approve [[pr:shop/5700]] with which inline comments (no body text)?',
    multiSelect: false,
    options: [
      { label: 'Approve with A, B, C (recommended)', description: 'APPROVE with all 3 inline comments word for word and no body text' },
      { label: 'Approve with A and B only', description: 'Drop nit C' },
      { label: 'Approve, no comments', description: 'Plain approval with nothing else' },
      { label: "Don't post", description: 'Leave the PR alone for now' },
    ],
  }],
};

export const PR_466_CARD = {
  id: 'pr-466-rereview-post',
  about: [{ task: 'alpha/w1', ask: 'pr466-publish' }],
  questions: [{
    header: '466 post',
    question: 'Post the 5 draft comments on [[pr:alpha/466]] as one COMMENT review?',
    multiSelect: false,
    options: [{ label: 'Post all 5 (recommended)' }, { label: "Don't post" }],
  }],
};

export const PR_5700_REPLY = `The re-review of [[pr:shop/5700]] recommends approving.\n\nCEZ:ASK ${JSON.stringify(PR_5700_CARD)}\nCEZ:ASK ${JSON.stringify(PR_466_CARD)}`;
