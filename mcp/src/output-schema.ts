import { z } from "zod";

// Validates every successful structuredContent envelope. tools/list projects its common fields.

const entityRefSchema = z
    .object({
        type: z.string(),
        id: z.string(),
        name: z.string().optional(),
    })
    .loose();

const changedEntityRefSchema = z
    .object({
        type: z.string(),
        id: z.string().refine((value) => value.trim().length > 0, "id must not be blank"),
        name: z.string().optional(),
    })
    .loose();

const changeSetSchema = z
    .object({
        created: z.array(changedEntityRefSchema).optional(),
        updated: z.array(changedEntityRefSchema).optional(),
        deleted: z.array(changedEntityRefSchema).optional(),
        reused: z.array(changedEntityRefSchema).optional(),
    })
    .loose();

const recoverySchema = z
    .object({
        hint: z.string(),
        tool: z.string().optional(),
        args: z.record(z.string(), z.unknown()).optional(),
        retryable: z.boolean().optional(),
        retryAfterSeconds: z.number().int().optional(),
    })
    .loose();

export const MCP_RESULT_OUTPUT_SCHEMA = z
    .object({
        ok: z.boolean(),
        action: z.string(),
        entity: z.string().optional(),
        ids: z.record(z.string(), z.string()).optional(),
        data: z.unknown().optional(),
        meta: z.record(z.string(), z.unknown()).optional(),
        changed: changeSetSchema.optional(),
        warnings: z.array(z.object({ code: z.string().optional(), message: z.string() }).loose()).optional(),
        clarification: z
            .object({
                question: z.string(),
                field: z.string().optional(),
                candidates: z.array(entityRefSchema).optional(),
            })
            .loose()
            .optional(),
        next: z
            .array(
                z
                    .object({
                        tool: z.string(),
                        args: z.record(z.string(), z.unknown()).optional(),
                        reason: z.string().optional(),
                    })
                    .loose(),
            )
            .optional(),
        error: z.object({ code: z.string(), message: z.string() }).loose().optional(),
        recovery: recoverySchema.optional(),
    })
    .loose();
