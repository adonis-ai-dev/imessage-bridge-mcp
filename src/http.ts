import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, type McpServer } from "@modelcontextprotocol/server";
import { isLoopbackHost, type AppConfig } from "./config.js";

export type HttpServer = {
  close(): Promise<void>;
};

export function startHttp(config: AppConfig, factory: () => McpServer): Promise<HttpServer> {
  if (!config.token) throw new Error("HTTP mode requires IMESSAGE_MCP_TOKEN.");

  const handler = createMcpHandler(factory);
  const nodeHandler = toNodeHandler(handler);
  const validateHost = localhostHostValidation();
  const validateOrigin = localhostOriginValidation();
  const loopback = isLoopbackHost(config.host);
  const token = config.token;

  const server = createServer((req, res) => {
    const path = req.url?.split("?")[0] ?? "/";
    if (req.method === "GET" && path === "/health") {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (!authorized(req, token)) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    if (loopback && (!validateHost(req, res) || !validateOrigin(req, res))) return;
    if (path !== "/mcp") {
      sendJson(res, 404, { error: "not found" });
      return;
    }
    void nodeHandler(req, res);
  });

  return new Promise((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        reject(new Error(`Port ${config.port} is already in use on ${config.host}.`));
        return;
      }
      reject(error);
    });
    server.listen(config.port, config.host, () => {
      console.error(`imessage-mcp listening on http://${config.host}:${config.port}/mcp`);
      resolve({
        close: () =>
          new Promise<void>((done, fail) => {
            server.close((error) => (error ? fail(error) : done()));
          }),
      });
    });
  });
}

function authorized(req: IncomingMessage, expected: string): boolean {
  const presented = [bearerToken(req), queryToken(req)];
  return presented.some((candidate) => candidate !== undefined && tokensEqual(candidate, expected));
}

function bearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== "string") return undefined;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1];
}

function queryToken(req: IncomingMessage): string | undefined {
  const raw = req.url;
  if (!raw) return undefined;
  const query = raw.startsWith("?") ? raw.slice(1) : (raw.split("?")[1] ?? "");
  if (!query) return undefined;
  const token = new URLSearchParams(query).get("token")?.trim();
  return token || undefined;
}

function tokensEqual(provided: string, expected: string): boolean {
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}
