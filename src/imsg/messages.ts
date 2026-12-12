import type {
  ImsgChat,
  ImsgClient,
  ListMessagesInput,
  ListMessagesResult,
  PublicMessage,
} from "./types.js";

const DEFAULT_CHAT_LIMIT = 25;
const MAX_CHAT_LIMIT = 40;
const TEXT_LIMIT = 2_000;

export async function listMessages(
  client: ImsgClient,
  input: ListMessagesInput,
): Promise<ListMessagesResult> {
  const since = input.since;
  const until = input.until;
  const limit = input.limit;

  if (input.chatId !== undefined) {
    const chat = await readChatDetail(client, input.chatId);
    const messages = await readChat(client, input.chatId, limit, since, until, chat);
    return {
      count: messages.length,
      truncated: messages.length >= limit,
      chats_scanned: 1,
      messages,
      chats: chat ? [chat] : [],
    };
  }

  const chatLimit = Math.min(input.chatLimit ?? DEFAULT_CHAT_LIMIT, MAX_CHAT_LIMIT);
  const listed = await client.request<{ chats?: unknown[] }>(
    "chats.list",
    { limit: chatLimit },
    { retry: true },
  );
  const chats = (listed.chats ?? []).map(asChat).filter((chat): chat is ImsgChat => chat !== undefined);
  const settled = await mapLimit(chats, 4, async (chat) => {
    try {
      const messages = await readChat(client, chat.id, limit, since, until, chat);
      return { chat, messages, error: undefined };
    } catch (error) {
      return {
        chat,
        messages: [] as PublicMessage[],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  const merged = settled.flatMap((entry) => entry.messages);
  merged.sort(newestFirst);
  const errors = settled
    .filter((entry) => entry.error)
    .map((entry) => ({ chat_id: entry.chat.id, message: entry.error ?? "unknown error" }));

  return {
    count: Math.min(merged.length, limit),
    truncated: merged.length > limit,
    chats_scanned: chats.length,
    messages: merged.slice(0, limit),
    chats,
    ...(errors.length > 0 ? { errors } : {}),
  };
}

async function readChatDetail(client: ImsgClient, chatId: number): Promise<ImsgChat | undefined> {
  try {
    const detail = await client.request<unknown>("chats.get", { chat_id: chatId }, { retry: true });
    return asChat(detail);
  } catch {
    return undefined;
  }
}

async function readChat(
  client: ImsgClient,
  chatId: number,
  limit: number,
  since: string | undefined,
  until: string | undefined,
  chat?: ImsgChat,
): Promise<PublicMessage[]> {
  const params: Record<string, unknown> = { chat_id: chatId, limit, attachments: true };
  if (since) params.start = since;
  if (until) params.end = until;
  const result = await client.request<{ messages?: unknown[] }>("messages.history", params, {
    retry: true,
  });
  return (result.messages ?? [])
    .map((row) => asMessage(row, chat))
    .filter((message): message is PublicMessage => message !== undefined)
    .filter((message) => withinWindow(message.created_at, since, until))
    .sort(newestFirst);
}

function asChat(value: unknown): ImsgChat | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "number") return undefined;
  return {
    id: row.id,
    name: text(row.name),
    displayName: text(row.display_name),
    contactName: text(row.contact_name),
    identifier: text(row.identifier),
    service: text(row.service),
    lastMessageAt: text(row.last_message_at),
    isGroup: row.is_group === true,
    participants: stringList(row.participants),
    unreadCount: typeof row.unread_count === "number" ? row.unread_count : undefined,
  };
}

function asMessage(value: unknown, chat?: ImsgChat): PublicMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "number" || typeof row.chat_id !== "number") return undefined;
  const rawText = text(row.text);
  const clipped = clip(rawText, TEXT_LIMIT);
  const attachmentCount = Array.isArray(row.attachments) ? row.attachments.length : 0;
  return {
    id: row.id,
    chat_id: row.chat_id,
    chat_name: text(row.chat_name) ?? (chat ? chatTitle(chat) : undefined),
    service: chat?.service,
    is_group: row.is_group === true || chat?.isGroup === true,
    sender: text(row.sender),
    sender_name: text(row.sender_name),
    is_from_me: row.is_from_me === true,
    text: clipped.text,
    text_truncated: clipped.truncated,
    created_at: text(row.created_at) ?? "",
    is_read: typeof row.is_read === "boolean" ? row.is_read : undefined,
    attachment_count: attachmentCount,
  };
}

export function chatTitle(chat: Pick<ImsgChat, "id" | "contactName" | "displayName" | "name" | "identifier">): string {
  return chat.contactName || chat.displayName || chat.name || chat.identifier || `chat ${chat.id}`;
}

function withinWindow(createdAt: string, since?: string, until?: string): boolean {
  if (!createdAt) return true;
  const time = Date.parse(createdAt);
  if (Number.isNaN(time)) return true;
  if (since && time < Date.parse(since)) return false;
  if (until && time > Date.parse(until)) return false;
  return true;
}

function newestFirst(a: PublicMessage, b: PublicMessage): number {
  const byTime = b.created_at.localeCompare(a.created_at);
  if (byTime !== 0) return byTime;
  return b.id - a.id;
}

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

function clip(value: string | undefined, max: number): { text?: string; truncated: boolean } {
  if (!value) return { truncated: false };
  if (value.length <= max) return { text: value, truncated: false };
  return { text: `${value.slice(0, max)}…`, truncated: true };
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      const item = items[index];
      if (item === undefined) return;
      results[index] = await fn(item);
    }
  });
  await Promise.all(workers);
  return results;
}

export function parseTimestamp(value: string, label: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`${label} must be an ISO 8601 timestamp.`);
  }
  return parsed.toISOString();
}

export function sinceFromHours(hours: number, now = Date.now()): string {
  if (!Number.isFinite(hours) || hours <= 0) {
    throw new Error("hours must be greater than 0.");
  }
  return new Date(now - hours * 60 * 60 * 1000).toISOString();
}
