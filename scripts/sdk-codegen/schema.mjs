import { identifier, literal, refToName } from "./naming.mjs";

export function schemaToDeclaration(name, schema, model) {
    // spec/model/sdk-names.json `constants` marks the enums the SDK also exports as a value list.
    const constant = schema?.["x-clockify-sdk-constant"];
    if (constant) {
        if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
            throw new Error(`sdk-codegen: ${name} is marked as constant ${constant} but is not a non-empty enum.`);
        }
        return `export const ${constant} = ${JSON.stringify(schema.enum)} as const;\nexport type ${name} = typeof ${constant}[number];`;
    }
    if (schema?.enum || schema?.oneOf || schema?.anyOf || schema?.type === "array" || primitiveType(schema?.type)) {
        return `export type ${name} = ${typeFromSchema(schema, model)};`;
    }
    const properties = schemaProperties(schema, model);
    if (properties.length === 0) return `export type ${name} = ${typeFromSchema(schema, model)};`;
    const members = properties.map(fieldLine);
    if (mergeComposedSchema(deref(schema, model), model).additionalProperties === true) {
        members.push("    [key: string]: unknown;");
    }
    return [`export interface ${name} {`, ...members, "}"].join("\n");
}

export function requestFields(model, operation) {
    const fields = [];
    fields.push(...requestNonBodyFields(model, operation));
    const existing = new Set(fields.map((field) => field.name));
    for (const field of bodyFields(model, operation)) {
        if (existing.has(field.name)) continue;
        fields.push(field);
    }
    return fields;
}

export function requestNonBodyFields(model, operation) {
    const fields = [];
    for (const parameter of operation.pathParams) fields.push(parameterField(parameter, true, model));
    for (const parameter of operation.queryParams) fields.push(parameterField(parameter, parameter.required === true, model));
    return fields;
}

export function bodyFields(model, operation) {
    const schema = deref(operation.requestBody?.schema, model);
    if (!schema) return [];
    return schemaProperties(schema, model);
}

function schemaProperties(schema, model) {
    const resolved = deref(schema, model);
    const merged = mergeComposedSchema(resolved, model);
    const properties = merged.properties ?? {};
    const required = new Set(merged.required ?? []);
    return Object.entries(properties).map(([name, property]) => ({
        name,
        required: required.has(name),
        type: typeFromSchema(property, model),
        description: property.description,
    }));
}

function mergeComposedSchema(schema, model) {
    if (!schema) return {};
    const parts = [...(schema.allOf ?? []), ...(schema.anyOf?.length === 1 ? schema.anyOf : [])].map((part) => deref(part, model));
    if (parts.length === 0) return schema;
    const merged = { ...schema, properties: { ...(schema.properties ?? {}) }, required: [...(schema.required ?? [])] };
    for (const part of parts) {
        Object.assign(merged.properties, part.properties ?? {});
        merged.required.push(...(part.required ?? []));
    }
    return merged;
}

function parameterField(parameter, required, model) {
    return {
        name: parameter.name,
        required,
        type: typeFromSchema(parameter.schema ?? {}, model),
        description: parameter.description,
    };
}

export function fieldLine(field) {
    const optional = field.required ? "" : "?";
    const name = identifier(field.name) ? field.name : JSON.stringify(field.name);
    const description = field.description ? `    /** ${field.description.replace(/\*\//g, "* /")} */\n` : "";
    return `${description}    ${name}${optional}: ${field.type};`;
}

