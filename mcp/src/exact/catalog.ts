import { operations, type Operation, type OperationSchema } from "@apet97/clockify115-sdk/operations";
import type { JsonSchemaType } from "@modelcontextprotocol/server";

export type ExactName = Operation["mcp"]["exact"];
export interface ExactOperation extends Omit<Operation, "name" | "effect" | "input" | "mcp"> {
    readonly name: ExactName;
    readonly curatedTool: string | null;
    readonly risk: Operation["effect"];
    readonly schema: JsonSchemaType;
    /** The schema that the tool listing and the search show. */
    readonly listed: JsonSchemaType;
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

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A field that can be null is written as its form beside `{ type: "null" }`. This leaves the form. */
function withoutNull(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(withoutNull);
    if (!isObject(node)) return node;
    const { anyOf, ...rest } = Object.fromEntries(Object.entries(node).map(([key, value]) => [key, withoutNull(value)]));
    if (!Array.isArray(anyOf)) return anyOf === undefined ? rest : { ...rest, anyOf };
    const forms = anyOf.filter((form) => !isObject(form) || form.type !== "null");
    return forms.length === 1 && isObject(forms[0]) ? { ...rest, ...forms[0] } : { ...rest, anyOf: forms };
}

function withoutWords(properties: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(properties).map(([name, field]) => {
        if (!isObject(field)) return [name, field];
        const { description: _description, ...rest } = field;
        return [name, rest];
    }));
}

/** A shape that a tool has several times, as the filters of a report, explains its fields at the first place only. */
function explainedOnce(node: unknown, seen = new Set<string>()): unknown {
    if (Array.isArray(node)) return node.map((item) => explainedOnce(item, seen));
    if (!isObject(node)) return node;
    if (isObject(node.properties)) {
        const { description, ...rest } = node;
        const shape = JSON.stringify(node.properties), explained = `${shape}${JSON.stringify(description)}`;
        if (seen.has(shape)) return { ...(seen.has(explained) ? rest : node), properties: withoutWords(node.properties) };
        seen.add(shape).add(explained);
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, explainedOnce(value, seen)]));
}

let catalog: ReadonlyMap<string, ExactOperation> | undefined;
export function exactOperations(): ReadonlyMap<string, ExactOperation> {
    catalog ??= new Map(
        Array.from(operations().values(), (operation): [ExactName, ExactOperation] => {
            const { mcp, effect: risk, input: _input, ...rest } = operation;
            const { exact: name, curated: curatedTool = null } = mcp;
            const schema = toolSchema(operation);
            // A POST has nothing to clear: null says the same there as leaving the field out, so the listing does not offer it.
            const listed = explainedOnce(operation.method === "POST" ? withoutNull(schema) : schema) as JsonSchemaType;
            return [name, { ...rest, name, curatedTool, risk, schema, listed }];
        }),
    );
    return catalog;
}
