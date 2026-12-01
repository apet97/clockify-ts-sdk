#!/usr/bin/env bash
set -euo pipefail

OUT_DIR="${1:-.}"
PARTIAL="$OUT_DIR/projects.ndjson.partial"

clk115 projects list --output json > "$OUT_DIR/projects.json"
clk115 clients list  --output json > "$OUT_DIR/clients.json"
clk115 tags list     --output json > "$OUT_DIR/tags.json"

rm -f "$OUT_DIR/projects.ndjson"
clk115 api GET '/workspaces/{workspaceId}/projects' --all --page-size 200 --max-pages 500 --require-complete --output ndjson > "$PARTIAL"
mv "$PARTIAL" "$OUT_DIR/projects.ndjson"

echo "Wrote projects.json, clients.json, tags.json, projects.ndjson to $OUT_DIR"
