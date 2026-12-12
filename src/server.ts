import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listMessages, parseTimestamp, sinceFromHours } from "./imsg/messages.js";
import { buildSendParams, SEND_TIMEOUT_MS } from "./imsg/rpc-client.js";
import type { ImsgClient, SendResult } from "./imsg/types.js";
import { summarizeMessages } from "./summarize.js";

const isoTimestamp = z
  .string()
  .describe("ISO 8601 timestamp, for example 2026-10-24T08:00:00Z.");

export function createMcpServer(imsg: ImsgClient): McpServer {
  const server = new McpServer({
    name: "imessage",
    version: "0.1.0",
  });

  server.registerTool(
    "send_message",
    {
      title: "Send iMessage",
      description:
        "Send an iMessage or SMS from the Mac that is signed into Messages. Provide exactly one destination: `to` (E.164 phone number or email) or `chat_id` from list_messages. Prefer chat_id for an existing thread, and always use chat_id for a group. If the result says delivery is uncertain, do not send it again.",
      inputSchema: z.object({
        to: z
          .string()
          .optional()
          .describe("Phone number or Apple ID email. Mutually exclusive with chat_id."),
        chat_id: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Messages chat row id. Mutually exclusive with to."),
        text: z.string().optional().describe("Message body."),
        file: z
          .string()
          .optional()
          .describe("Absolute path on the Mac of a file to attach."),
        service: z
          .enum(["auto", "imessage", "sms"])
          .optional()
          .describe("Direct sends only. Defaults to auto, which can fall back to SMS for a phone number."),
        region: z
          .string()
          .optional()
          .describe("Region used to normalize a local phone number, for example US."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (input) => {
      try {
        const params = buildSendParams({
          to: input.to,
          chatId: input.chat_id,
          text: input.text,
          file: input.file,
          service: input.service,
          region: input.region,
        });
        const result = await imsg.request<SendResult>("send", params, {
          timeoutMs: SEND_TIMEOUT_MS,
        });
        return textResult(JSON.stringify({ sent: true, ...result }, null, 2));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "list_messages",
    {
      title: "List iMessages",
      description:
        "List recent messages from the local Messages database, newest first. Without chat_id, reads the most recently active chats and returns the newest matches up to limit. With chat_id, reads that thread only. This is a bounded recent window, not a dump of the whole database.",
      inputSchema: z.object({
        chat_id: z.number().int().positive().optional().describe("Limit the list to one chat."),
        limit: z
          .number()
          .int()
          .positive()
          .max(200)
          .optional()
          .describe("Maximum messages to return. Default 50."),
        since: isoTimestamp.optional().describe("Include messages at or after this time."),
        until: isoTimestamp.optional().describe("Include messages at or before this time."),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const window = resolveWindow(input.since, input.until);
        const result = await listMessages(imsg, {
          chatId: input.chat_id,
          limit: input.limit ?? 50,
          since: window.since,
          until: window.until,
        });
        return textResult(
          JSON.stringify(
            {
              count: result.count,
              truncated: result.truncated,
              chats_scanned: result.chats_scanned,
              ...(result.errors ? { errors: result.errors } : {}),
              messages: result.messages,
            },
            null,
            2,
          ),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "summarize_messages",
    {
      title: "Summarize iMessages",
      description:
        "Summarize recent iMessages from the local Messages database. Returns counts, which chats are waiting on a reply, and short excerpts. The default window is the last 24 hours. This summary is computed on the Mac and does not call another model.",
      inputSchema: z.object({
        chat_id: z.number().int().positive().optional().describe("Summarize one chat."),
        hours: z
          .number()
          .positive()
          .max(24 * 90)
          .optional()
          .describe("Look back this many hours. Default 24. Ignored when since is set."),
        since: isoTimestamp.optional().describe("Start of the window. Overrides hours."),
        until: isoTimestamp.optional().describe("End of the window."),
        limit: z
          .number()
          .int()
          .positive()
          .max(200)
          .optional()
          .describe("Maximum messages to read. Default 80."),
      }),
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const since = input.since
          ? parseTimestamp(input.since, "since")
          : sinceFromHours(input.hours ?? 24);
        const until = input.until ? parseTimestamp(input.until, "until") : undefined;
        const result = await listMessages(imsg, {
          chatId: input.chat_id,
          limit: input.limit ?? 80,
          since,
          until,
        });
        const summary = summarizeMessages(result.messages, result.chats);
        const note = result.truncated
          ? "\n\nThe window hit the message limit, so older matches were left out."
          : "";
        const errors =
          result.errors && result.errors.length > 0
            ? `\n\nSome chats could not be read: ${result.errors.map((error) => `${error.chat_id}: ${error.message}`).join("; ")}`
            : "";
        return textResult(summary.text + note + errors);
      } catch (error) {
        return toolError(error);
      }
    },
  );

  return server;
}

function resolveWindow(since?: string, until?: string): { since?: string; until?: string } {
  return {
    since: since ? parseTimestamp(since, "since") : undefined,
    until: until ? parseTimestamp(until, "until") : undefined,
  };
}

function textResult(text: string): { content: [{ type: "text"; text: string }] } {
  return { content: [{ type: "text", text }] };
}

function toolError(error: unknown): {
  isError: true;
  content: [{ type: "text"; text: string }];
} {
  const message = error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: "text", text: message }] };
}
