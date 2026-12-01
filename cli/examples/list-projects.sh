#!/usr/bin/env bash
set -euo pipefail

clk115 projects list --json
clk115 projects list --limit 200 --page 1

clk115 api GET '/workspaces/{workspaceId}/projects' --all --json
