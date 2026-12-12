export type TransportMode = "stdio" | "http";

export type AppConfig = {
  transport: TransportMode;
  imsgPath: string;
  dbPath?: string;
  host: string;
  port: number;
  token?: string;
  allowRemote: boolean;
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host);
}

export function loadConfig(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): AppConfig {
  const transport: TransportMode =
    argv.includes("--http") || env.IMESSAGE_MCP_TRANSPORT === "http" ? "http" : "stdio";
  const imsgPath = (env.IMSG_PATH || env.IMSG_CLI_PATH || "imsg").trim() || "imsg";
  const dbPath = env.IMSG_DB_PATH?.trim() || undefined;
  const host = (env.IMESSAGE_MCP_HOST || "127.0.0.1").trim() || "127.0.0.1";
  const port = parsePort(env.IMESSAGE_MCP_PORT);
  const token = env.IMESSAGE_MCP_TOKEN?.trim() || undefined;
  const allowRemote = env.IMESSAGE_MCP_ALLOW_REMOTE === "1";

  if (transport === "http") {
    if (!token) {
      throw new Error(
        "HTTP mode requires IMESSAGE_MCP_TOKEN. Generate one with: openssl rand -hex 32",
      );
    }
    if (!isLoopbackHost(host) && !allowRemote) {
      throw new Error(
        `Refusing to bind ${host}. Use 127.0.0.1 and an SSH tunnel, or set IMESSAGE_MCP_ALLOW_REMOTE=1 to bind a reachable address.`,
      );
    }
  }

  return { transport, imsgPath, dbPath, host, port, token, allowRemote };
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return 3333;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`IMESSAGE_MCP_PORT must be an integer from 1 to 65535 (received ${raw})`);
  }
  return port;
}
