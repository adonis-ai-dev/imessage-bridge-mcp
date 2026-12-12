import { spawn, type SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { StringDecoder } from "node:string_decoder";
import type { ImsgClient, RequestOptions } from "./types.js";

const READ_TIMEOUT_MS = 20_000;
const FULL_DISK_ACCESS_HINT =
  "imsg cannot read ~/Library/Messages/chat.db. Grant Full Disk Access to the app that launches this server (Terminal, node, or the LaunchAgent) and to imsg, then start it again.";

type RpcErrorBody = {
  code?: number;
  message?: string;
  data?: unknown;
};

type RpcLine = {
  id?: string | number | null;
  result?: unknown;
  error?: RpcErrorBody;
  method?: string;
};

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
};

export class ImsgRpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown,
    readonly retrySafe?: boolean,
  ) {
    super(message);
    this.name = "ImsgRpcError";
  }
}

/** Minimal child-process surface so tests can substitute a fake imsg. */
export type RpcProcess = {
  stdin: EventEmitter & {
    write(chunk: string, cb?: (error?: Error | null) => void): boolean;
    end(): void;
  };
  stdout: EventEmitter;
  stderr: EventEmitter;
  killed: boolean;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "error" | "close", listener: (...args: unknown[]) => void): void;
};

export type SpawnImsg = (command: string, args: readonly string[]) => RpcProcess;

export type ImsgRpcClientOptions = {
  cliPath?: string;
  dbPath?: string;
  spawnImsg?: SpawnImsg;
};

/**
 * Long-lived `imsg rpc` child. OpenClaw uses the same pattern: one process,
 * JSON-RPC 2.0, one JSON object per line on stdin/stdout. Stderr is diagnostics.
 */
export class ImsgRpcClient implements ImsgClient {
  private readonly cliPath: string;
  private readonly dbPath?: string;
  private readonly spawnImsg: SpawnImsg;
  private child: RpcProcess | null = null;
  private starting: Promise<void> | null = null;
  private generation = 0;
  private stopped = false;
  private nextId = 1;
  private readonly pending = new Map<string, Pending>();
  private stdoutBuffer = "";
  private stderrBuffer = "";
  private stdoutDecoder = new StringDecoder("utf8");
  private stderrDecoder = new StringDecoder("utf8");
  private fullDiskAccessError: string | null = null;

  constructor(options: ImsgRpcClientOptions = {}) {
    this.cliPath = options.cliPath?.trim() || "imsg";
    this.dbPath = options.dbPath?.trim() || undefined;
    this.spawnImsg = options.spawnImsg ?? defaultSpawn;
  }

