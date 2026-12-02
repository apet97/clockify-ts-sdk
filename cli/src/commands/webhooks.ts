import { webhooksOf } from "@apet97/clockify115-sdk/lookup";
import { requestOptions } from "@apet97/clockify115-sdk/request-options";
import { type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { WEBHOOK_TRIGGER_SOURCE_TYPES, webhookTriggerSource } from "@apet97/clockify115-sdk/updates";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import { assertSafeWebhookUrl } from "@apet97/clockify115-sdk/webhooks";
import type { Command } from "commander";

import { UsageError } from "../failure.js";
import { printRecords } from "../output.js";
import { printReceipt } from "../receipt.js";
import { dispatchedWrite } from "../write-outcome.js";

import { printDeleted, resolveContext, splitList } from "./helpers.js";
import { leafCommand } from "./leaf-command.js";
import type { Registrar } from "./types.js";
import { registerWebhookDeliveryCommands } from "./webhook-delivery.js";

const WEBHOOK_LIST_TYPES = ["USER_CREATED", "SYSTEM", "ADDON"] as const satisfies readonly ClockifyApi.WebhookType[];

function nonEmptyString(value: unknown, field: string): string {
    if (typeof value !== "string" || value.trim() === "") {
        throw new UsageError(`webhooks.create: ${field} must be a non-empty string.`);
    }
    return value;
}

function usage<T>(check: () => T): T {
    try {
        return check();
    } catch (error) {
        throw new UsageError(`webhooks.create: ${error instanceof Error ? error.message : String(error)}`);
    }
}

function webhookEvent(value: unknown): ClockifyApi.WebhookEventType {
    const event = String(value).toUpperCase();
    const match = CLOCKIFY_WEBHOOK_EVENT_NAMES.find((name) => name === event);
    if (match === undefined) {
        throw new UsageError(`Unknown webhook event: ${String(value)}. Provide a Clockify webhook event type such as NEW_PROJECT or NEW_TIME_ENTRY.`);
    }
    return match;
}

function webhookTriggerSourceType(value = "WORKSPACE_ID"): ClockifyApi.WebhookEventTriggerSourceType {
    const type = value.toUpperCase();
    const match = WEBHOOK_TRIGGER_SOURCE_TYPES.find((candidate) => candidate === type);
    if (match === undefined) {
        throw new UsageError(`Unknown trigger source type: ${value}. Provide one of: ${WEBHOOK_TRIGGER_SOURCE_TYPES.join(", ")}.`);
    }
    return match;
}

export const registerWebhooksCommand: Registrar = (program, services) => {
    const webhooks = program.command("webhooks").description("Manage outbound webhooks.");

    leafCommand(webhooks, "list", "read")
        .description("List webhooks in the workspace.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 webhooks list\n" +
                "  $ clk115 webhooks list --type ADDON\n",
        )
        .option("--type <type>", "Filter by webhook type (USER_CREATED, SYSTEM, ADDON).")
        .action(async function (this: Command, opts) {
            let type: (typeof WEBHOOK_LIST_TYPES)[number] | undefined;
            if (opts.type) {
                const candidate = String(opts.type).toUpperCase();
                if (
                    !WEBHOOK_LIST_TYPES.includes(candidate as (typeof WEBHOOK_LIST_TYPES)[number])
                ) {
                    throw new UsageError(`Unknown webhook type: ${opts.type}. Provide one of: ${WEBHOOK_LIST_TYPES.join(", ")}.`);
                }
                type = candidate as (typeof WEBHOOK_LIST_TYPES)[number];
            }
            const { client, workspaceId, output } = await resolveContext(this, services);
            const options = type ? requestOptions({ queryParams: { type } }) : undefined;
            const items = webhooksOf(await client.webhooks.list({ workspaceId }, options));
            const rows = items.map((raw) => {
                const w: {
                    id?: string;
                    name?: string;
                    url?: string;
                    webhookEvent?: string;
                    enabled?: boolean;
                    triggerSourceType?: string;
                } = raw;
                return {
                    id: w.id ?? "",
                    name: w.name ?? "",
                    event: w.webhookEvent ?? "",
                    url: w.url ?? "",
                    enabled: w.enabled !== false,
                    triggerSourceType: w.triggerSourceType ?? "",
                };
            });
            printRecords(rows, output);
        });

    leafCommand(webhooks, "create", "write")
        .description("Create a webhook subscription.")
        .addHelpText(
            "after",
            "\nExamples:\n" +
                "  $ clk115 webhooks create --name \"New entries\" --url https://example.com/hook \\\n" +
                "      --event NEW_TIME_ENTRY --trigger-source-type WORKSPACE_ID\n",
        )
        .requiredOption("--name <text>", "Webhook label.")
        .requiredOption("--url <url>", "Target URL (HTTPS).")
        .requiredOption(
            "--event <event>",
            "Webhook event (e.g. NEW_PROJECT, NEW_TIME_ENTRY, NEW_INVOICE).",
        )
        .option("--trigger-source-type <type>", "Trigger source type (e.g. PROJECT_ID, USER_ID).")
        .option(
            "--trigger-source <ids>",
            "Comma-separated trigger source IDs (required when --trigger-source-type is set).",
        )
        .action(async function (this: Command, opts) {
            const name = nonEmptyString(opts.name, "name");
            const url = nonEmptyString(opts.url, "url");
            usage(() => assertSafeWebhookUrl(url));
            const event = webhookEvent(opts.event);
            const triggerSourceType = webhookTriggerSourceType(opts.triggerSourceType);
            const { client, workspaceId, output } = await resolveContext(this, services);
            const triggerSource = usage(() =>
                webhookTriggerSource({
                    workspaceId,
                    webhookEvent: event,
                    triggerSourceType,
                    triggerSource:
                        triggerSourceType !== "WORKSPACE_ID" && opts.triggerSource
                            ? splitList(String(opts.triggerSource))
                            : [],
                }),
            );
            const body: ClockifyRequestBody<ClockifyApi.WebhookRequest> = {
                name,
                url,
                webhookEvent: event,
                triggerSourceType,
                triggerSource,
            };
            const request: ClockifyApi.WebhookRequest = { workspaceId, body };
            const created: {
                id?: string;
                name?: string;
                url?: string;
                webhookEvent?: string;
                enabled?: boolean;
            } = await dispatchedWrite(this, client.webhooks.create(request));
            const data = {
                id: created.id ?? "",
                name: created.name ?? "",
                event: created.webhookEvent ?? "",
                url: created.url ?? "",
                enabled: created.enabled !== false,
            };
            printReceipt(
                {
                    ok: true,
                    action: "webhooks.create",
                    entity: "webhook",
                    ids: { webhookId: data.id },
                    data,
                    changed: { created: [{ type: "webhook", id: data.id, name: data.name }] },
                    next: [
                        {
                            command: "clk115 webhooks list --json",
                            reason: "Verify the webhook appears.",
                        },
                    ],
                },
                output,
            );
        });

    leafCommand(webhooks, "delete", "destructive")
        .argument("<id>", "Webhook ID.")
        .description("Delete a webhook subscription.")
        .addHelpText("after", "\nExamples:\n" + "  $ clk115 webhooks delete webhook_123\n")
        .action(async function (this: Command, id: string) {
            const { client, workspaceId, output } = await resolveContext(this, services);
            await dispatchedWrite(this, client.webhooks.delete({ workspaceId, webhookId: id }));
            printDeleted(output, {
                action: "webhooks.delete",
                entity: "webhook",
                id,
                ids: { webhookId: id },
                list: "webhooks list",
            });
        });

    registerWebhookDeliveryCommands(webhooks, services);
};
