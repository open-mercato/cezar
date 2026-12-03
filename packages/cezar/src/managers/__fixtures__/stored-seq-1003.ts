import type { ManagerMessage } from "@open-mercato/cezar-contract";

/**
 * Seq 1003 of a real manager chat, stored before ef864d840 split stacked CEZ:ASK lines: the PR 5700
 * card is still a raw line in `text`, and `ask` is the 466 card that followed it. Verbatim except
 * repository names, paths and domain words (private repos); escapes, backticks and `"body":""` are untouched.
 */
export const STORED_SEQ_1003: ManagerMessage = {
  "id": "08f076f3-26a6-4d1b-bfff-70796913d0ef",
  "seq": 1003,
  "at": "2026-12-03T08:23:12.915Z",
  "sourceTasks": [
    {
      "projectId": "acme-shop",
      "runId": "26d270d2-3330-424d-9bb1-70b401df5519"
    }
  ],
  "kind": "assistant",
  "text": "The re-review of [[pr:acme-shop/5700]] in [[task:acme-shop/26d270d2-3330-424d-9bb1-70b401df5519]] recommends approving. All 5 of your earlier points are fixed at `dd905341`, and nothing new is blocking. It drafted 3 inline comments, all optional (A, B and nit C), shown in the preview below. The 466 posting question has its full preview attached again.\n\nCEZ:ASK {\"id\":\"pr-5700-final-post\",\"about\":[{\"pr\":5700}],\"preview\":{\"summary\":\"APPROVE on acme-shop 5700 at dd905341, with up to 3 non-blocking inline comments and no body text\",\"recommendation\":{\"state\":\"approve\",\"reason\":\"All five earlier points are fixed, the new code has no blocking bug, and the OpenAPI rules are met\"},\"body\":\"\",\"prUrl\":\"https://github.com/acme/shop/pull/5700\",\"items\":[{\"file\":\"src/Draft/Domain/DraftToOrder/DraftOrderRoute.php\",\"line\":249,\"severity\":\"non-blocking\",\"body\":\"This turns every `InvalidStateException` from the persister into a 400, not only address errors: stock, blocked payment or shipping methods and so on. 400 is the right status for all of them, but the changelog only mentions invalid addresses, and core `/api/order` still returns 500 for the same error. Could you say in the changelog, and in the order route's description, that with `v6.8.0.0` any blocking cart error returns 400 `ORDER__STATE_INVALID`? Then headless clients know what to handle.\"},{\"file\":\"src/Draft/Resources/Schema/StoreApi/paths/draft_orders.json\",\"line\":1339,\"severity\":\"non-blocking\",\"body\":\"Thanks for documenting it. For a headless client, though, the confirm response for an expired draft looks orderable, and the failure only shows up on `/order`. Have you considered adding a non-blocking cart error, for example `draft-expired`, in the confirm route? That would keep the Storefront page working and make the contract self-describing. Fine as a follow-up.\"},{\"file\":\"src/Draft/Resources/Schema/StoreApi/paths/draft_orders.json\",\"line\":1364,\"severity\":\"nit\",\"body\":\"Core uses `const` for fixed API aliases (for example `Cart.json`: `\\\"apiAlias\\\": {\\\"type\\\": \\\"string\\\", \\\"const\\\": \\\"cart\\\"}`). Suggest `\\\"const\\\": \\\"draft_confirm\\\"` here for consistency. The schema test at `DraftConfirmRouteTest.php:187` would then assert `const` instead of `enum`.\"}]},\"questions\":[{\"header\":\"5700 post\",\"question\":\"Approve [[pr:acme-shop/5700]] with which inline comments (no body text)?\",\"multiSelect\":false,\"options\":[{\"label\":\"Approve with A, B, C (recommended)\",\"description\":\"APPROVE with all 3 inline comments word for word and no body text\"},{\"label\":\"Approve with A and B only\",\"description\":\"Drop nit C\"},{\"label\":\"Approve, no comments\",\"description\":\"Plain approval with nothing else\"},{\"label\":\"Don't post\",\"description\":\"Leave the PR alone for now\"}]}]}",
  "turn": "chat",
  "streaming": false,
  "agent": {
    "slot": 1,
    "runner": "claude",
    "profileId": "klod",
    "label": "Klod AG",
    "model": "opus"
  },
  "ask": {
    "id": "pr-466-rereview-post",
    "about": [
      {
        "task": "acme-sec/9e94fc3e-b5fe-44cc-9fcd-af8461fe3aad",
        "ask": "pr466-publish"
      }
    ],
    "questions": [
      {
        "header": "466 post",
        "question": "Post the 5 draft comments on [[pr:acme-sec/466]] as one COMMENT review, inline at f221f92 with no body text?",
        "multiSelect": false,
        "options": [
          {
            "label": "Post all 5 (recommended)",
            "description": "One non-blocking COMMENT review with the 5 inline comments word for word, and no body"
          },
          {
            "label": "Post only the 2 medium",
            "description": "Only the two comments on the fail-closed throws at lines 39 and 162"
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
      "id": "toolu_015kav1ErLeVy2jxVKsWkmj2",
      "tool": "Bash",
      "summary": "cez-manager task 26d270d2-3330-424d-9bb1-70b401df5519 --project acme-shop | jq -r .lastMessage | tail -n 40",
      "output": "or a single-use, route-specific response, so I'm not raising it.\n- **Semantics:** the operation description explains the replied requirement and the expiry behaviour. Met.\n- **Naming rule (issue 14039):** it only applies to Admin API entity schemas, and the issue says not to touch the Store API. This PR adds no entity schemas. Not applicable.\n\n## Draft inline comments (not posted)\n\n**A — `src/Draft/Domain/DraftToOrder/DraftOrderRoute.php:249`** (non-blocking)\n> This turns every `InvalidStateException` from the persister into a 400, not only address errors: stock, blocked payment or shipping methods and so on. 400 is the right status for all of them, but the changelog only mentions invalid addresses, and core `/api/order` still returns 500 for the same error. Could you say in the changelog, and in the order route's description, that with `v6.8.0.0` any blocking cart error returns 400 `ORDER__STATE_INVALID`? Then headless clients know what to handle.\n\n**B — `src/Draft/Resources/Schema/StoreApi/paths/draft_orders.json:1339`** (non-blocking)\n> Thanks for documenting it. For a headless client, though, the confirm response for an expired draft looks orderable, and the failure only shows up on `/order`. Have you considered adding a non-blocking cart error, for example `draft-expired`, in the confirm route? That would keep the Storefront page working and make the contract self-describing. Fine as a follow-up.\n\n**C — `src/Draft/Resources/Schema/StoreApi/paths/draft_orders.json:1364`** (nit)\n> Core uses `const` for fixed API aliases (for example `Cart.json`: `\"apiAlias\": {\"type\": \"string\", \"const\": \"cart\"}`). Suggest `\"const\": \"draft_confirm\"` here for consistency. The schema test at `DraftConfirmRouteTest.php:187` would then assert `const` instead of `enum`.\n\nSuggested review body: \"All five earlier points are addressed, thanks. The remaining comments are non-blocking.\" Event: **APPROVE**.\n\nCEZ:VERDICT approve"
    }
  ],
  "costUsd": 0.0810552,
  "askStale": {
    "why": "mentioned-work-ended",
    "detail": "a task it mentions finished",
    "since": "2026-12-03T08:27:07.040Z"
  }
};