  async request<T>(
    method: string,
    params?: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<T> {
    try {
      return await this.requestOnce<T>(method, params, options);
    } catch (error) {
      if (!options?.retry || error instanceof ImsgRpcError || !isTransportError(error)) {
        throw error;
      }
      return this.requestOnce<T>(method, params, options);
    }
  }

  async close(): Promise<void> {
    this.stopped = true;
    const child = this.child;
    this.child = null;
    this.generation += 1;
    if (!child) {
      this.failAll(new Error("imsg rpc closed"));
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (!child.killed) child.kill("SIGTERM");
        resolve();
      }, 500);
      child.on("close", () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        child.stdin.end();
      } catch {
        // The pipe may already be gone.
      }
    });
    this.failAll(new Error("imsg rpc closed"));
  }

  private async requestOnce<T>(
    method: string,
    params?: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<T> {
    if (this.stopped) throw new Error("imsg rpc client is closed");
    await this.ensureStarted();
    const child = this.child;
    if (!child) throw new Error("imsg rpc is not running");

    const id = this.nextId++;
    const line = `${JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: params ?? {},
    })}\n`;
    const timeoutMs = options?.timeoutMs ?? READ_TIMEOUT_MS;
    const key = String(id);

    const response = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(`imsg rpc timed out waiting for ${method}`));
      }, timeoutMs);
      this.pending.set(key, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
    });

    child.stdin.write(line, (error) => {
      if (!error) return;
      const pending = this.pending.get(key);
      if (!pending) return;
      if (pending.timer) clearTimeout(pending.timer);
      this.pending.delete(key);
      pending.reject(error instanceof Error ? error : new Error(String(error)));
    });

    return response;
  }

  private async ensureStarted(): Promise<void> {
    if (this.child) return;
    if (!this.starting) {
      this.starting = this.start().finally(() => {
        this.starting = null;
      });
    }
    await this.starting;
  }

  private async start(): Promise<void> {
    if (this.stopped) throw new Error("imsg rpc client is closed");
    const args = ["rpc", "--json"];
    if (this.dbPath) args.push("--db", this.dbPath);

    let child: RpcProcess;
    try {
      child = this.spawnImsg(this.cliPath, args);
    } catch (error) {
      throw missingBinary(this.cliPath, error);
    }

    const generation = ++this.generation;
    this.child = child;
    this.stdoutBuffer = "";
    this.stderrBuffer = "";
    this.stdoutDecoder = new StringDecoder("utf8");
    this.stderrDecoder = new StringDecoder("utf8");

    child.stdout.on("data", (chunk: unknown) => {
      if (this.generation !== generation) return;
      this.acceptStdout(chunk);
    });
    child.stderr.on("data", (chunk: unknown) => {
      if (this.generation !== generation) return;
      this.acceptStderr(chunk);
    });

    const fail = (error: unknown) => {
      if (this.generation !== generation) return;
      const wrapped = error instanceof Error ? error : new Error(String(error));
      this.finish(generation, missingBinary(this.cliPath, wrapped));
      try {
        child.kill("SIGTERM");
      } catch {
        // Already exited.
      }
    };

    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.stderr.on("error", fail);
    child.on("close", (...closeArgs: unknown[]) => {
      if (this.generation !== generation) return;
      this.flushStdout();
      this.flushStderr();
      const code = typeof closeArgs[0] === "number" ? closeArgs[0] : null;
      const signal = typeof closeArgs[1] === "string" ? closeArgs[1] : null;
      this.finish(generation, this.closeError(code, signal));
    });
  }

  private acceptStdout(chunk: unknown): void {
    const text = typeof chunk === "string" ? chunk : this.stdoutDecoder.write(asBuffer(chunk));
    this.stdoutBuffer = consumeLines(this.stdoutBuffer + text, (line) => this.handleLine(line));
  }

  private acceptStderr(chunk: unknown): void {
    const text = typeof chunk === "string" ? chunk : this.stderrDecoder.write(asBuffer(chunk));
    this.stderrBuffer = consumeLines(this.stderrBuffer + text, (line) => this.noteStderr(line));
  }

  private flushStdout(): void {
    this.stdoutBuffer += this.stdoutDecoder.end();
    if (!this.stdoutBuffer.trim()) {
      this.stdoutBuffer = "";
      return;
    }
    const line = this.stdoutBuffer;
    this.stdoutBuffer = "";
    this.handleLine(line);
  }

  private flushStderr(): void {
    this.stderrBuffer += this.stderrDecoder.end();
    if (!this.stderrBuffer.trim()) {
      this.stderrBuffer = "";
      return;
    }
    const line = this.stderrBuffer;
    this.stderrBuffer = "";
    this.noteStderr(line);
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: RpcLine;
    try {
      parsed = JSON.parse(trimmed) as RpcLine;
    } catch (error) {
      console.error(`imsg rpc: ignored a non-JSON line: ${(error as Error).message}`);
      return;
    }
    if (parsed.id === undefined || parsed.id === null) return;

    const pending = this.pending.get(String(parsed.id));
    if (!pending) return;
    if (pending.timer) clearTimeout(pending.timer);
    this.pending.delete(String(parsed.id));

    if (parsed.error) {
      pending.reject(formatRpcError(parsed.error));
      return;
    }
    pending.resolve(parsed.result);
  }

  private noteStderr(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    const normalized = trimmed.toLowerCase();
    if (normalized.includes("full disk access") && normalized.includes("chat.db")) {
      this.fullDiskAccessError = FULL_DISK_ACCESS_HINT;
    }
    console.error(`imsg: ${trimmed}`);
  }

  private closeError(code: number | null, signal: string | null): Error {
    if (this.fullDiskAccessError) return new Error(this.fullDiskAccessError);
    if (code !== 0 && code !== null) {
      return new Error(`imsg rpc exited (${signal ? `signal ${signal}` : `code ${code}`})`);
    }
    return new Error("imsg rpc closed");
  }

  private finish(generation: number, error: Error): void {
    if (this.generation !== generation) return;
    this.generation += 1;
    this.child = null;
    this.failAll(error);
  }

  private failAll(error: Error): void {
    for (const [key, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      this.pending.delete(key);
      pending.reject(error);
    }
  }
}

