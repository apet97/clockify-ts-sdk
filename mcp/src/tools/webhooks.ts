import { webhooksOf } from "@apet97/clockify115-sdk/lookup";
import { defined, type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { WEBHOOK_TRIGGER_SOURCE_TYPES, webhookTriggerSource, webhookUpdate } from "@apet97/clockify115-sdk/updates";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import { assertSafeWebhookUrl } from "@apet97/clockify115-sdk/webhooks";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, zNumberLike, zPageSize, zStringList } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { checkedWrite, dispatchedWrite, defineGuardedTool, defineTool, entityId, replacedFields, successResult, unchangedSincePreview, writeReceipt } from "../result.js";

import { pageWithMeta } from "./paging.js";

const WEBHOOK_SECRET_FIELDS = ["authToken"] as const;
export function redactWebhook<T>(value: T): T {
    if (Array.isArray(value)) return value.map((item: unknown) => redactWebhook(item)) as unknown as T;
    if (!value || typeof value !== "object") return value;
    const out: Record<string, unknown> = { ...(value as Record<string, unknown>) };
    for (const field of WEBHOOK_SECRET_FIELDS) {
        if (field in out) out[field] = "***redacted***";
    }
    return out as unknown as T;
}

function projectWebhookDeliveryStatus({
    id,
    webhookId,
    webhookLogId,
    status,
    statusCode,
    respondedAt,
    retryCount,
}: ClockifyApi.WebhookEventStatusWithLatestLogDtoV1) {
    return defined({ id, webhookId, webhookLogId, status, statusCode, respondedAt, retryCount });
}

/** Clockify stops a webhook after many failures or a plan change, and leaves `enabled` true. */
function stoppedWarning({ enabled, deliveryEnabled, planEnabled, disabledReasons }: ClockifyApi.WebhookDtoV1): { code: string; message: string }[] {
    if (enabled !== false && deliveryEnabled !== false && planEnabled !== false && !disabledReasons?.length) return [];
    const reasons = disabledReasons?.length ? ` (${disabledReasons.join(", ")})` : "";
    return [{
        code: "webhook_stopped",
        message: `Clockify sends nothing to this webhook now${reasons}. Later events can be missing here: compare with the records themselves.`,
    }];
}

function webhookBody(workspaceId: string, current: unknown, patch: Parameters<typeof webhookUpdate.body>[1]) {
    const merged = webhookUpdate.body(current, patch);
    return { ...merged, triggerSource: webhookTriggerSource({ workspaceId, ...merged }) };
}

