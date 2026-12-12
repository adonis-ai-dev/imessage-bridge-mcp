import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";
import { buildSendParams, ImsgRpcClient, type RpcProcess } from "./rpc-client.js";

class FakeStdin extends EventEmitter {
  chunks: string[] = [];
  onEnd?: () => void;
  write(chunk: string, cb?: (error?: Error | null) => void): boolean {
    this.chunks.push(chunk);
    this.emit("written", chunk);
    cb?.();
    return true;
  }
  end(): void {
    this.onEnd?.();
  }
}

class FakeProcess extends EventEmitter {
  stdin = new FakeStdin();
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;

  constructor() {
    super();
    this.stdin.onEnd = () => {
      if (!this.killed) this.emit("close", 0, null);
    };
  }

  kill(): boolean {
    this.killed = true;
    this.emit("close", null, "SIGTERM");
    return true;
  }
}

describe("ImsgRpcClient", () => {
  it("sends a JSON-RPC request and reads a split response", async () => {
    let proc: FakeProcess | undefined;
    const client = new ImsgRpcClient({
      cliPath: "/usr/local/bin/imsg",
      dbPath: "/tmp/chat.db",
      spawnImsg: (command, args) => {
        assert.equal(command, "/usr/local/bin/imsg");
        assert.deepEqual(args, ["rpc", "--json", "--db", "/tmp/chat.db"]);
        proc = new FakeProcess();
        proc.stdin.on("written", (chunk: string) => {
          const request = JSON.parse(chunk) as { id: number; method: string; params: { limit: number } };
          assert.equal(request.method, "chats.list");
          assert.equal(request.params.limit, 2);
          const body = JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { chats: [{ id: 7 }] } });
          proc?.stdout.emit("data", Buffer.from(body.slice(0, 12)));
          proc?.stdout.emit("data", Buffer.from(`${body.slice(12)}\n`));
        });
        return proc as unknown as RpcProcess;
      },
    });

    const result = await client.request<{ chats: { id: number }[] }>("chats.list", { limit: 2 });
    assert.deepEqual(result, { chats: [{ id: 7 }] });
    await client.close();
  });

  it("surfaces RPC errors and keeps an uncertain send from looking retryable", async () => {
    const client = new ImsgRpcClient({
      spawnImsg: () => {
        const proc = new FakeProcess();
        proc.stdin.on("written", (chunk: string) => {
          const request = JSON.parse(chunk) as { id: number };
          proc.stdout.emit(
            "data",
            Buffer.from(
              `${JSON.stringify({
                jsonrpc: "2.0",
                id: request.id,
                error: {
                  code: -32001,
                  message: "delivery uncertain",
                  data: { retry_safe: false, disposition: "may_have_completed" },
                },
              })}\n`,
            ),
          );
        });
        return proc as unknown as RpcProcess;
      },
    });

    await assert.rejects(
      () => client.request("send", { to: "+15551212", text: "hi" }, { retry: true }),
      /Do not send the message again/,
    );
    await client.close();
  });

  it("restarts the child and retries a read after the process exits", async () => {
    let starts = 0;
    const client = new ImsgRpcClient({
      spawnImsg: () => {
        starts += 1;
        const proc = new FakeProcess();
        proc.stdin.on("written", (chunk: string) => {
          const request = JSON.parse(chunk) as { id: number; method: string };
          if (starts === 1) {
            proc.emit("close", 1, null);
            return;
          }
          proc.stdout.emit(
            "data",
            Buffer.from(
              `${JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { chats: [] } })}\n`,
            ),
          );
        });
        return proc as unknown as RpcProcess;
      },
    });

    const result = await client.request("chats.list", { limit: 1 }, { retry: true });
    assert.deepEqual(result, { chats: [] });
    assert.equal(starts, 2);
    await client.close();
  });

  it("reports a missing imsg binary", async () => {
    const client = new ImsgRpcClient({
      cliPath: "/missing/imsg",
      spawnImsg: () => {
        const error = new Error("spawn /missing/imsg ENOENT") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      },
    });
    await assert.rejects(() => client.request("status"), /brew install steipete\/tap\/imsg/);
  });
});

describe("buildSendParams", () => {
  it("builds a direct send without extra keys", () => {
    assert.deepEqual(buildSendParams({ to: " +15551212 ", text: " hi ", service: "sms" }), {
      to: "+15551212",
      text: "hi",
      service: "sms",
    });
  });

  it("builds a chat send and rejects a second destination", () => {
    assert.deepEqual(buildSendParams({ chatId: 42, text: "hi" }), {
      chat_id: 42,
      text: "hi",
    });
    assert.throws(() => buildSendParams({ to: "+1", chatId: 4, text: "hi" }), /exactly one/);
    assert.throws(() => buildSendParams({ text: "hi" }), /exactly one/);
    assert.throws(() => buildSendParams({ chatId: 4, file: "note.pdf" }), /absolute path/);
  });
});
