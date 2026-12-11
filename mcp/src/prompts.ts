import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { isReadOnly } from "./tool-authorization.js";

export function registerClockifyPrompts(server: McpServer): void {
    server.registerPrompt(
        "clockify-workflow-plan",
        {
            title: "Clockify Workflow Plan",
            description: "Plan a safe Clockify workflow using status, workflow tools, receipts, and recovery hints.",
            argsSchema: z.object({
                goal: z.string().optional(),
            }),
        },
        ({ goal }) => {
            const normalizedGoal = goal?.trim() || "not specified";

            return {
                messages: [
                    {
                        role: "user" as const,
                        content: {
                            type: "text" as const,
                            text:
                                "Plan a safe Clockify MCP workflow for the user goal below.\n\n" +
                                `Goal: ${normalizedGoal}\n\n` +
                                "Return a numbered plan. Start with clockify_status. Prefer workflow tools " +
                                "before domain tools. Use IDs from receipts instead of re-resolving names. " +
                                "For every tool whose confirmation metadata is preview_token, include a dry_run " +
                                "step before the confirmed business, external, privileged, or destructive write. Include the expected receipt fields " +
                                "and the recovery code to report if the call fails.",
                        },
                    },
                ],
            };
        },
    );

    if (isReadOnly(server)) return;
    server.registerPrompt(
        "clockify-getting-started",
        {
            title: "Clockify: Getting Started",
            description:
                "First-run setup walkthrough: from API key + workspace to your first logged time entry.",
        },
        () => ({
            messages: [
                {
                    role: "user" as const,
                    content: {
                        type: "text" as const,
                        text:
                            "Walk me through setting up this Clockify MCP server for the first time. " +
                            "Return a short numbered checklist:\n\n" +
                            "1. Confirm the server gets CLOCKIFY_API_KEY and CLOCKIFY_WORKSPACE_ID: from the MCP " +
                            "client's env block for @apet97/clockify115-mcp, or from the keychain when the clockify115 " +
                            "plugin starts it with clk115 auth exec (then run clk115 auth login).\n" +
                            "2. Call clockify_status to confirm credentials, the pinned workspace, the " +
                            "current user, and any running timer.\n" +
                            "3. Read clockify://guide/which-tool. For domain tasks use clockify_tools_search and call its entryPoint.\n" +
                            "4. Follow clockify_status's next: an admin may create a project, task, or tag with " +
                            "clockify_create_work_package; other roles track time on projects that exist.\n" +
                            "5. Log the first entry with clockify_log_work (finished work) or start a live " +
                            "timer with clockify_start_work.\n" +
                            "6. For any tool whose confirmation metadata is preview_token, preview with " +
                            "dry_run and reuse the returned confirm_token.\n\n" +
                            "If clockify_status fails, report the stable error code and recovery hint instead " +
                            "of retrying blindly.",
                    },
                },
            ],
        }),
    );
}
