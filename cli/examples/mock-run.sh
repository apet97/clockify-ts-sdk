#!/usr/bin/env bash
set -euo pipefail

export CLOCKIFY_API_KEY="mock"
export CLOCKIFY_WORKSPACE_ID="000000000000000000000001"
export CLOCKIFY_BASE_URL="http://127.0.0.1:45881/api/v1"

clk115 status --json
clk115 projects list --json
clk115 tags list --json
