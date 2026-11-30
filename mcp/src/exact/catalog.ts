import { createRequire } from "node:module";

import type { JsonSchemaType } from "@modelcontextprotocol/server";

import type { ToolRisk } from "../tool-risk.js";

import type catalogFile from "./operations.json";

export type ExactName = `clockify_api_${string}`;
export interface ExactOperation {
    name: ExactName;
    operationId: string;
    method: string;
    path: string;
    server: string;
    tags: string[];
    summary?: string;
    description?: string;
    deprecated?: boolean;
    curatedTool: string | null;
    risk: Exclude<ToolRisk, "routine_write">;
    destructiveHint?: boolean;
    openWorldHint?: boolean;
    media?: string;
    redactWebhookResponse?: boolean;
    responseMedia?: string[];
    schema: JsonSchemaType;
}

const require = createRequire(import.meta.url);
let catalog: Map<string, ExactOperation> | undefined;
export function exactOperations(): ReadonlyMap<string, ExactOperation> {
    if (!catalog) {
        // Type import also makes tsc copy the generated data into the package.
        const rows: typeof catalogFile = require("./operations.json");
        catalog = new Map(rows.map((row) => [row.name, row as ExactOperation]));
    }
    return catalog;
}
