import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";
import { exactOperationName } from "./lib/exact-operation-name.mjs";
import { postReads, privileged, replacingUpdates } from "./lib/operation-policy.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const document = parse(read("spec/corrected/clockify.corrected.openapi.yaml"));
const parity = new Map(
    JSON.parse(read("spec/surface/operation-parity.json")).operations.map((row) => [row.operationId, row]),
);
const manifest = new Map(JSON.parse(read("spec/surface/mcp-tool-manifest.json")).tools.map((tool) => [tool.name, tool]));

const EFFECTS = ["read", "routine_write", "business_write", "external_side_effect", "privileged", "destructive"];
const SERVICES = {
    "api.clockify.me": "regular",
    "reports.api.clockify.me": "reports",
    "auditlog-api.api.clockify.me": "audit",
};
const AUTH_HEADERS = ["authorization", "x-api-key", "x-addon-token"];

function resolve(node) {
    if (!node?.$ref) return node;
    return node.$ref
        .slice(2)
        .split("/")
        .reduce((part, key) => part[key], document);
}

function include(schema, { properties, required, ...rest }) {
    for (const [key, value] of Object.entries(rest)) {
        schema[key] ??= value;
        if (key !== "description" && JSON.stringify(schema[key]) !== JSON.stringify(value))
            throw Error("Conflicting allOf " + key);
    }
    if (properties) schema.properties = { ...schema.properties, ...properties };
    if (required) schema.required = [...new Set([...(schema.required ?? []), ...required])];
}

const line = (text) =>
    text?.replace(/\s+/g, " ").trim().replace(/^Represents (?:(?:the|an?) )?(.)/, (_, first) => first.toUpperCase());
const NUMBER_FORMATS = ["int32", "int64", "float", "double"];

function inline(node) {
    if (typeof node !== "object" || node === null) return node;
    const { $ref, example, nullable, allOf = [], oneOf, anyOf = oneOf, ...own } = node;
    for (const key of Object.keys(own)) if (key.startsWith("x-")) delete own[key];
    const schema = { ...($ref ? inline(resolve(node)) : {}), ...own };
    if (schema.description) schema.description = line(schema.description);
    if (NUMBER_FORMATS.includes(schema.format)) delete schema.format;
    if (schema.minLength === 0) delete schema.minLength;
    if (schema.properties)
        schema.properties = Object.fromEntries(
            Object.entries(schema.properties).map(([name, child]) => [name, inline(child)]),
        );
    for (const key of ["items", "additionalProperties"]) {
        if (schema[key] !== undefined) schema[key] = inline(schema[key]);
    }
    for (const part of allOf) include(schema, inline(part));
    if (anyOf) schema.anyOf = anyOf.map(inline);
    if (!nullable || (schema.type === undefined && schema.anyOf === undefined)) return schema;
    const { description, ...form } = schema;
    const forms = Object.keys(form).join() === "anyOf" ? form.anyOf : [form];
    return { ...(description === undefined ? {} : { description }), anyOf: [...forms, { type: "null" }] };
}

function hasSigningField(schema, seen = new Set()) {
    if (!schema || typeof schema !== "object" || seen.has(schema)) return false;
    seen.add(schema);
    if (schema.properties && Object.hasOwn(schema.properties, "authToken")) return true;
    return [
        ...(schema.$ref ? [resolve(schema)] : []),
        ...Object.values(schema.properties ?? {}),
        schema.items, schema.additionalProperties,
        ...(schema.allOf ?? []), ...(schema.anyOf ?? []), ...(schema.oneOf ?? []),
    ].some((child) => hasSigningField(child, seen));
}

const highest = (effects) =>
    effects.filter(Boolean).reduce((a, b) => (EFFECTS.indexOf(b) > EFFECTS.indexOf(a) ? b : a));
const objectSchema = () => ({ type: "object", properties: {}, additionalProperties: false });

function property(schema, name, value, required) {
    schema.properties[name] = value;
    if (required) (schema.required ??= []).push(name);
}

