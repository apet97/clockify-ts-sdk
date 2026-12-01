#!/usr/bin/env bash
set -euo pipefail

PROJECT="${1:-Acme}"

clk115 log 1h30m "Sprint planning" --project "$PROJECT" --billable