export function typeFromSchema(schema, model) {
    const sourceSchema = schema;
    if (schema?.$ref) {
        const refName = refToName(schema.$ref);
        const named = schema.$ref.split("/").length === 4;
        const type = named ? `ClockifyApi.${refName}` : typeFromSchema(deref(schema, model), model);
        // A null rule beside the reference decides; otherwise a named schema's
        // own `nullable: true` holds wherever it is referenced (as on the wire).
        const site = normalizeSchema(sourceSchema);
        if (site.nullable === true || Object.hasOwn(schema, "nullable") || !named) return withNullable(type, site);
        return withNullable(type, normalizeSchema(deref(schema, model)));
    }
    const resolved = normalizeSchema(deref(schema, model));
    if (!resolved) return "unknown";
    let type;
    if (resolved.enum) type = unionTypes(resolved.enum.map(literal));
    else if (resolved.oneOf || resolved.anyOf) type = unionTypes([...(resolved.oneOf ?? []), ...(resolved.anyOf ?? [])].map((part) => typeFromSchema(part, model)));
    else if (resolved.allOf) type = resolved.allOf.map((part) => typeFromSchema(part, model)).join(" & ") || "unknown";
    else if (resolved.type === "array") {
        const item = typeFromSchema(resolved.items, model);
        type = splitTopLevelUnion(item).length > 1 ? `(${item})[]` : `${item}[]`;
    }
    else if (resolved.type === "integer" || resolved.type === "number") type = "number";
    else if (resolved.type === "boolean") type = "boolean";
    else if (resolved.type === "null") type = "null";
    else if (resolved.type === "string") {
        if (["binary", "base64", "byte"].includes(resolved.format)) {
            type = "Blob | File | Buffer | Uint8Array | string";
        } else {
            type = "string";
        }
    } else if (resolved.type === "object" || resolved.properties) {
        type = objectTypeFromSchema(resolved, model);
    }
    return withNullable(type ?? "unknown", sourceSchema, resolved);
}

function objectTypeFromSchema(schema, model) {
    const properties = Object.entries(schema.properties ?? {});
    const additional = schema.additionalProperties;
    const additionalType = additional === true ? "unknown" : additional ? typeFromSchema(additional, model) : undefined;
    if (properties.length === 0) {
        return `Record<string, ${additionalType ?? "unknown"}>`;
    }
    const required = new Set(schema.required ?? []);
    const members = properties.map(([name, property]) => {
        const key = identifier(name) ? name : JSON.stringify(name);
        return `${key}${required.has(name) ? "" : "?"}: ${typeFromSchema(property, model)}`;
    });
    if (additional === true) members.push("[key: string]: unknown");
    return `{ ${members.join("; ")} }`;
}

function primitiveType(type) {
    return type === "string" || type === "integer" || type === "number" || type === "boolean" || type === "null";
}

function normalizeSchema(schema) {
    if (!schema || !Array.isArray(schema.type)) return schema;
    const nonNull = schema.type.filter((entry) => entry !== "null");
    const nullable = schema.nullable === true || nonNull.length !== schema.type.length;
    if (nonNull.length !== 1) return { ...schema, nullable };
    return { ...schema, type: nonNull[0], nullable };
}

function withNullable(type, ...schemas) {
    if (!schemas.some((schema) => schema?.nullable === true)) return type;
    return unionTypes([type, "null"]);
}

function unionTypes(types) {
    const flattened = [];
    for (const type of types) {
        for (const part of splitTopLevelUnion(String(type))
            .map((entry) => entry.trim())
            .filter(Boolean)) {
            if (!flattened.includes(part)) flattened.push(part);
        }
    }
    return flattened.join(" | ") || "unknown";
}

function splitTopLevelUnion(type) {
    const parts = [];
    let depth = 0;
    let start = 0;
    let quoted = false;
    for (let i = 0; i < type.length; i++) {
        const ch = type[i];
        if (quoted && ch === "\\") i++;
        else if (ch === '"') quoted = !quoted;
        else if (quoted) continue;
        else if (ch === "<" || ch === "(" || ch === "[" || ch === "{") depth++;
        else if (ch === ">" || ch === ")" || ch === "]" || ch === "}") depth--;
        else if (depth === 0 && ch === "|" && type[i - 1] === " " && type[i + 1] === " ") {
            parts.push(type.slice(start, i - 1));
            start = i + 2;
        }
    }
    parts.push(type.slice(start));
    return parts;
}

export function deref(schema, model) {
    if (!schema) return schema;
    if (schema.$ref?.startsWith("#/")) {
        const parts = schema.$ref.slice(2).split("/");
        let current = model.doc;
        for (const part of parts) current = current?.[part];
        return current ?? schema;
    }
    return schema;
}
