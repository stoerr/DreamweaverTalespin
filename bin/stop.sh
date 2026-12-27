#!/usr/bin/env bash
set -euo pipefail

WORK_DIR="${PWD:-$(pwd)}"
PID_FILE="$WORK_DIR/logs/dreamweaver.pid"

if [ ! -f "$PID_FILE" ]; then
  echo "No PID file found at $PID_FILE."
  exit 0
fi

PID="$(cat "$PID_FILE")"
if [[ ! "$PID" =~ ^[1-9][0-9]+$ ]]; then
  echo "Invalid PID file: $PID_FILE" >&2
  exit 1
fi
if ps -p "$PID" > /dev/null 2>&1; then
  if ! ps -p "$PID" -o command= | grep -q '/storyserver/server\.js'; then
    echo "PID $PID is not the story server. Check $PID_FILE." >&2
    exit 1
  fi
  kill "$PID"
  for ((i=0; i<100; i++)); do
    if ! kill -0 "$PID" 2>/dev/null; then break; fi
    sleep 0.1
  done
  if kill -0 "$PID" 2>/dev/null; then
    echo "Story server is still running (PID $PID)." >&2
    exit 1
  fi
  echo "Stopped storyserver (PID $PID)."
else
  echo "No running process with PID $PID."
fi

rm -f "$PID_FILE"
