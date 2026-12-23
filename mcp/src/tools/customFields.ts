import { findCustomField, findProjectCustomField } from "@apet97/clockify115-sdk/lookup";
import { type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { customFieldUpdate, projectCustomFieldUpdate } from "@apet97/clockify115-sdk/updates";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { DEFAULT_PAGE_SIZE, zNumberLike, zPageSize, zStringList } from "../arg-shapes.js";
import type { Context } from "../client.js";
import { dispatchedWrite, defineGuardedTool, defineTool, entityId, replacingWrite, successResult, type SuccessOptions, writeReceipt } from "../result.js";

import { keptFlags } from "./kept-flags.js";

const CUSTOM_FIELD_TYPES = [
    "TXT",
    "NUMBER",
    "DROPDOWN_SINGLE",
    "DROPDOWN_MULTIPLE",
    "CHECKBOX",
    "LINK",
] as const;
const CUSTOM_FIELD_STATUSES = ["INACTIVE", "VISIBLE", "INVISIBLE"] as const;

/**
 * A create ignores required (directory-custom-fields.json row 11), and an update keeps it only for a VISIBLE field
 * (directory-custom-field-required.json rows 10 and 11). Clockify answers 201 and 200 all the same.
 */
function requiredNotKept(sent: { required?: boolean | undefined }, field: { id?: string | undefined }): Pick<SuccessOptions, "warnings" | "next"> {
    const warnings = keptFlags(sent, field, { required: "Only an update of a field with the status VISIBLE sets it." });
    if (warnings.length === 0) return {};
    return {
        warnings,
        next: [{
            tool: "clockify_custom_fields_update",
            args: { customFieldId: entityId(field), required: sent.required, status: "VISIBLE" },
            reason: "Show the field on time entries and set required.",
        }],
    };
}

export function registerCustomFieldsTools(server: McpServer, ctx: Context): void {
    defineTool(
        server,
        "clockify_custom_fields_list",
        {
            title: "List workspace custom fields",
            description: "List the custom field definitions of time entries and of users; entityType tells which. Clockify answers with all of them, whatever `page` and `pageSize` say.",
            inputSchema: {
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
            },
            idempotent: true,
        },
        async (args) => {
            const items: unknown[] = await ctx.client.customFields.listForWorkspace({
                workspaceId: ctx.workspaceId,
                // Without it Clockify leaves out the fields of users (directory-custom-fields.json rows 34 and 41).
                "entity-type": ["TIMEENTRY", "USER"],
                page: args.page ?? 1,
                "page-size": args.pageSize ?? DEFAULT_PAGE_SIZE,
            });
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
            const created = await dispatchedWrite(() => ctx.client.customFields.createForWorkspace(request));
            return successResult(
                "clockify_custom_fields_create",
                created,
                {
                    workspaceId: ctx.workspaceId,
                },
                writeReceipt("created", "custom_field", { id: entityId(created), name: args.name }, requiredNotKept(args, created)),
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
            const target = { workspaceId: ctx.workspaceId, customFieldId: args.customFieldId };
            const read = async () => {
                const field = await findCustomField(ctx.client, target);
                if (field === undefined) throw new TypeError("Cannot update custom field: current field was not found. Clockify lists no hidden field of users.");
                return field;
            };
            const current = await read();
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
            const updated = await replacingWrite(
                async () => customFieldUpdate.body(await read(), patch),
                (body) => ctx.client.customFields.updateForWorkspace({ ...target, body }),
                body,
            );
            return successResult(
                "clockify_custom_fields_update",
                updated,
                {
                    workspaceId: ctx.workspaceId,
                    customFieldId: args.customFieldId,
                },
                writeReceipt("updated", "custom_field", args.customFieldId, requiredNotKept(args, updated)),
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
                "Permanently delete a workspace custom field definition.",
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
                await dispatchedWrite(() => ctx.client.customFields.deleteForWorkspace(preview.request));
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
            description: "List custom field associations on a project. Clockify answers with all of them, whatever `page` and `pageSize` say.",
            inputSchema: {
                projectId: z.string().min(1),
                page: zNumberLike(z.number().int().min(1).default(1)).optional(),
                pageSize: zPageSize,
            },
            idempotent: true,
        },
        async (args) => {
            const items: unknown[] = await ctx.client.customFields.listForProject({
                workspaceId: ctx.workspaceId,
                projectId: args.projectId,
                page: args.page ?? 1,
                "page-size": args.pageSize ?? DEFAULT_PAGE_SIZE,
            });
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
                defaultValue: z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]).optional()
                    .describe("In the form of the field's type: a number for NUMBER, true or false for CHECKBOX, a list for DROPDOWN_MULTIPLE, else text. null clears it."),
            },
            idempotent: true,
        },
        async (args) => {
            if (args.status === undefined && args.defaultValue === undefined) {
                throw new TypeError(
                    "Project custom field update is a no-op; provide a changed field.",
                );
            }
            const ref = { workspaceId: ctx.workspaceId, projectId: args.projectId, customFieldId: args.customFieldId };
            // Leaving out defaultValue clears the project's default (updateProjectCustomField.omit.defaultValue), so the
            // builder carries it from the field's entry for the project.
            const updated = await replacingWrite(
                async () => projectCustomFieldUpdate.body(
                    (await findProjectCustomField(ctx.client, ref)) ?? { projectId: args.projectId },
                    { status: args.status, defaultValue: args.defaultValue },
                ),
                (body) => ctx.client.customFields.updateForProject({ ...ref, body }),
            );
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
                "Detach one custom field association from a project by ID.",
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
                await dispatchedWrite(() => ctx.client.customFields.removeFromProject(preview.request));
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
