const DEFAULT_MAX_DEPTH = 6;
const OPEN_BY_CONVENTION = new Set(["additionalProperties", "customFieldValues"]);

export function resolveRef(spec, ref) {
    if (typeof ref !== "string" || !ref.startsWith("#/")) return null;
    let node = spec;
    for (const rawSegment of ref.slice(2).split("/")) {
        const segment = rawSegment.replace(/~1/g, "/").replace(/~0/g, "~");
        if (node == null || typeof node !== "object") return null;
        node = node[segment];
    }
    return node ?? null;
}

function deref(spec, schema, seen) {
    let current = schema;
    let guard = 0;
    while (current && typeof current === "object" && typeof current.$ref === "string") {
        if (seen.has(current.$ref) || guard > 20) return null;
        seen.add(current.$ref);
        current = resolveRef(spec, current.$ref);
        guard += 1;
    }
    return current ?? null;
}

export function schemaFieldPaths(spec, rootSchema, { maxDepth = DEFAULT_MAX_DEPTH } = {}) {
    const paths = new Set();
    const openPaths = new Set();

    const walk = (schema, prefix, depth, seenRefs) => {
        if (depth > maxDepth) return;
        const node = deref(spec, schema, new Set(seenRefs));
        if (!node || typeof node !== "object") {
            openPaths.add(prefix);
            return;
        }

        let composed = false;
        for (const key of ["allOf", "oneOf", "anyOf"]) {
            if (Array.isArray(node[key])) {
                composed = true;
                for (const branch of node[key]) walk(branch, prefix, depth, seenRefs);
            }
        }
        if (composed && !node.properties && node.additionalProperties === undefined) return;

        if (node.items) {
            walk(node.items, prefix ? `${prefix}[]` : "[]", depth, seenRefs);
            return;
        }

        const properties = node.properties;
        const hasProperties = properties && typeof properties === "object";
        if (hasProperties) {
            for (const [name, child] of Object.entries(properties)) {
                const childPath = prefix ? `${prefix}.${name}` : name;
                paths.add(childPath);
                if (OPEN_BY_CONVENTION.has(name)) openPaths.add(childPath);
                walk(child, childPath, depth + 1, seenRefs);
            }
        }

        const additional = node.additionalProperties;
        if (additional === true || (additional && typeof additional === "object")) {
            openPaths.add(prefix);
        } else if (!hasProperties && (node.type === "object" || node.type === undefined)) {
            const isScalar = typeof node.type === "string" && node.type !== "object";
            if (!isScalar) openPaths.add(prefix);
        }
    };

    walk(rootSchema, "", 0, new Set());
    paths.delete("");
    return { paths, openPaths };
}

export function wireFieldPaths(value, { maxDepth = DEFAULT_MAX_DEPTH } = {}) {
    const paths = new Set();

    const walk = (node, prefix, depth) => {
        if (depth > maxDepth || node == null) return;
        if (Array.isArray(node)) {
            for (const item of node) walk(item, prefix ? `${prefix}[]` : "[]", depth);
            return;
        }
        if (typeof node !== "object") return;
        for (const [key, child] of Object.entries(node)) {
            const childPath = prefix ? `${prefix}.${key}` : key;
            paths.add(childPath);
            walk(child, childPath, depth + 1);
        }
    };

    walk(value, "", 0);
    return paths;
}

function isCoveredByOpenPath(path, openPaths) {
    if (openPaths.has(path)) return true;
    for (const open of openPaths) {
        if (open === "") return true;
        if (path.startsWith(`${open}.`) || path.startsWith(`${open}[]`)) return true;
    }
    return false;
}

export function diffOperation({ spec, schema, body, maxDepth = DEFAULT_MAX_DEPTH }) {
    const { paths: schemaPaths, openPaths } = schemaFieldPaths(spec, schema, { maxDepth });
    const wirePaths = wireFieldPaths(body, { maxDepth });

    const missingFromSchema = [];
    for (const path of wirePaths) {
        if (schemaPaths.has(path)) continue;
        if (isCoveredByOpenPath(path, openPaths)) continue;
        missingFromSchema.push(path);
    }

    const schemaOnly = [];
    for (const path of schemaPaths) {
        if (!wirePaths.has(path)) schemaOnly.push(path);
    }

    return {
        missingFromSchema: missingFromSchema.sort(),
        schemaOnly: schemaOnly.sort(),
        schemaPathCount: schemaPaths.size,
        wirePathCount: wirePaths.size,
    };
}

export function responseSchemaFor(operation) {
    const responses = operation?.responses;
    if (!responses || typeof responses !== "object") return null;
    const code = Object.keys(responses)
        .filter((key) => /^2\d\d$/.test(key))
        .sort()[0];
    if (!code) return null;
    const content = responses[code]?.content;
    if (!content || typeof content !== "object") return null;
    const jsonKey = Object.keys(content).find((key) => key.includes("json"));
    return jsonKey ? (content[jsonKey]?.schema ?? null) : null;
}
