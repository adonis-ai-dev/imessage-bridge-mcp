import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { listMessages } from "./messages.js";
import type { ImsgClient } from "./types.js";

function client(handler: ImsgClient["request"]): ImsgClient {
  return { request: handler };
}

describe("listMessages", () => {
  it("merges the newest messages across recent chats", async () => {
    const calls: string[] = [];
    const result = await listMessages(
      client(async (method, params) => {
        calls.push(method);
        if (method === "chats.list") {
          return {
            chats: [
              { id: 1, contact_name: "Ada", service: "iMessage", is_group: false, participants: ["+1"] },
              { id: 2, display_name: "Team", service: "iMessage", is_group: true, participants: ["+1", "+2"] },
            ],
          };
        }
        const chatId = (params as { chat_id: number }).chat_id;
        return {
          messages: [
            {
              id: chatId === 1 ? 10 : 11,
              chat_id: chatId,
              text: chatId === 1 ? "hello" : "ship it",
              is_from_me: false,
              created_at: chatId === 1 ? "2026-10-24T08:00:00Z" : "2026-10-24T09:00:00Z",
              attachments: [],
            },
          ],
        };
      }),
      { limit: 10 },
    );

    assert.deepEqual(
      result.messages.map((message) => message.text),
      ["ship it", "hello"],
    );
    assert.equal(result.messages[0]?.chat_name, "Team");
    assert.equal(result.messages[1]?.chat_name, "Ada");
    assert.equal(result.chats_scanned, 2);
    assert.equal(result.truncated, false);
    assert.ok(calls.includes("chats.list"));
    assert.equal(calls.filter((call) => call === "messages.history").length, 2);
  });

  it("reads one chat and keeps a per-chat failure off the successful rows", async () => {
    const single = await listMessages(
      client(async (method) => {
        if (method === "chats.get") return { id: 5, contact_name: "Grace", service: "SMS" };
        return {
          messages: [
            {
              id: 3,
              chat_id: 5,
              text: "x".repeat(20),
              is_from_me: true,
              created_at: "2026-10-24T10:00:00Z",
              attachments: [{ filename: "a.png" }],
            },
          ],
        };
      }),
      { chatId: 5, limit: 5 },
    );
    assert.equal(single.messages[0]?.chat_name, "Grace");
    assert.equal(single.messages[0]?.service, "SMS");
    assert.equal(single.messages[0]?.attachment_count, 1);
    assert.equal(single.chats[0]?.contactName, "Grace");

    const partial = await listMessages(
      client(async (method, params) => {
        if (method === "chats.list") {
          return { chats: [{ id: 1, name: "Ok" }, { id: 2, name: "Broken" }] };
        }
        if ((params as { chat_id: number }).chat_id === 2) throw new Error("database busy");
        return {
          messages: [
            { id: 1, chat_id: 1, text: "kept", is_from_me: false, created_at: "2026-10-24T01:00:00Z", attachments: [] },
          ],
        };
      }),
      { limit: 5 },
    );
    assert.deepEqual(partial.messages.map((message) => message.text), ["kept"]);
    assert.deepEqual(partial.errors, [{ chat_id: 2, message: "database busy" }]);
  });
});
