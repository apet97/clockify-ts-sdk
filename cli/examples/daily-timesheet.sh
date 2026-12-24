#!/usr/bin/env bash
set -euo pipefail

# Clockify counts days in the time zone of your profile. When this computer has another one, give the day.
DAY="${1:-$(date +%Y-%m-%d)}"

clk115 entries list --from "$DAY" --to "$DAY" --output json

clk115 reports summary --from "$DAY" --to "$DAY" --groups PROJECT --output json