export function registerWebhooksTools(server: McpServer, ctx: Context): void {
    const asRead = (record: unknown, given?: Parameters<typeof webhookBody>[2]) => webhookBody(ctx.workspaceId, record, given ?? {});
    defineTool(
        server,
        "clockify_webhooks_list",
        {
            title: "List webhooks",
            description: "Admins only. List outbound webhook subscriptions in the workspace.",
            inputSchema: {},
            idempotent: true,
        },
        async () => {
            const response: ClockifyApi.WebhookCollectionDtoV1 | ClockifyApi.WebhookDtoV1[] =
                await ctx.client.webhooks.list({ workspaceId: ctx.workspaceId });
            const rawItems = [...webhooksOf(response)];
            const total = Array.isArray(response)
                ? rawItems.length
                : (response.workspaceWebhookCount ?? rawItems.length);
            const items = redactWebhook(rawItems);
            return successResult("clockify_webhooks_list", items, {
                workspaceId: ctx.workspaceId,
                count: items.length,
                total,
            });
        },
    );

    defineTool(
        server,
        "clockify_webhooks_get",
        {
            title: "Get a webhook",
            description: "Admins only. Fetch a single webhook subscription by ID.",
            inputSchema: { webhookId: z.string().min(1) },
            idempotent: true,
        },
        async (args) => {
            const webhook = await ctx.client.webhooks.get({
                workspaceId: ctx.workspaceId,
                webhookId: args.webhookId,
            });
            return successResult("clockify_webhooks_get", redactWebhook(webhook), {
                workspaceId: ctx.workspaceId,
                webhookId: args.webhookId,
            });
        },
    );

    defineTool(
        server,
        "clockify_webhooks_delivery_diagnose",
        {
            title: "Diagnose webhook delivery",
            description:
                "Admins only. Inspect the last status and retry details of a webhook's deliveries, oldest delivery first. For failures, pass status. Response bodies are always omitted for safety.",
            inputSchema: {
                webhookId: z.string().min(1),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
                status: z.enum(["SUCCEEDED", "RETRYING", "FAILED"]).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const page = args.page ?? 1, pageSize = args.pageSize ?? DEFAULT_PAGE_SIZE;
            const { items, meta } = await pageWithMeta(ctx.client.webhooks.getWebhookEventStatusesWithLatestLog({
                workspaceId: ctx.workspaceId,
                webhookId: args.webhookId,
                page,
                size: pageSize,
                ...(args.status ? { statuses: args.status } : {}),
            }), { workspaceId: ctx.workspaceId, page, pageSize });
            const stopped = stoppedWarning(await ctx.client.webhooks.get({ workspaceId: ctx.workspaceId, webhookId: args.webhookId }));
            const omittedResponseBody = items.some((item) => item.responseBody !== undefined);
            return successResult(
                "clockify_webhooks_delivery_diagnose",
                items.map(projectWebhookDeliveryStatus),
                { ...meta, webhookId: args.webhookId, ...(args.status ? { status: args.status } : {}) },
                {
                    warnings: [
                        ...stopped,
                        ...(meta.hasMore ? [{ code: "newer_deliveries_follow", message: "These are not the newest deliveries: the oldest come first, and later pages follow." }] : []),
                        ...(omittedResponseBody ? [{ message: "Webhook response bodies are omitted from MCP results for safety." }] : []),
                    ],
                    ...(meta.hasMore && {
                        next: [{ tool: "clockify_webhooks_delivery_diagnose", args: { ...args, page: page + 1 }, reason: "Read the newer deliveries." }],
                    }),
                },
            );
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_webhooks_create",
        {
            title: "Create a webhook subscription",
            description:
                "Admins only. Subscribe a public HTTPS URL. Loopback, private, link-local, CGNAT and cloud metadata hosts are blocked.",
            inputSchema: {
                name: z
                    .string()
                    .min(2)
                    .max(30)
                    .describe("Webhook name, 2-30 chars (required by Clockify)."),
                url: z.url(),
                webhookEvent: z
                    .enum(CLOCKIFY_WEBHOOK_EVENT_NAMES)
                    .describe("Event name, e.g. NEW_TIME_ENTRY, NEW_PROJECT."),
                triggerSourceType: z.enum(WEBHOOK_TRIGGER_SOURCE_TYPES).optional(),
                triggerSource: zStringList(z.array(z.string())).optional(),
            },
        },
        {
            preview: (args) => {
                assertSafeWebhookUrl(args.url);
                const triggerSourceType = args.triggerSourceType ?? "WORKSPACE_ID";
                const triggerSource = webhookTriggerSource({
                    workspaceId: ctx.workspaceId,
                    webhookEvent: args.webhookEvent,
                    triggerSourceType,
                    triggerSource: args.triggerSource,
                });
                const body: ClockifyRequestBody<ClockifyApi.WebhookRequest> = {
                    name: args.name,
                    url: args.url,
                    webhookEvent: args.webhookEvent,
                    triggerSourceType,
                    triggerSource,
                };
                return {
                    action: "create",
                    entity: "webhook",
                    name: args.name,
                    request: {
                        body,
                        workspaceId: ctx.workspaceId,
                    } satisfies ClockifyApi.WebhookRequest,
                };
            },
            execute: async (preview) => {
                const created = await dispatchedWrite(() => ctx.client.webhooks.create(preview.request));
                return successResult(
                    "clockify_webhooks_create",
                    redactWebhook(created),
                    { workspaceId: preview.request.workspaceId },
                    writeReceipt("created", "webhook", {
                        id: entityId(created),
                        name: preview.name,
                    }),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_webhooks_update",
        {
            title: "Update a webhook subscription",
            description: "Admins only. Update a webhook subscription's name, URL, event, or trigger source.",
            inputSchema: {
                webhookId: z.string().min(1),
                name: z.string().min(2).max(30).optional(),
                url: z.url().optional(),
                webhookEvent: z.enum(CLOCKIFY_WEBHOOK_EVENT_NAMES).optional(),
                triggerSourceType: z.enum(WEBHOOK_TRIGGER_SOURCE_TYPES).optional(),
                triggerSource: zStringList(z.array(z.string())).optional(),
            },
            idempotent: true,
        },
        {
            preview: async (args) => {
                if (args.url !== undefined) assertSafeWebhookUrl(args.url);
                const getRequest = {
                    workspaceId: ctx.workspaceId,
                    webhookId: args.webhookId,
                } satisfies ClockifyApi.GetWebhooksRequest;
                const current = await ctx.client.webhooks.get(getRequest);
                const patch = {
                    name: args.name,
                    url: args.url,
                    webhookEvent: args.webhookEvent,
                    triggerSourceType: args.triggerSourceType,
                    triggerSource: args.triggerSource,
                };
                const body = webhookBody(ctx.workspaceId, current, patch);
                assertSafeWebhookUrl(body.url);
                if (webhookUpdate.changed(current, body).length === 0) {
                    throw new TypeError(
                        "Webhook update is a no-op; provide at least one changed field.",
                    );
                }
                return {
                    action: "update",
                    entity: "webhook",
                    id: args.webhookId,
                    request: {
                        body,
                        workspaceId: ctx.workspaceId,
                        webhookId: args.webhookId,
                    } satisfies ClockifyApi.UpdateWebhooksRequest,
                    patch,
                    baseline: replacedFields(asRead, current, patch),
                };
            },
            execute: async (preview) => {
                const updated = await checkedWrite(
                    () => unchangedSincePreview("webhook", preview.id, preview.baseline, async () =>
                        replacedFields(asRead, await ctx.client.webhooks.get({ workspaceId: ctx.workspaceId, webhookId: preview.id }), preview.patch)),
                    () => ctx.client.webhooks.update(preview.request),
                );
                return successResult(
                    "clockify_webhooks_update",
                    redactWebhook(updated),
                    {
                        workspaceId: preview.request.workspaceId,
                        webhookId: preview.id,
                    },
                    writeReceipt("updated", "webhook", preview.id),
                );
            },
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_webhooks_delete",
        {
            title: "Delete a webhook subscription",
            description:
                "Admins only. Permanently delete a webhook subscription by ID.",
            inputSchema: {
                webhookId: z.string().min(1),
            },
        },
        {
            preview: (args) => ({
                action: "delete",
                entity: "webhook",
                id: args.webhookId,
                request: {
                    workspaceId: ctx.workspaceId,
                    webhookId: args.webhookId,
                } satisfies ClockifyApi.DeleteWebhooksRequest,
            }),
            execute: async (preview) => {
                await dispatchedWrite(() => ctx.client.webhooks.delete(preview.request));
                return successResult(
                    "clockify_webhooks_delete",
                    { deleted: true, webhookId: preview.id },
                    { workspaceId: preview.request.workspaceId, webhookId: preview.id },
                    writeReceipt("deleted", "webhook", preview.id),
                );
            },
        },
    );

    defineTool(
        server,
        "clockify_webhooks_events",
        {
            title: "List webhook event types",
            description:
                "List every valid webhook event type you can subscribe to (static registry; no API call). A webhook's `webhookEvent` is one of them.",
            inputSchema: {},
            idempotent: true,
        },
        async () => {
            return successResult("clockify_webhooks_events", [...CLOCKIFY_WEBHOOK_EVENT_NAMES], {
                workspaceId: ctx.workspaceId,
                count: CLOCKIFY_WEBHOOK_EVENT_NAMES.length,
            });
        },
    );
}
