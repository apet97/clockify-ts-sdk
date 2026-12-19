import { policy } from "@apet97/clockify115-sdk/behavior";
import { z } from "zod";

export function zStringList<S extends z.ZodType = z.ZodArray<z.ZodString>>(
    schema?: S,
): z.ZodType<z.output<S>> {
    const inner = (schema ?? z.array(z.string().min(1))) as S;
    return z.preprocess((value) => (typeof value === "string" ? [value] : value), inner);
}

const PLAIN_DECIMAL_STRING = /^-?\d+(\.\d+)?$/;

export function zNumberLike<S extends z.ZodType = z.ZodNumber>(
    schema?: S,
): z.ZodType<z.output<S>> {
    const inner = (schema ?? z.number()) as S;
    return z.preprocess((value) => {
        if (typeof value === "string" && PLAIN_DECIMAL_STRING.test(value.trim())) {
            return Number(value.trim());
        }
        return value;
    }, inner);
}

export const DEFAULT_PAGE_SIZE = policy.paging.toolDefault;
export const MAX_PAGE_SIZE = policy.paging.toolCap;
export const zPageSize = zNumberLike(z.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE)).optional();

export const zTimeViewMode = z
    .enum(["TIME_SENSITIVE_VIEW", "AGGREGATED_TIME_VIEW"])
    .describe(
        "Server default TIME_SENSITIVE_VIEW when omitted; AGGREGATED_TIME_VIEW needs Original time view enabled on the workspace (else 400 code 501).",
    );
