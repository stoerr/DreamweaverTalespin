#!/usr/bin/env bash
# Smoke test: runs the story server from this checkout (not from the packaged zip)
# in a fresh temporary directory, uploads a tiny two-chapter story and checks
# the main endpoints, chapter/cover generation and the log.
#
# Needs OPENAI_API_KEY in the environment. The key is never printed or written to disk.
# Optional: CHAT_MODEL (default gpt-6.2-sol), IMAGE_MODEL (default gpt-image-2.5-flare), PORT (default 3199).
#
# Exit codes:
#   20 OPENAI_API_KEY not set
#   21 server did not start
#   22 one or more checks failed (the work directory is kept)
set -uo pipefail

SCRIPT_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd -P)"
CHAT_MODEL="${CHAT_MODEL:-gpt-6.2-sol}"
IMAGE_MODEL="${IMAGE_MODEL:-gpt-image-2.5-flare}"
PORT="${PORT:-3199}"
SLUG="smoke-test"
BASE="http://localhost:${PORT}"

if [[ -z "${OPENAI_API_KEY:-}" ]]; then
  echo "OPENAI_API_KEY is not set" >&2
  exit 20
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/dwt-smoke.XXXXXX")"
TOKEN="smoke-$(date +%s)"
SERVER_PID=""

cleanup() {
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

FAILURES=0
check() { # check <label> <expected> <actual>
  if [[ "$2" == "$3" ]]; then
    echo "PASS $1 ($3)"
  else
    echo "FAIL $1: expected $2, got $3"
    FAILURES=$((FAILURES + 1))
  fi
}

cat > "$WORK/server.conf" <<EOF
port=${PORT}
baseUrl=${BASE}
storiesDir=./stories
chatModel=${CHAT_MODEL}
imageModel=${IMAGE_MODEL}
ttsModel=tts-1
voice=alloy
importToken=${TOKEN}
EOF

cat > "$WORK/export.json" <<'EOF'
{
  "version": 1,
  "settings": {"storyPrompt": "A tiny tale about a lighthouse cat.", "language": "en"},
  "storyState": {
    "storyTitle": "Smoke Test Lighthouse",
    "storySubtitle": "A Very Short Tale",
    "storyDescription": "A cat keeps watch over a lighthouse at dusk.",
    "storyCharacters": [{"name": "Miso", "description": "A grey cat who guards the lamp."}],
    "outline": [
      {"title": "The Lamp", "description": "Miso climbs the stairs at dusk.", "details": "Miso lights the lamp and watches the sea."},
      {"title": "The Ship", "description": "A small boat appears in the fog.", "details": "The lamp guides the boat home."}
    ]
  }
}
EOF

echo "Working directory: $WORK"
(cd "$WORK" && node "$ROOT_DIR/storyserver/server.js" >"$WORK/server.out" 2>&1 &)
# Find the PID of the node process we just started (the subshell exits immediately).
for _ in $(seq 1 50); do
  SERVER_PID="$(pgrep -f "$ROOT_DIR/storyserver/server.js" | head -n1 || true)"
  if [[ -n "$SERVER_PID" ]] && curl -s -o /dev/null "$BASE/" 2>/dev/null; then break; fi
  sleep 0.2
done
if [[ -z "$SERVER_PID" ]] || ! curl -s -o /dev/null "$BASE/"; then
  echo "Server did not start; output:" >&2
  cat "$WORK/server.out" >&2
  exit 21
fi
echo "Server running (pid $SERVER_PID) on $BASE"

# Root redirects to the story list, which itself must answer 200.
check "GET / redirects" "302" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/")"
check "GET /storyindex.html" "200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/storyindex.html")"

# Upload the tiny story with the packaged upload script.
(cd "$WORK" && bash "$ROOT_DIR/bin/uploadstory.sh" "$WORK/export.json" "$SLUG") >"$WORK/upload.out" 2>&1
UPLOAD_RC=$?
check "uploadstory.sh" "0" "$UPLOAD_RC"

# Generate chapters 1 and 2 (in parallel, to exercise the lock handling) and the cover.
curl -s -o "$WORK/ch1.md" -w '%{http_code}' "$BASE/stories/$SLUG/chapters/1.md" >"$WORK/ch1.code" &
curl -s -o "$WORK/ch2.md" -w '%{http_code}' "$BASE/stories/$SLUG/chapters/2.md" >"$WORK/ch2.code" &
curl -s -o "$WORK/ch2b.md" -w '%{http_code}' "$BASE/stories/$SLUG/chapters/2.md" >"$WORK/ch2b.code" &
cover_url="$BASE/stories/$SLUG/cover.jpg"
check "cover accepted for background generation" "202" "$(curl -s -o /dev/null -w '%{http_code}' "$cover_url")"
check "story index status" "200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/stories/$SLUG/index.html")"
wait

check "chapter 1 status" "200" "$(cat "$WORK/ch1.code")"
check "chapter 2 status" "200" "$(cat "$WORK/ch2.code")"
check "chapter 2 (parallel request) status" "200" "$(cat "$WORK/ch2b.code")"
for ((attempt = 0; attempt < 160; attempt++)); do
  cover_code="$(curl -s -I -o /dev/null -w '%{http_code}' "$cover_url")"
  [[ "$cover_code" == "202" ]] || break
  sleep 2
done
check "cover ready" "200" "$cover_code"

LOG_SRC="$WORK/server.out"

for f in "$WORK/stories/$SLUG/chapters/001.md" "$WORK/stories/$SLUG/chapters/002.md" "$WORK/stories/$SLUG/cover.jpg"; do
  if [[ ! -s "$f" ]]; then
    echo "FAIL missing or empty: ${f#"$WORK"/}"
    FAILURES=$((FAILURES + 1))
  fi
done

CH2_COUNT="$(grep -c 'Generating chapter 2 ' "$LOG_SRC" || true)"
check "chapter 2 generated exactly once" "1" "$CH2_COUNT"
COVER_COUNT="$(grep -c 'Generating cover ' "$LOG_SRC" || true)"
check "cover generated exactly once" "1" "$COVER_COUNT"

ERR_COUNT="$(grep -c ' ERROR ' "$LOG_SRC" || true)"
check "no ERROR lines in log" "0" "$ERR_COUNT"
if [[ "$ERR_COUNT" != "0" ]]; then grep ' ERROR ' "$LOG_SRC" >&2; fi

if [[ "$FAILURES" -gt 0 ]]; then
  echo "Smoke test FAILED with $FAILURES problem(s). Server output: $LOG_SRC"
  # Keep the work directory for inspection.
  trap - EXIT
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true
  echo "Kept $WORK for inspection."
  exit 22
fi
echo "Smoke test PASSED"
exit 0
