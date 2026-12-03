import type { ManagerMessage } from "@open-mercato/cezar-contract";

/**
 * A synthetic reply shaped like one stored before ef864d840 split stacked CEZ:ASK lines: a publish
 * card is still a raw line in `text` and `ask` is the card that followed it. The line keeps the escaped
 * quotes, backticks and `"body":""` that broke the old parser; every name and word is made up.
 */
export const STORED_SEQ_1003: ManagerMessage = {
  "id": "08f076f3-26a6-4d1b-bfff-70796913d0ef",
  "seq": 1003,
  "at": "2026-12-03T08:23:12.915Z",
  "sourceTasks": [
    {
      "projectId": "acme-shop",
      "runId": "00000000-0000-4000-8000-000000005700"
    }
  ],
  "kind": "assistant",
  "text": "The re-review of [[pr:acme-shop/5700]] in [[task:acme-shop/00000000-0000-4000-8000-000000005700]] recommends approving. Every earlier point is fixed at `abc1234`, and nothing new is blocking. It drafted 3 inline comments, all optional (A, B and nit C), shown in the preview below. The 466 posting question has its full preview attached again.\n\nCEZ:ASK {\"id\":\"pr-5700-final-post\",\"about\":[{\"pr\":5700}],\"preview\":{\"summary\":\"APPROVE on acme/shop 5700 at abc1234, with up to 3 non-blocking inline comments and no body text\",\"recommendation\":{\"state\":\"approve\",\"reason\":\"Every earlier point is fixed and nothing new is blocking\"},\"body\":\"\",\"prUrl\":\"https://github.com/acme/shop/pull/5700\",\"items\":[{\"file\":\"src/Widget/WidgetRoute.php\",\"line\":249,\"severity\":\"non-blocking\",\"body\":\"This turns every `WidgetError` into a 400. Could the changelog say so? Then clients know what to handle.\"},{\"file\":\"src/Widget/schema/widget.json\",\"line\":1339,\"severity\":\"non-blocking\",\"body\":\"Have you considered a `widget-expired` error here? Fine as a follow-up.\"},{\"file\":\"src/Widget/schema/widget.json\",\"line\":1364,\"severity\":\"nit\",\"body\":\"Core uses `const` for fixed aliases (for example `\\\"apiAlias\\\": {\\\"type\\\": \\\"string\\\", \\\"const\\\": \\\"widget\\\"}`). Suggest `\\\"const\\\": \\\"widget_confirm\\\"` here.\"}]},\"questions\":[{\"header\":\"5700 post\",\"question\":\"Approve [[pr:acme/shop/5700]] with which inline comments (no body text)?\",\"multiSelect\":false,\"options\":[{\"label\":\"Approve with A, B, C (recommended)\",\"description\":\"APPROVE with all 3 inline comments word for word and no body text\"},{\"label\":\"Approve with A and B only\",\"description\":\"Drop nit C\"},{\"label\":\"Approve, no comments\",\"description\":\"Plain approval with nothing else\"},{\"label\":\"Don't post\",\"description\":\"Leave the PR alone for now\"}]}]}",
  "turn": "chat",
  "streaming": false,
  "agent": {
    "slot": 1,
    "runner": "claude",
    "profileId": "second",
    "label": "Second",
    "model": "opus"
  },
  "ask": {
    "id": "pr-466-rereview-post",
    "about": [
      {
        "task": "acme-sec/00000000-0000-4000-8000-000000000466",
        "ask": "pr466-publish"
      }
    ],
    "questions": [
      {
        "header": "466 post",
        "question": "Post the 5 draft comments on [[pr:acme-sec/466]] as one COMMENT review, inline, with no body text?",
        "multiSelect": false,
        "options": [
          {
            "label": "Post all 5 (recommended)",
            "description": "One non-blocking COMMENT review with the 5 inline comments, and no body"
          },
          {
            "label": "Post only the 2 medium",
            "description": "Only the two medium comments"
          },
          {
            "label": "Don't post",
            "description": "Leave the PR alone. The drafts stay in the task"
          }
        ]
      }
    ]
  },
  "commands": [
    {
      "id": "toolu_0000000000000000000001",
      "tool": "Bash",
      "summary": "cez-manager task 00000000 --project acme-shop"
    }
  ],
  "costUsd": 0.08,
  "askStale": {
    "why": "mentioned-work-ended",
    "detail": "a task it mentions finished",
    "since": "2026-12-03T08:27:07.040Z"
  }
};
