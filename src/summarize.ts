import { chatTitle } from "./imsg/messages.js";
import type { ImsgChat, PublicMessage } from "./imsg/types.js";

const EXCERPTS_PER_CHAT = 3;
const EXCERPT_CHARS = 180;

export type Summary = {
  text: string;
  message_count: number;
  chat_count: number;
  sent: number;
  received: number;
  waiting_on_you: string[];
};

export function summarizeMessages(
  messages: readonly PublicMessage[],
  chats: readonly ImsgChat[] = [],
): Summary {
  if (messages.length === 0) {
    return {
      text: "No messages in this window.",
      message_count: 0,
      chat_count: 0,
      sent: 0,
      received: 0,
      waiting_on_you: [],
    };
  }

  const chatsById = new Map(chats.map((chat) => [chat.id, chat]));
  const groups = new Map<number, PublicMessage[]>();
  for (const message of messages) {
    const bucket = groups.get(message.chat_id);
    if (bucket) bucket.push(message);
    else groups.set(message.chat_id, [message]);
  }

  const sections = [...groups.entries()].map(([chatId, rows]) => {
    const ordered = [...rows].sort(newestFirst);
    const chat = chatsById.get(chatId);
    const latest = ordered[0];
    const title =
      chat ? chatTitle(chat) : latest?.chat_name || latest?.sender_name || `chat ${chatId}`;
    const sent = ordered.filter((message) => message.is_from_me).length;
    const awaitingReply = latest ? !latest.is_from_me : false;
    return {
      chatId,
      title,
      service: chat?.service ?? latest?.service,
      isGroup: chat?.isGroup ?? latest?.is_group ?? false,
      unread: chat?.unreadCount,
      sent,
      received: ordered.length - sent,
      awaitingReply,
      latestAt: latest?.created_at ?? "",
      excerpts: ordered.slice(0, EXCERPTS_PER_CHAT).reverse(),
    };
  });

  sections.sort((a, b) => b.latestAt.localeCompare(a.latestAt));
  const sent = messages.filter((message) => message.is_from_me).length;
  const received = messages.length - sent;
  const waiting = sections.filter((section) => section.awaitingReply);
  const times = messages.map((message) => message.created_at).filter(Boolean).sort();
  const oldest = times[0];
  const newest = times[times.length - 1];

  const lines: string[] = [];
  const span =
    oldest && newest ? ` from ${shortTime(oldest)} to ${shortTime(newest)}` : "";
  lines.push(
    `${messages.length} message${messages.length === 1 ? "" : "s"} across ${sections.length} chat${sections.length === 1 ? "" : "s"}${span}. ${received} received, ${sent} sent.`,
  );
  if (waiting.length > 0) {
    lines.push(`Waiting on you: ${waiting.map((section) => section.title).join(", ")}.`);
  } else {
    lines.push("No chat is waiting on a reply from you.");
  }
  lines.push("");

  for (const section of sections) {
    const kind = section.isGroup ? "group" : "direct";
    const service = section.service ? `, ${section.service}` : "";
    const unread =
      section.unread === undefined ? "" : `, ${section.unread} unread`;
    const waitingLabel = section.awaitingReply ? ", waiting on you" : "";
    const count = section.received + section.sent;
    lines.push(
      `${section.title} (chat ${section.chatId}, ${kind}${service}${unread}${waitingLabel}) — ${count} message${count === 1 ? "" : "s"}, last ${shortTime(section.latestAt)}`,
    );
    for (const message of section.excerpts) {
      lines.push(`  ${shortTime(message.created_at)} ${speaker(message)}: ${preview(message)}`);
    }
  }

  return {
    text: lines.join("\n"),
    message_count: messages.length,
    chat_count: sections.length,
    sent,
    received,
    waiting_on_you: waiting.map((section) => section.title),
  };
}

function speaker(message: PublicMessage): string {
  if (message.is_from_me) return "you";
  return message.sender_name || message.sender || "them";
}

function preview(message: PublicMessage): string {
  const text = message.text?.replace(/\s+/g, " ").trim();
  if (text) {
    return text.length > EXCERPT_CHARS ? `${text.slice(0, EXCERPT_CHARS)}…` : text;
  }
  if (message.attachment_count > 0) {
    return `[${message.attachment_count} attachment${message.attachment_count === 1 ? "" : "s"}]`;
  }
  return "[no text]";
}

function shortTime(iso: string): string {
  if (!iso) return "unknown time";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function newestFirst(a: PublicMessage, b: PublicMessage): number {
  const byTime = b.created_at.localeCompare(a.created_at);
  if (byTime !== 0) return byTime;
  return b.id - a.id;
}