function defaultSpawn(command: string, args: readonly string[]): RpcProcess {
  const options: SpawnOptions = {
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
  };
  const child = spawn(command, args, options);
  if (!child.stdin || !child.stdout || !child.stderr) {
    child.kill("SIGTERM");
    throw new Error(`Failed to open pipes for ${command}`);
  }
  return child as unknown as RpcProcess;
}

function consumeLines(buffer: string, onLine: (line: string) => void): string {
  let rest = buffer;
  let newline = rest.indexOf("\n");
  while (newline !== -1) {
    const line = rest.slice(0, newline).replace(/\r$/, "");
    rest = rest.slice(newline + 1);
    onLine(line);
    newline = rest.indexOf("\n");
  }
  return rest;
}

function asBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  return Buffer.from(String(chunk));
}

function missingBinary(cliPath: string, error: unknown): Error {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT") {
    return new Error(
      `imsg was not found at ${cliPath}. On the Messages Mac, install it with: brew install steipete/tap/imsg`,
    );
  }
  return error instanceof Error ? error : new Error(String(error));
}

function isTransportError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.message.startsWith("imsg rpc closed") ||
    error.message.startsWith("imsg rpc exited") ||
    error.message.startsWith("imsg rpc is not running")
  );
}

function formatRpcError(error: RpcErrorBody): ImsgRpcError {
  const base = error.message?.trim() || "imsg rpc error";
  const code = typeof error.code === "number" ? error.code : undefined;
  let detail = "";
  let retrySafe: boolean | undefined;
  if (typeof error.data === "string") {
    detail = error.data;
  } else if (error.data && typeof error.data === "object") {
    const data = error.data as Record<string, unknown>;
    if (typeof data.retry_safe === "boolean") retrySafe = data.retry_safe;
    if (typeof data.detail === "string") detail = data.detail;
    else if (typeof data.disposition === "string") detail = data.disposition;
  }

  const parts = [code === undefined ? base : `${base} (code ${code})`];
  if (detail) parts.push(detail);
  if (code === -32001 || retrySafe === false) {
    parts.push("Do not send the message again automatically; delivery may already have happened.");
  }
  if (code === -32002) {
    parts.push("Grant Full Disk Access to this process and to imsg, then retry the read.");
  }
  return new ImsgRpcError(parts.join(" "), code, error.data, retrySafe);
}

export function buildSendParams(input: {
  to?: string;
  chatId?: number;
  text?: string;
  file?: string;
  service?: "auto" | "imessage" | "sms";
  region?: string;
}): Record<string, unknown> {
  const text = input.text?.trim();
  const file = input.file?.trim();
  if (!text && !file) throw new Error("A message needs text or a file.");
  if (text && text.length > 10_000) throw new Error("Message text is longer than 10000 characters.");

  const to = input.to?.trim();
  const hasChat = input.chatId !== undefined;
  if (hasChat === Boolean(to)) {
    throw new Error("Provide exactly one destination: to, or chat_id.");
  }
  if (hasChat && (!Number.isInteger(input.chatId) || (input.chatId ?? 0) <= 0)) {
    throw new Error("chat_id must be a positive integer.");
  }
  if (file && !file.startsWith("/")) {
    throw new Error("file must be an absolute path on the Mac.");
  }

  const params: Record<string, unknown> = {};
  if (hasChat) params.chat_id = input.chatId;
  else params.to = to;
  if (text) params.text = text;
  if (file) params.file = file;
  if (!hasChat && input.service) params.service = input.service;
  if (!hasChat && input.region?.trim()) params.region = input.region.trim();
  return params;
}

export const SEND_TIMEOUT_MS = 60_000;
