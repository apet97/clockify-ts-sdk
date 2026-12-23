#!/usr/bin/env bash
set -euo pipefail

OUT_DIR="${1:-.}"

# Reads every page. A file gets its final name only when it is complete.
export_all() {
    local file="$OUT_DIR/$1.$2"
    rm -f "$file"
    clk115 api GET "/workspaces/{workspaceId}/$1" --all --page-size 200 --max-pages 500 --require-complete --output "$2" > "$file.partial"
    mv "$file.partial" "$file"
}

export_all projects ndjson
export_all projects json
export_all clients json
export_all tags json

echo "Wrote projects.json, clients.json, tags.json, projects.ndjson to $OUT_DIR"
