#!/bin/bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Thendral AI Ltd.
# Run a basic Freesail stack: the gateway, the basic agent and a UI.
# Usage: example/run-all.sh
#        UI_APP=lit-app example/run-all.sh   # the Lit app instead of the React app
#
# The agent's settings (a model provider's key) are in example/agent/.env:
# copy agent/.env.example there and fill it in.
#
#   - Gateway: MCP for the agent (port 3000, localhost only), A2UI over HTTP/SSE for the UI (port 3001)
#   - Agent:   connects to the gateway's MCP and claims each client that connects
#   - UI:      Vite dev server (React on 5173, Lit on 5174)

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
UI_APP="${UI_APP:-react-app}"
case "$UI_APP" in
  react-app) UI_PORT=5173 ;;
  lit-app) UI_PORT=5174 ;;
  *) echo "UI_APP is react-app or lit-app"; exit 1 ;;
esac
MCP_PORT="${MCP_PORT:-3000}"
GATEWAY_PORT="${GATEWAY_PORT:-3001}"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'

if [ ! -f "$SCRIPT_DIR/agent/.env" ] && [ -z "${ANTHROPIC_API_KEY:-}${OPENAI_API_KEY:-}${GOOGLE_API_KEY:-}" ]; then
  echo -e "${RED}The agent needs a model provider's key:${NC} copy example/agent/.env.example to .env there and fill it in."
  exit 1
fi

# Stop if an earlier run is still listening.
BUSY=""
for PORT in "$MCP_PORT" "$GATEWAY_PORT" "$UI_PORT"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then BUSY="$BUSY $PORT"; fi
done
if [ -n "$BUSY" ]; then
  echo -e "${RED}Already in use:${BUSY}.${NC} An earlier run may still be going; stop it first."
  exit 1
fi

GATEWAY_PID=""; AGENT_PID=""; UI_PID=""
cleanup() {
  echo ""
  echo -e "${YELLOW}Shutting down...${NC}"
  [ -n "$UI_PID" ] && kill "$UI_PID" 2>/dev/null
  [ -n "$AGENT_PID" ] && kill "$AGENT_PID" 2>/dev/null
  [ -n "$GATEWAY_PID" ] && kill "$GATEWAY_PID" 2>/dev/null
  exit 0
}
trap cleanup SIGINT SIGTERM

cd "$ROOT_DIR"
echo -e "${BLUE}Installing dependencies and building the packages...${NC}"
npm install
npm run build

echo -e "${BLUE}[Gateway]${NC} Starting on HTTP port ${GATEWAY_PORT}, MCP port ${MCP_PORT}"
cd "$SCRIPT_DIR"
npx freesail run gateway &
GATEWAY_PID=$!
for _ in $(seq 1 120); do
  (exec 3<>"/dev/tcp/127.0.0.1/${MCP_PORT}") 2>/dev/null && break
  if ! kill -0 "$GATEWAY_PID" 2>/dev/null; then echo -e "${RED}[Gateway]${NC} Stopped while starting; see its log above"; exit 1; fi
  sleep 1
done

echo -e "${BLUE}[Agent]${NC} Starting"
cd "$SCRIPT_DIR/agent"
npm run dev &
AGENT_PID=$!

echo -e "${BLUE}[UI]${NC} Starting ${UI_APP} on port ${UI_PORT}"
cd "$SCRIPT_DIR/$UI_APP"
rm -rf node_modules/.vite
npm run dev &
UI_PID=$!
cd "$ROOT_DIR"

sleep 2
echo ""
echo -e "${GREEN}Running:${NC} open http://localhost:${UI_PORT}"
echo -e "${YELLOW}Press Ctrl+C to stop${NC}"
wait
