#!/bin/zsh
# Dedicated Ollama instance for the pilot's reflex loop.
#
# Why a second instance: the main Ollama (port 11434) runs one request at a time
# (OLLAMA_NUM_PARALLEL=1) and other tools on this Mac use the same qwen4 model.
# Every one of their requests evicts the pilot's cached conversation, so the next step pays a full
# re-read (seconds instead of ~100 ms). This instance shares the model files on
# disk but keeps its own loaded copy (~31 GB) and its own cache.
#
# Usage: scripts/pilot-ollama.sh            (foreground)
#        PILOT_OLLAMA_PORT=11436 scripts/pilot-ollama.sh
set -euo pipefail
PORT="${PILOT_OLLAMA_PORT:-11435}"
export OLLAMA_HOST="127.0.0.1:${PORT}"   # loopback only
export OLLAMA_NUM_PARALLEL=1             # one session, one cache slot
export OLLAMA_KEEP_ALIVE=30m             # keep the model and cache warm between tasks
export OLLAMA_NOPRUNE=1                  # never prune blobs shared with the main instance
exec ollama serve
