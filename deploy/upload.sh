#!/bin/bash
# Upload this project to the Messages Mac. Re-run it after local edits.
# A remote .env is left in place.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

KEY="${IMESSAGE_MCP_SSH_KEY:?Set IMESSAGE_MCP_SSH_KEY to your .pem path}"
TARGET="${IMESSAGE_MCP_SSH_TARGET:?Set IMESSAGE_MCP_SSH_TARGET, e.g. ec2-user@<mac-host>}"
REMOTE_DIR="${IMESSAGE_MCP_REMOTE_DIR:-imessage-mcp}"

if [[ ! -f "$KEY" ]]; then
  echo "SSH key not found: $KEY" >&2
  exit 1
fi

FILES=(
  src
  deploy
  package.json
  package-lock.json
  tsconfig.json
  README.md
  .env.example
  .gitignore
)

for file in "${FILES[@]}"; do
  if [[ ! -e "$file" ]]; then
    echo "Missing $file. Run this script from the project that contains it." >&2
    exit 1
  fi
done

echo "Uploading $ROOT to $TARGET:~/$REMOTE_DIR"
ssh -i "$KEY" "$TARGET" "mkdir -p ~/$REMOTE_DIR"
scp -i "$KEY" -r "${FILES[@]}" "$TARGET:~/$REMOTE_DIR/"
echo "Upload finished. On the Mac: cd ~/$REMOTE_DIR && npm install && npm run build"
