#!/bin/bash
# Confirm imsg can read Messages and that the RPC surface is present.
# Run this in the same macOS user session that will run the MCP server.
set -euo pipefail

IMSG="${IMSG_PATH:-imsg}"

echo "imsg: $("$IMSG" --version)"
echo "rpc help:"
"$IMSG" rpc --help >/dev/null
echo "latest chat:"
"$IMSG" chats --limit 1
echo "imsg can read the Messages database."
echo "Sending still needs Automation permission for Messages. Trigger it once with:"
echo "  $IMSG send --to '+1XXXXXXXXXX' --text 'imsg permission check'"
