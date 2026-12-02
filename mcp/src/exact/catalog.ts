import { operations, type Operation, type OperationSchema } from "@apet97/clockify115-sdk/operations";
import type { JsonSchemaType } from "@modelcontextprotocol/server";

export type ExactName = Operation["mcp"]["exact"];
export interface ExactOperation extends Omit<Operation, "name" | "effect" | "input" | "mcp"> {
    readonly name: ExactName;
    readonly curatedTool: string | null;
    readonly risk: Operation["effect"];
    readonly schema: JsonSchemaType;
}

const UPLOADED_FILE: OperationSchema = {
    type: "object",
    properties: {
        filename: { type: "string" },
        contentType: { type: "string" },
        dataBase64: { type: "string" },
    },
    additionalProperties: false,
    required: ["filename", "contentType", "dataBase64"],
};

function toolSchema({ operationId, effect, input }: Operation): JsonSchemaType {
    return {
        ...input,
        properties: {
            ...input.properties,
            ...(operationId === "uploadImage" && { body: UPLOADED_FILE }),
            ...(effect !== "read" && {
                dry_run: { type: "boolean" },
                confirm_token: { type: "string", minLength: 1 },
            }),
        },
    };
}

let catalog: ReadonlyMap<string, ExactOperation> | undefined;
export function exactOperations(): ReadonlyMap<string, ExactOperation> {
    catalog ??= new Map(
        Array.from(operations().values(), (operation): [ExactName, ExactOperation] => {
            const { mcp, effect: risk, input: _input, ...rest } = operation;
            const { exact: name, curated: curatedTool = null } = mcp;
            return [name, { ...rest, name, curatedTool, risk, schema: toolSchema(operation) }];
        }),
    );
    return catalog;
}
