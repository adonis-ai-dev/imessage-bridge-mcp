import assert from "node:assert/strict";
import { createServer } from "node:net";
import { describe, it } from "node:test";
import { startHttp } from "./http.js";
import type { ImsgClient } from "./imsg/types.js";
import { createMcpServer } from "./server.js";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

describe("HTTP transport", () => {
  it("serves health without a token and rejects MCP calls that omit one", async () => {
    const port = await freePort();
    const imsg: ImsgClient = {
      async request() {
        throw new Error("imsg should not be called");
      },
    };
    const httpServer = await startHttp(
      {
        transport: "http",
        imsgPath: "imsg",
        host: "127.0.0.1",
        port,
        token: "test-token",
        allowRemote: false,
      },
      () => createMcpServer(imsg),
    );

    try {
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), { ok: true });

      const denied = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST" });
      assert.equal(denied.status, 401);

      const wrong = await fetch(`http://127.0.0.1:${port}/mcp?token=nope`, { method: "POST" });
      assert.equal(wrong.status, 401);

      const missing = await fetch(`http://127.0.0.1:${port}/nope?token=test-token`);
      assert.equal(missing.status, 404);
    } finally {
      await httpServer.close();
    }
  });
});
