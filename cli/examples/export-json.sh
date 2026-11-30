#!/usr/bin/env bash
# export-json: export workspace data as machine-readable JSON / NDJSON for piping.
#
# Requires CLOCKIFY_API_KEY + CLOCKIFY_WORKSPACE_ID in the environment (use a
# sacrificial sandbox workspace), or CLOCKIFY_BASE_URL pointing at the local mock
# server (see mock-run.sh). Read-only — nothing here mutates.
#
# Expected output: the first page (25 rows) of projects, clients and tags as JSON,
# plus an NDJSON stream of all projects (one object per line) suitable for `jq -c`
# or streaming consumers. Exits 1, without projects.ndjson, when the stream is not
# known to be complete.
set -euo pipefail

OUT_DIR="${1:-.}"

# One-shot JSON snapshots of the first page. Add --limit / --page for more.
clk115 projects list --output json > "$OUT_DIR/projects.json"
clk115 clients list  --output json > "$OUT_DIR/clients.json"
clk115 tags list     --output json > "$OUT_DIR/tags.json"

# Stream every page as NDJSON (one project per line) for large workspaces. An
# incomplete walk still exits 0 and says so in a WARN line on stderr, so the file
# gets its final name only when there is none. --no-color keeps WARN matchable under
# FORCE_COLOR. "WARN clk115:" is about the rc file, not the walk.
PARTIAL="$OUT_DIR/projects.ndjson.partial"
STDERR="$OUT_DIR/projects.ndjson.stderr"
rm -f "$OUT_DIR/projects.ndjson"
status=0
clk115 api GET "/workspaces/$CLOCKIFY_WORKSPACE_ID/projects" --all --page-size 200 --max-pages 500 --no-color --output ndjson \
  > "$PARTIAL" 2> "$STDERR" || status=$?
cat "$STDERR" >&2
# Captured, not piped to grep -q: under pipefail its early exit could fail the pipe.
walk_warnings=$(grep -v "^WARN clk115:" "$STDERR" | grep "WARN " || true)
if [ "$status" -ne 0 ] || [ -n "$walk_warnings" ]; then
  echo "projects.ndjson is incomplete; the rows received are in $PARTIAL" >&2
  exit 1
fi
rm -f "$STDERR"
mv "$PARTIAL" "$OUT_DIR/projects.ndjson"

echo "Wrote projects.json, clients.json, tags.json, projects.ndjson to $OUT_DIR"
