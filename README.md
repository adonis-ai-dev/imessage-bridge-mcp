# imessage-mcp

An MCP server that reads and sends iMessage through [`imsg`](https://github.com/openclaw/imsg), the same CLI [OpenClaw](https://docs.openclaw.ai/channels/imessage) uses. It is meant to run on the macOS machine that is signed into Messages, including an EC2 Mac instance.

`imsg` reads `~/Library/Messages/chat.db` and asks Messages.app to send. This server keeps one `imsg rpc --json` process open and talks JSON-RPC over stdin and stdout, which is the same process model OpenClaw uses. Text send, chat list, and history work in imsg's basic mode. Replies, tapbacks, and effects need `imsg launch` and are outside this server.

## Tools

| Tool | What it does |
| --- | --- |
| `send_message` | Sends text or a file. Pass `to` (E.164 number or email) or `chat_id` from a previous list. Use `chat_id` for a group. |
| `list_messages` | Returns the newest messages, up to `limit` (default 50, max 200). With no `chat_id`, it scans the 25 most recently active chats. |
| `summarize_messages` | Reads that same window (default: the last 24 hours) and returns counts, chats waiting on a reply, and short excerpts. The summary is computed locally. |

A list or summary is a recent window. Pass `chat_id`, `since`, `until`, or `hours` when you want a specific thread or range.

## What the Mac needs

- macOS 14 or newer, with Messages signed in as the user that will run this server.
- Node.js 20 or newer.
- `imsg`:

```bash
brew install steipete/tap/imsg
imsg --version
```

Grant **Full Disk Access** to the app that launches the server (Terminal, the `node` binary, and `imsg` if macOS asks). Grant **Automation** for Messages the first time something sends. Run both checks in the same user session the server will use:

```bash
./deploy/check-imsg.sh
imsg send --to "+15551234567" --text "permission check"
```

On an EC2 Mac, open the instance with Screen Sharing, sign into Messages there, and leave that graphical session logged in. A locked screen is fine. Logging out stops Messages automation.

## Run it

```bash
npm install
npm test
npm run build
```

stdio, for a client on the Mac itself:

```json
{
  "mcpServers": {
    "imessage": {
      "command": "node",
      "args": ["/absolute/path/imessage-mcp/dist/index.js"],
      "env": {
        "IMSG_PATH": "/opt/homebrew/bin/imsg"
      }
    }
  }
}
```

HTTP, for a client that reaches the Mac through an SSH tunnel:

```bash
cp .env.example .env
openssl rand -hex 32   # put this in IMESSAGE_MCP_TOKEN
npm run start:http
```

The HTTP server binds to `127.0.0.1:3333`. Pass the token as the `token` query parameter. A `Authorization: Bearer` header is also accepted. `GET /health` returns `{"ok":true}` and no message data.

From your laptop:

```bash
ssh -N -L 3333:127.0.0.1:3333 ec2-user@<mac-host>
```

Cursor config on the laptop:

```json
{
  "mcpServers": {
    "imessage": {
      "url": "http://127.0.0.1:3333/mcp?token=<paste the token>"
    }
  }
}
```

Keep the bind address on loopback. A public listener would expose send and read of your Messages account. `IMESSAGE_MCP_ALLOW_REMOTE=1` exists for a host you have already firewalled, and it still requires the token.

## Keep it running on the Mac

From a Terminal in the graphical session, after `npm run build` and a `.env` with the token:

```bash
./deploy/install-agent.sh
```

This writes `~/Library/LaunchAgents/ai.imessage-mcp.plist` and loads it into the Aqua session. Logs go to `~/Library/Logs/imessage-mcp.log` and `imessage-mcp.err`.

If a send from the agent fails with an AppleEvents error (`-1743`), macOS granted Automation to a different parent process. Run one `imsg send` from the same `node` binary the plist uses, and accept the Messages prompt.

## Configuration

| Variable | Default | Use |
| --- | --- | --- |
| `IMSG_PATH` | `imsg` | Path to the imsg binary. OpenClaw calls this `cliPath`. |
| `IMSG_DB_PATH` | imsg's own default | Passed as `imsg rpc --db`. |
| `IMESSAGE_MCP_HOST` | `127.0.0.1` | HTTP bind address. |
| `IMESSAGE_MCP_PORT` | `3333` | HTTP port. |
| `IMESSAGE_MCP_TOKEN` | unset | Required for HTTP. |
| `IMESSAGE_MCP_ALLOW_REMOTE` | unset | Set to `1` to allow a non-loopback bind. |

`--http` selects the HTTP transport. Otherwise the process speaks MCP on stdio. A `.env` file in the working directory is loaded when a variable is not already set.

## Send behavior

Direct sends can use `service` `auto`, `imessage`, or `sms`. `auto` matches imsg: known SMS threads stay on SMS, and a failed iMessage attempt can retry once over SMS for a plain phone text. Chat-target sends go to that thread's existing service.

If imsg returns code `-32001`, the message may already have been delivered. The tool says so, and this server does not retry a send. Reads are retried once if the `imsg` process exits.
