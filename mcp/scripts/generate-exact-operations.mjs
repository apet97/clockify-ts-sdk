import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";
import { exactOperationName } from "../../scripts/lib/exact-operation-name.mjs";
import { postReads, privileged } from "./exact-operation-policy.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const document = parse(read("spec/corrected/clockify.corrected.openapi.yaml"));
const parity = new Map(
    JSON.parse(read("docs/operation-parity.json")).operations.map((row) => [row.operationId, row]),
);
const manifest = new Map(JSON.parse(read("docs/mcp-tool-manifest.json")).tools.map((t) => [t.name, t]));
function resolve(node) {
    if (!node?.$ref) return node;
    return node.$ref
        .slice(2)
        .split("/")
        .reduce((part, key) => part[key], document);
}
// Examples can contain account identifiers. Retain every validation keyword
// and annotation on the schema itself, including siblings of local references.
function inline(node) {
    if (typeof node !== "object" || node === null) return node;
    const { $ref, example, nullable, ...own } = node;
    const schema = { ...($ref ? inline(resolve(node)) : {}), ...own };
    if (schema.properties)
        schema.properties = Object.fromEntries(
            Object.entries(schema.properties).map(([name, child]) => [name, inline(child)]),
        );
    for (const key of ["items", "additionalProperties"]) {
        if (schema[key] !== undefined) schema[key] = inline(schema[key]);
    }
    for (const key of ["allOf", "oneOf", "anyOf"]) {
        if (schema[key]) schema[key] = schema[key].map(inline);
    }
    if (nullable && schema.type) schema.type = [schema.type, "null"];
    else if (nullable && schema.oneOf) schema.oneOf.push({ type: "null" });
    return schema;
}
// Walk a success response schema, including nested collections and local references.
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
const RISK_ORDER = ["read", "routine_write", "business_write", "external_side_effect", "privileged", "destructive"];
function highest(risks) {
    return risks.filter(Boolean).reduce((a, b) => (RISK_ORDER.indexOf(b) > RISK_ORDER.indexOf(a) ? b : a));
}
const SERVICE_HOSTS = ["api.clockify.me", "reports.api.clockify.me", "auditlog-api.api.clockify.me"];
function object() {
    return { type: "object", properties: {}, additionalProperties: false };
}
function property(schema, name, value, required) {
    schema.properties[name] = value;
    if (required) (schema.required ??= []).push(name);
}
const file = object();
for (const key of ["filename", "contentType", "dataBase64"]) property(file, key, { type: "string" }, true);
const operations = [];
for (const [path, item] of Object.entries(document.paths))
    for (const [verb, op] of Object.entries(item)) {
        if (!op.responses) continue;
        const { operationId, summary, description, deprecated, tags } = op;
        const { sdk, tsMcp: curatedTool } = parity.get(operationId);
        const name = exactOperationName(sdk);
        const method = verb.toUpperCase();
        const twin = manifest.get(curatedTool);
        // Every exact write is guarded. It never ranks below its curated twin.
        const risk =
            method === "GET" || (method === "POST" && Object.hasOwn(postReads, operationId))
                ? "read"
                : highest([
                      "business_write",
                      method === "DELETE" && "destructive",
                      Object.hasOwn(privileged, operationId) && "privileged",
                      twin?.risk,
                  ]);
        const schema = object(),
            groups = {};
        for (const raw of [...(item.parameters ?? []), ...(op.parameters ?? [])]) {
            const p = resolve(raw);
            if (p.in === "path" && p.name === "workspaceId") continue;
            if (
                p.in === "header" &&
                ["authorization", "x-api-key", "x-addon-token"].includes(p.name.toLowerCase())
            )
                continue;
            if (!["path", "query", "header"].includes(p.in)) throw Error("Unsupported parameter " + p.in);
            const group = (groups[p.in] ??= object());
            property(
                group,
                p.name,
                { ...inline(p.schema), ...(p.description === undefined ? {} : { description: p.description }) },
                p.required,
            );
        }
        for (const [key, group] of Object.entries(groups)) property(schema, key, group, group.required?.length);
        const body = resolve(op.requestBody);
        const media = Object.keys(body?.content ?? {});
        if (media.length > 1) throw Error("Select all request media for " + operationId);
        if (body)
            property(
                schema,
                "body",
                operationId === "uploadImage" ? file : inline(body.content[media[0]].schema),
                body.required,
            );
        if (risk !== "read") {
            property(schema, "dry_run", { type: "boolean" }, false);
            property(schema, "confirm_token", { type: "string", minLength: 1 }, false);
        }
        const server = (op.servers ?? item.servers ?? document.servers)[0].url;
        if (!SERVICE_HOSTS.includes(new URL(server).hostname)) throw Error("Unrouted server for " + operationId);
        // Declared success media decide JSON or binary when a response omits Content-Type.
        const successMedia = Object.entries(op.responses)
            .filter(([status]) => /^2/.test(status))
            .flatMap(([, response]) => Object.entries(resolve(response).content ?? {}));
        const responseMedia = [...new Set(successMedia.map(([media]) => media))];
        const redactWebhookResponse = successMedia.some(([, content]) => hasSigningField(content.schema));
        operations.push({
            name,
            operationId,
            method,
            path,
            server,
            tags,
            summary,
            description,
            deprecated,
            curatedTool,
            risk,
            destructiveHint: twin?.destructiveHint || undefined,
            openWorldHint: twin?.annotations.openWorldHint || undefined,
            media: media[0],
            responseMedia: responseMedia.length ? responseMedia : undefined,
            redactWebhookResponse: redactWebhookResponse || undefined,
            schema,
        });
    }
for (const id of [...Object.keys(postReads), ...Object.keys(privileged)]) {
    if (
        !operations.some(
            (op) =>
                op.operationId === id &&
                (Object.hasOwn(postReads, id) ? op.method === "POST" : op.risk !== "read"),
        )
    )
        throw Error("Stale policy: " + id);
}
if (new Set(operations.map((op) => op.name)).size !== operations.length) throw Error("Duplicate exact name");
const output = new URL("../src/exact/operations.json", import.meta.url);
const content = JSON.stringify(operations, null, 2) + "\n";
if (process.argv.includes("--check")) {
    if (readFileSync(output, "utf8") !== content) throw Error("Regenerate exact operations");
} else writeFileSync(output, content);
console.log(operations.length + " exact operations");
