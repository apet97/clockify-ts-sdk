#!/usr/bin/env bash
set -euo pipefail

DAY="${1:-$(date -u +%Y-%m-%d)}"

clk115 entries list --from "$DAY" --to "$DAY" --output json

clk115 reports summary --from "$DAY" --to "$DAY" --groups PROJECT --output json
