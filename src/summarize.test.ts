import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { summarizeMessages } from "./summarize.js";
import type { ImsgChat, PublicMessage } from "./imsg/types.js";

function message(overrides: Partial<PublicMessage> & Pick<PublicMessage, "id" | "chat_id" | "created_at">): PublicMessage {
  return {
    is_group: false,
    is_from_me: false,
    text_truncated: false,
    attachment_count: 0,
    ...overrides,
  };
}

describe("summarizeMessages", () => {
  it("counts traffic and names chats that are waiting on a reply", () => {
    const chats: ImsgChat[] = [
      {
        id: 1,
        contactName: "Ada Lovelace",
        isGroup: false,
        participants: ["+15550001"],
        service: "iMessage",
        unreadCount: 1,
      },
      {
        id: 2,
        displayName: "Launch",
        isGroup: true,
        participants: ["+15550002"],
        service: "iMessage",
      },
    ];
    const summary = summarizeMessages(
      [
        message({
          id: 1,
          chat_id: 1,
          created_at: "2026-10-24T08:00:00Z",
          is_from_me: true,
          text: "Sending it tonight",
          sender: "+15551111",
        }),
        message({
          id: 2,
          chat_id: 1,
          created_at: "2026-10-24T09:00:00Z",
          sender_name: "Ada Lovelace",
          sender: "+15550001",
          text: "Can you send the invoice today?",
        }),
        message({
          id: 3,
          chat_id: 2,
          created_at: "2026-10-24T07:00:00Z",
          is_from_me: true,
          text: "Shipped",
          is_group: true,
        }),
      ],
      chats,
    );

    assert.equal(summary.message_count, 3);
    assert.equal(summary.sent, 2);
    assert.equal(summary.received, 1);
    assert.deepEqual(summary.waiting_on_you, ["Ada Lovelace"]);
    assert.match(summary.text, /Waiting on you: Ada Lovelace/);
    assert.match(summary.text, /Can you send the invoice today\?/);
    assert.match(summary.text, /1 unread/);
    assert.doesNotMatch(summary.text, /Launch[\s\S]*waiting on you/);
  });

  it("says when the window is empty", () => {
    const summary = summarizeMessages([]);
    assert.equal(summary.text, "No messages in this window.");
    assert.deepEqual(summary.waiting_on_you, []);
  });
});
