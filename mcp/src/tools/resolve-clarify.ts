import type { CallToolResult } from "@modelcontextprotocol/server";

import { successResult } from "../result.js";

interface ResolverClarify {
    clarify: string;
    options?: Array<{ id: string; label: string }>;
}

export function clarifyResult(
    action: string,
    field: string,
    entityType: string,
    clarify: ResolverClarify,
): CallToolResult {
    return successResult(action, null, undefined, {
        clarification: {
            question: clarify.clarify,
            field,
            ...(clarify.options
                ? { candidates: clarify.options.map((o) => ({ type: entityType, id: o.id, name: o.label })) }
                : {}),
        },
    });
}
