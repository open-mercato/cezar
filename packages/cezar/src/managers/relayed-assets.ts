import type { ManagerAsk, TaskAskRecord } from '@open-mercato/cezar-contract';

/**
 * A card relaying a task's question ("about":[{"task","ask"}]) shows the assets that question
 * named, each with its task filled in, plus its per-question asset and per-option views
 * (design `question-card-asset-link.html`, Variant A). A card that names its own assets keeps them.
 */
export function withRelayedAssets(
  ask: ManagerAsk,
  asksOf: (projectId: string, runId: string) => readonly TaskAskRecord[] | undefined,
): ManagerAsk {
  if (ask.assets) return ask;
  for (const ref of ask.about ?? []) {
    if (!('task' in ref) || !ref.ask) continue;
    const [projectId, runId] = ref.task.split('/');
    if (!projectId || !runId) continue;
    const record = asksOf(projectId, runId)?.find((entry) => entry.cardId === ref.ask || entry.requestId === ref.ask);
    if (!record?.assets) continue;
    const questions = ask.questions.map((question) => {
      const source = record.questions.find((entry) => entry.question === question.question)
        ?? record.questions.find((entry) => entry.header === question.header);
      if (!source) return question;
      return {
        ...question,
        ...(question.asset === undefined && source.asset !== undefined ? { asset: source.asset } : {}),
        options: question.options.map((option) => {
          const view = option.view ?? source.options.find((entry) => entry.label === option.label)?.view;
          return view ? { ...option, view } : option;
        }),
      };
    });
    return { ...ask, assets: record.assets.map((asset) => ({ ...asset, task: asset.task ?? ref.task })), questions };
  }
  return ask;
}
