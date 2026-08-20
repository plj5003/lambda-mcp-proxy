#!/usr/bin/env bash
# mcp-bridge.sh — expose a stdio lambda-mcp-proxy server as a network MCP
# endpoint (streamable-HTTP /mcp + SSE /sse) for LiteLLM on Unraid Tower.
#
# Usage: mcp-bridge.sh <server>
#   server in: jina gws linear slack telegram ebay fourget
#
# Env: MCP_BRIDGE_KEY (shared X-API-Key; injected by mcp-bridge@.service from
#      SSM /spark/mcp-bridge/api-key). Without it the bridge listens unauthenticated.
set -euo pipefail

SERVER="${1:?usage: mcp-bridge.sh <server>}"

# Resolve the shared API key. Prefer an injected env var; otherwise fetch from
# SSM directly so this works even on a cold boot (no chicken-and-egg with
# systemd's EnvironmentFile, which is loaded *before* ExecStartPre).
if [ -z "${MCP_BRIDGE_KEY:-}" ]; then
  MCP_BRIDGE_KEY="$(ssme get /spark/mcp-bridge/api-key 2>/dev/null || true)"
fi

case "$SERVER" in
  jina)     PORT=9601 ;;
  gws)      PORT=9602 ;;
  linear)   PORT=9603 ;;
  slack)    PORT=9604 ;;
  telegram) PORT=9605 ;;
  ebay)     PORT=9606 ;;
  fourget)  PORT=9607 ;;
  *) echo "unknown server: ${SERVER}" >&2; exit 1 ;;
esac

CONF="/home/spark/repo/lambda-mcp-proxy/${SERVER}.json"
[ -f "$CONF" ] || { echo "missing config: ${CONF}" >&2; exit 1; }

EXTRA=()
if [ -n "${MCP_BRIDGE_KEY:-}" ]; then
  EXTRA+=(--apiKey "$MCP_BRIDGE_KEY")
fi

exec mcp-proxy --host 0.0.0.0 --port "$PORT" --endpoint /mcp "${EXTRA[@]}" \
  -- /home/spark/.local/bin/mcp-lambda-proxy "$CONF"