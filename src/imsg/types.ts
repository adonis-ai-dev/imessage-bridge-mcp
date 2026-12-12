export type ImsgChat = {
  id: number;
  name?: string;
  displayName?: string;
  contactName?: string;
  identifier?: string;
  service?: string;
  lastMessageAt?: string;
  isGroup: boolean;
  participants: string[];
  unreadCount?: number;
};

export type PublicMessage = {
  id: number;
  chat_id: number;
  chat_name?: string;
  service?: string;
  is_group: boolean;
  sender?: string;
  sender_name?: string;
  is_from_me: boolean;
  text?: string;
  text_truncated: boolean;
  created_at: string;
  is_read?: boolean;
  attachment_count: number;
};

export type SendInput = {
  to?: string;
  chatId?: number;
  text?: string;
  file?: string;
  service?: "auto" | "imessage" | "sms";
  region?: string;
};

export type SendResult = {
  ok?: boolean;
  id?: number;
  guid?: string;
};

export type ListMessagesInput = {
  chatId?: number;
  limit: number;
  since?: string;
  until?: string;
  chatLimit?: number;
};

export type ListMessagesResult = {
  count: number;
  truncated: boolean;
  chats_scanned: number;
  messages: PublicMessage[];
  chats: ImsgChat[];
  errors?: { chat_id: number; message: string }[];
};

export type RequestOptions = {
  timeoutMs?: number;
  /** Retry once after the imsg process dies. Never enable this for send. */
  retry?: boolean;
};

export interface ImsgClient {
  request<T>(
    method: string,
    params?: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<T>;
}
