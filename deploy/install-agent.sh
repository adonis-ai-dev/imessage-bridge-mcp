#!/bin/bash
# Install a per-user LaunchAgent that runs the MCP server in the GUI session.
# Run this on the signed-in macOS host, from a Terminal window in that session.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Run this on the macOS host where Messages is signed in." >&2
  exit 1
fi

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

if [[ -z "${IMESSAGE_MCP_TOKEN:-}" ]]; then
  echo "Set IMESSAGE_MCP_TOKEN in the environment or in .env first." >&2
  echo "Generate one with: openssl rand -hex 32" >&2
  exit 1
fi

if [[ ! -f dist/index.js ]]; then
  echo "Build the server first: npm run build" >&2
  exit 1
fi

NODE_BIN="$(command -v node)"
IMSG_BIN="$(command -v imsg || true)"
if [[ -z "$IMSG_BIN" ]]; then
  echo "imsg is not on PATH. Install it with: brew install steipete/tap/imsg" >&2
  exit 1
fi

export NODE_BIN
export IMSG_BIN
export ROOT
export PATH_VALUE="$(dirname "$NODE_BIN"):$(dirname "$IMSG_BIN"):/usr/bin:/bin:/usr/sbin:/sbin"
export HOST="${IMESSAGE_MCP_HOST:-127.0.0.1}"
export PORT="${IMESSAGE_MCP_PORT:-3333}"
export PLIST_DEST="$HOME/Library/LaunchAgents/ai.imessage-mcp.plist"
DOMAIN="gui/$(id -u)"

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

node --input-type=module <<'EOF'
import { readFileSync, writeFileSync } from "node:fs";

const replacements = new Map([
  ["__NODE__", process.env.NODE_BIN ?? ""],
  ["__ROOT__", process.env.ROOT ?? ""],
  ["__IMSG__", process.env.IMSG_BIN ?? ""],
  ["__PATH__", process.env.PATH_VALUE ?? ""],
  ["__HOST__", process.env.HOST ?? ""],
  ["__PORT__", process.env.PORT ?? ""],
  ["__TOKEN__", process.env.IMESSAGE_MCP_TOKEN ?? ""],
  ["__HOME__", process.env.HOME ?? ""],
]);

let text = readFileSync("deploy/ai.imessage-mcp.plist.template", "utf8");
for (const [key, value] of replacements) {
  if (!value) throw new Error(`Missing a value for ${key}.`);
  if (value.includes("<") || value.includes("&") || value.includes('"')) {
    throw new Error(`Refusing to write ${key} into the plist because it contains XML markup.`);
  }
  text = text.split(key).join(value);
}
if (text.includes("__")) {
  throw new Error("The plist template still has unsubstituted placeholders.");
}
writeFileSync(process.env.PLIST_DEST ?? "", text, { mode: 0o600 });
EOF

launchctl bootout "$DOMAIN/ai.imessage-mcp" >/dev/null 2>&1 || true
launchctl bootstrap "$DOMAIN" "$PLIST_DEST"
launchctl enable "$DOMAIN/ai.imessage-mcp"
launchctl kickstart -k "$DOMAIN/ai.imessage-mcp"

echo "LaunchAgent ai.imessage-mcp is loaded in the GUI session."
echo "Health check: curl -s http://${HOST}:${PORT}/health"
echo "Logs: $HOME/Library/Logs/imessage-mcp.err"