function inputSchema(item, op, operationId) {
    const schema = objectSchema();
    const groups = {};
    for (const raw of [...(item.parameters ?? []), ...(op.parameters ?? [])]) {
        const parameter = resolve(raw);
        if (parameter.in === "path" && parameter.name === "workspaceId") continue;
        if (parameter.in === "header" && AUTH_HEADERS.includes(parameter.name.toLowerCase())) continue;
        if (!["path", "query", "header"].includes(parameter.in))
            throw Error("Unsupported parameter " + parameter.in);
        const group = (groups[parameter.in] ??= objectSchema());
        const description = line(parameter.description);
        const value = { ...inline(parameter.schema), ...(description === undefined ? {} : { description }) };
        property(group, parameter.name, value, parameter.required);
    }
    for (const [key, group] of Object.entries(groups)) property(schema, key, group, group.required?.length);
    const body = resolve(op.requestBody);
    const media = Object.keys(body?.content ?? {});
    if (media.length > 1) throw Error("Select all request media for " + operationId);
    if (body) property(schema, "body", inline(body.content[media[0]].schema), body.required);
    return { input: schema, media: media[0] };
}

const operations = [];
for (const [path, item] of Object.entries(document.paths))
    for (const [verb, op] of Object.entries(item)) {
        if (!op.responses) continue;
        const { operationId, summary, description, deprecated, tags } = op;
        const { sdk, tsMcp: curated, cli } = parity.get(operationId);
        const method = verb.toUpperCase();
        const twin = manifest.get(curated);
        const effect =
            method === "GET" || (method === "POST" && Object.hasOwn(postReads, operationId))
                ? "read"
                : highest([
                      "business_write",
                      method === "DELETE" && "destructive",
                      Object.hasOwn(privileged, operationId) && "privileged",
                      twin?.risk,
                  ]);
        const server = (op.servers ?? item.servers ?? document.servers)[0].url;
        const service = SERVICES[new URL(server).hostname];
        if (!service) throw Error("Unrouted server for " + operationId);
        const success = Object.entries(op.responses)
            .filter(([status]) => /^2/.test(status))
            .flatMap(([, response]) => Object.entries(resolve(response).content ?? {}));
        const responseMedia = [...new Set(success.map(([media]) => media))];
        const { input, media } = inputSchema(item, op, operationId);
        operations.push({
            name: sdk.slice("client.".length),
            operationId,
            method,
            path,
            service,
            server,
            tags,
            summary,
            description: line(description),
            deprecated,
            effect,
            destructiveHint: twin?.destructiveHint || undefined,
            openWorldHint: twin?.annotations.openWorldHint || undefined,
            replacedBy: replacingUpdates[operationId],
            mcp: { exact: exactOperationName(sdk), curated: curated ?? undefined },
            cli: cli ?? undefined,
            media,
            responseMedia: responseMedia.length ? responseMedia : undefined,
            returnsSigningToken: success.some(([, content]) => hasSigningField(content.schema)) || undefined,
            input,
        });
    }

for (const [policy, holds] of [
    [postReads, (op) => op.method === "POST"],
    [privileged, (op) => op.effect !== "read"],
    [replacingUpdates, (op) => op.method === "PUT"],
])
    for (const id of Object.keys(policy))
        if (!operations.some((op) => op.operationId === id && holds(op))) throw Error("Stale policy: " + id);
for (const key of [(op) => op.name, (op) => op.mcp.exact])
    if (new Set(operations.map(key)).size !== operations.length) throw Error("Duplicate operation name");

const literal = (value) => "'" + value.replace(/[\\']/g, "\\$&") + "'";
const content = `// Generated by scripts/generate-operations.mjs. Do not edit.

export const OPERATION_NAMES = [
${operations.map((op) => `    ${JSON.stringify(op.name)},`).join("\n")}
] as const;

export const OPERATION_ROWS: readonly string[] = [
${operations.map((op) => `    ${literal(JSON.stringify(op))},`).join("\n")}
];
`;
const output = new URL("wrapper/operations-data.ts", root);
if (process.argv.includes("--check")) {
    if (readFileSync(output, "utf8") !== content) throw Error("Regenerate wrapper/operations-data.ts");
} else writeFileSync(output, content);
console.log(operations.length + " operations");
