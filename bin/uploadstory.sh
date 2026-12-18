#!/usr/bin/env bash
# Exit codes (unique per failure site, see also the other scripts and workflows):
#   10 usage: no arguments
#   11 slug required when reading from stdin
#   12 server.conf not found in the working directory
#   13 no url/baseUrl/port in server.conf
#   14 importToken missing in server.conf
#   15 input file not found
#   16 could not reach the server (curl failed)
#   17 server answered with a non-2xx HTTP status
set -euo pipefail

usage() {
  echo "Usage: $0 <file|-> [slug]" >&2
  exit 10
}

if [[ $# -lt 1 ]]; then
  usage
fi

FILE="$1"
if [[ $# -ge 2 ]]; then
  SLUG="$2"
else
  if [[ "$FILE" == "-" ]]; then
    echo "Slug required when reading from stdin" >&2
    exit 11
  fi
  BASENAME="$(basename "$FILE")"
  SLUG="${BASENAME%.*}"
fi

WORK_DIR="${PWD:-$(pwd)}"
CONF_FILE="$WORK_DIR/server.conf"

if [[ ! -f "$CONF_FILE" ]]; then
  echo "server.conf not found in $WORK_DIR" >&2
  exit 12
fi

get_conf_value() {
  local key="$1"
  local line
  line="$(grep -E "^${key}=" "$CONF_FILE" | head -n1 || true)"
  if [[ -n "$line" ]]; then
    echo "${line#*=}"
  fi
}

BASE_URL="$(get_conf_value url)"
if [[ -z "$BASE_URL" ]]; then
  BASE_URL="$(get_conf_value baseUrl)"
fi
PORT="$(get_conf_value port)"
if [[ -z "$BASE_URL" && -n "$PORT" ]]; then
  BASE_URL="http://localhost:${PORT}"
fi

TOKEN="$(get_conf_value importToken)"

if [[ -z "$BASE_URL" ]]; then
  echo "No url/baseUrl/port found in $CONF_FILE" >&2
  exit 13
fi

if [[ -z "$TOKEN" ]]; then
  echo "importToken not found in $CONF_FILE" >&2
  exit 14
fi

if [[ "$FILE" == "-" ]]; then
  BODY=(--data-binary @-)
else
  if [[ ! -f "$FILE" ]]; then
    echo "File not found: $FILE" >&2
    exit 15
  fi
  BODY=(--data-binary @"$FILE")
fi

RESPONSE_FILE="$(mktemp)"
trap 'rm -f "$RESPONSE_FILE"' EXIT

if ! HTTP_CODE="$(curl -sS -o "$RESPONSE_FILE" -w '%{http_code}' -X POST "${BASE_URL%/}/stories/${SLUG}" \
  -H "Content-Type: application/json" \
  -H "X-Story-Import-Token: ${TOKEN}" \
  "${BODY[@]}")"; then
  echo "Upload failed: could not reach ${BASE_URL}" >&2
  exit 16
fi

if [[ "$HTTP_CODE" != 2* ]]; then
  echo "Upload failed (HTTP ${HTTP_CODE}): $(cat "$RESPONSE_FILE")" >&2
  exit 17
fi

cat "$RESPONSE_FILE"
echo
