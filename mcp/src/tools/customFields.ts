import type { McpServer } from "@modelcontextprotocol/server";
import { findCustomField } from "clockify-sdk-ts-115/lookup";
import { type ClockifyApi, type ClockifyRequestBody } from "clockify-sdk-ts-115/requests";
import { customFieldUpdate } from "clockify-sdk-ts-115/updates";
import { z } from "zod";

import { zNumberLike, zStringList } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { dispatchedWrite, defineGuardedTool, defineTool, entityId, successResult, writeReceipt } from "../result.js";

const CUSTOM_FIELD_TYPES = [
    "TXT",
    "NUMBER",
    "DROPDOWN_SINGLE",
    "DROPDOWN_MULTIPLE",
    "CHECKBOX",
    "LINK",
] as const;
const CUSTOM_FIELD_STATUSES = ["INACTIVE", "VISIBLE", "INVISIBLE"] as const;

export function registerCustomFieldsTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_custom_fields_list",
        {
            title: "List workspace custom fields",
            description: "List custom field definitions in the workspace.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(200).default(50)).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const items = (await ctx.client.customFields.listForWorkspace({
                workspaceId: ctx.workspaceId,
                page: args.page ?? 1,
                "page-size": args.pageSize ?? 50,
            })) as unknown[];
            return successResult("clockify_custom_fields_list", items, {
                workspaceId: ctx.workspaceId,
                count: items.length,
            });
        },
    );

    defineTool(
        server,
        "clockify_custom_fields_create",
        {
            title: "Create a workspace custom field",
            description: "Create a custom field definition at the workspace level.",
            inputSchema: {
                name: z.string().min(1),
                type: z
                    .enum(CUSTOM_FIELD_TYPES)
                    .describe("Clockify field type, e.g. TXT, NUMBER, DROPDOWN_SINGLE."),
                allowedValues: zStringList(z.array(z.string())).optional(),
                required: z.boolean().optional(),
                placeholder: z.string().optional(),
                description: z.string().optional(),
            },
        },
        async (args) => {
            const body: ClockifyRequestBody<ClockifyApi.CreateForWorkspaceCustomFieldsRequest> = {
                name: args.name,
                type: args.type,
            };
            if (args.allowedValues) body.allowedValues = args.allowedValues;
            if (args.required !== undefined) body.required = args.required;
            if (args.placeholder) body.placeholder = args.placeholder;
            if (args.description) body.description = args.description;
            const request: ClockifyApi.CreateForWorkspaceCustomFieldsRequest = {
                body,
                workspaceId: ctx.workspaceId,
            };
            const created = await dispatchedWrite(ctx.client.customFields.createForWorkspace(request));
            return successResult(
                "clockify_custom_fields_create",
                created,
                {
                    workspaceId: ctx.workspaceId,
                },
                writeReceipt("created", "custom_field", { id: entityId(created), name: args.name }),
            );
        },
    );

    defineTool(
        server,
        "clockify_custom_fields_update",
        {
            title: "Update a workspace custom field",
            description: "Update a workspace custom field definition and its allowed values.",
            inputSchema: {
                customFieldId: z.string().min(1),
                name: z.string().min(1).optional(),
                allowedValues: zStringList(z.array(z.string())).optional(),
                required: z.boolean().optional(),
                placeholder: z.string().optional(),
                description: z.string().optional(),
                status: z.enum(CUSTOM_FIELD_STATUSES).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const current = await findCustomField(ctx.client, {
                workspaceId: ctx.workspaceId,
                customFieldId: args.customFieldId,
            });
            if (current === undefined) {
                throw new TypeError("Cannot update custom field: current field was not found.");
            }
            const patch = {
                name: args.name,
                allowedValues: args.allowedValues,
                required: args.required,
                placeholder: args.placeholder,
                description: args.description,
                status: args.status,
            };
            const body = customFieldUpdate.body(current, patch);
            if (customFieldUpdate.changed(current, patch).length === 0) {
                throw new TypeError("Custom field update is a no-op; provide a changed field.");
            }
            const request: ClockifyApi.UpdateForWorkspaceCustomFieldsRequest = {
                body,
                workspaceId: ctx.workspaceId,
                customFieldId: args.customFieldId,
            };
            const updated = await dispatchedWrite(ctx.client.customFields.updateForWorkspace(request));
            return successResult(
                "clockify_custom_fields_update",
                updated,
                {
                    workspaceId: ctx.workspaceId,
                    customFieldId: args.customFieldId,
                },
                writeReceipt("updated", "custom_field", args.customFieldId),
            );
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_custom_fields_delete",
        {
            title: "Delete a workspace custom field",
            description:
                "Permanently delete a workspace custom field definition. Run dry_run first, then retry with the returned confirm_token.",
            inputSchema: { customFieldId: z.string().min(1) },
        },
        {
            preview: (args) => ({
                action: "delete",
                entity: "custom_field",
                id: args.customFieldId,
                request: {
                    workspaceId: ctx.workspaceId,
                    customFieldId: args.customFieldId,
                },
            }),
            execute: async (preview) => {
                await dispatchedWrite(ctx.client.customFields.deleteForWorkspace(preview.request));
                return successResult(
                    "clockify_custom_fields_delete",
                    { deleted: true, customFieldId: preview.id },
                    { workspaceId: preview.request.workspaceId, customFieldId: preview.id },
                    writeReceipt("deleted", "custom_field", preview.id),
                );
            },
        },
    );

    defineTool(
        server,
        "clockify_project_custom_fields_list",
        {
            title: "List project custom fields",
            description: "List custom field associations on a project.",
            inputSchema: {
                projectId: z.string().min(1),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zNumberLike(z.number().int().min(1).max(200).default(50)).optional(),
            },
            idempotent: true,
        },
        async (args) => {
            const items = (await ctx.client.customFields.listForProject({
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
                page: args.page ?? 1,
                "page-size": args.pageSize ?? 50,
            })) as unknown[];
            return successResult("clockify_project_custom_fields_list", items, {
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
                count: items.length,
            });
        },
    );

    defineTool(
        server,
        "clockify_project_custom_fields_update",
        {
            title: "Update a project custom field",
            description:
                "Update a custom field association on a project (status and/or default value). Allowed values are defined on the workspace-level definition, not the project association.",
            inputSchema: {
                projectId: z.string().min(1),
                customFieldId: z.string().min(1),
                status: z.enum(CUSTOM_FIELD_STATUSES).optional(),
                defaultValue: z.string().optional(),
            },
            idempotent: true,
        },
        async (args) => {
            // editProjectCustomFieldDefaultValue (PATCH project custom field) accepts ONLY
            // defaultValue + status (CustomFieldProjectDefaultValuesRequest). allowedValues is
            // not part of that body — it belongs to the workspace-level definition — so it is
            // never sent here.
            if (args.status === undefined && args.defaultValue === undefined) {
                throw new TypeError(
                    "Project custom field update is a no-op; provide a changed field.",
                );
            }
            const body: ClockifyRequestBody<ClockifyApi.UpdateForProjectCustomFieldsRequest> = {};
            if (args.status !== undefined) body.status = args.status;
            if (args.defaultValue !== undefined) body.defaultValue = args.defaultValue;
            const updated = await dispatchedWrite(ctx.client.customFields.updateForProject({
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
                customFieldId: args.customFieldId,
                body,
            }));
            return successResult(
                "clockify_project_custom_fields_update",
                updated,
                {
                    workspaceId: ctx.workspaceId,
                    projectId: args.projectId,
                    customFieldId: args.customFieldId,
                },
                writeReceipt("updated", "project_custom_field", args.customFieldId),
            );
        },
    );

    defineGuardedTool(
        server,
        ctx,
        "clockify_project_custom_fields_remove",
        {
            title: "Remove a custom field from a project",
            description:
                "Detach one custom field association from a project by ID. Run dry_run first, then retry with the returned confirm_token.",
            inputSchema: {
                projectId: z.string().min(1),
                customFieldId: z.string().min(1),
            },
        },
        {
            preview: (args) => ({
                action: "remove",
                entity: "project_custom_field",
                projectId: args.projectId,
                customFieldId: args.customFieldId,
                request: {
                    workspaceId: ctx.workspaceId,
                    projectId: args.projectId,
                    customFieldId: args.customFieldId,
                },
            }),
            execute: async (preview) => {
                await dispatchedWrite(ctx.client.customFields.removeFromProject(preview.request));
                return successResult(
                    "clockify_project_custom_fields_remove",
                    {
                        removed: true,
                        projectId: preview.projectId,
                        customFieldId: preview.customFieldId,
                    },
                    {
                        workspaceId: preview.request.workspaceId,
                        projectId: preview.projectId,
                        customFieldId: preview.customFieldId,
                    },
                    writeReceipt("deleted", "project_custom_field", preview.customFieldId),
                );
            },
        },
    );
}
