#!/bin/sh
# Raft setup for macOS and Linux
#   1. checks Ollama is installed (points you to the installer if not)
#   2. lets the Raft website talk to your local Ollama (OLLAMA_ORIGINS)
#   3. restarts Ollama and downloads the reading model (about 2 GB, once)
# Nothing is sent anywhere: the model runs on this computer.
set -e
RAFT_SITE="https://nivi9944.github.io"
RAFT_MODEL="qwen2.5:3b"

echo ""
echo "  Raft setup | books that hold hands"
echo "  ----------------------------------"

if ! command -v ollama >/dev/null 2>&1; then
  echo "[1/3] Ollama is not installed."
  echo "      macOS: download it from https://ollama.com/download and open it once."
  echo "      Linux: curl -fsSL https://ollama.com/install.sh | sh"
  echo "      Then run this script again."
  exit 1
fi
echo "[1/3] Ollama is installed."

echo "[2/3] Allowing $RAFT_SITE to reach Ollama on this computer..."
case "$(uname -s)" in
  Darwin)
    launchctl setenv OLLAMA_ORIGINS "$RAFT_SITE"
    osascript -e 'quit app "Ollama"' 2>/dev/null || true
    sleep 2
    open -a Ollama
    ;;
  Linux)
    if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q '^ollama.service'; then
      sudo mkdir -p /etc/systemd/system/ollama.service.d
      printf '[Service]\nEnvironment="OLLAMA_ORIGINS=%s"\n' "$RAFT_SITE" | sudo tee /etc/systemd/system/ollama.service.d/raft.conf >/dev/null
      sudo systemctl daemon-reload
      sudo systemctl restart ollama
    else
      pkill -f "ollama serve" 2>/dev/null || true
      OLLAMA_ORIGINS="$RAFT_SITE" nohup ollama serve >/dev/null 2>&1 &
    fi
    ;;
esac
sleep 5

echo "[3/3] Downloading the reading model $RAFT_MODEL (about 2 GB, only once)..."
ollama pull "$RAFT_MODEL"

echo ""
echo "  All set. Open $RAFT_SITE/edgechat-raft/"
echo "  If your browser asks to let the site reach your local network, allow it."
