#!/usr/bin/env node
import { resolve } from "node:path";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "./config.js";
import { loadDotEnv } from "./env.js";
import { startHttp } from "./http.js";
import { ImsgRpcClient } from "./imsg/rpc-client.js";
import { createMcpServer } from "./server.js";

let closing = false;
let imsg: ImsgRpcClient | undefined;

async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await imsg?.close();
}

loadDotEnv(resolve(process.cwd(), ".env"));

const config = loadConfig(process.argv.slice(2));
imsg = new ImsgRpcClient({
  cliPath: config.imsgPath,
  dbPath: config.dbPath,
});

if (config.transport === "http") {
  try {
    const httpServer = await startHttp(config, () => createMcpServer(imsg));
    const stop = () => {
      void httpServer.close().finally(() => {
        void shutdown().finally(() => process.exit(0));
      });
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    await shutdown();
    process.exit(1);
  }
} else {
  console.error("imessage-mcp listening on stdio");
  const handle = serveStdio(() => {
    const server = createMcpServer(imsg);
    const previous = server.server.onclose;
    server.server.onclose = () => {
      previous?.();
      void shutdown();
    };
    return server;
  });

  const stop = () => {
    void handle.close().finally(() => {
      void shutdown();
    });
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
