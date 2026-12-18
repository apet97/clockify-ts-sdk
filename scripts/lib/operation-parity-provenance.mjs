export function withoutGoMcpProvenance(jsonText) {
    if (!jsonText) return jsonText;
    let parsed;
    try {
        parsed = JSON.parse(jsonText);
    } catch {
        return jsonText;
    }
    if (parsed?.sources?.goMcp && typeof parsed.sources.goMcp === "object") {
        parsed.sources.goMcp = {
            path: parsed.sources.goMcp.path,
            carriedFromVerifiedAt: parsed.sources.goMcp.carriedFromVerifiedAt,
        };
    }
    return `${JSON.stringify(parsed, null, 2)}\n`;
}

// An explicit write with the catalog records a new verification. A check
// compares today's tool names without claiming the report was written today.
export function goMcpSource(pin, catalog, write, today = new Date().toISOString().slice(0, 10)) {
    const tools = catalog === undefined ? null : new Set(catalog.tools.map(tool => tool.name));
    const verifiedAt = tools && write ? today : pin.verifiedAt;
    if (!/^\d{4}-\d\d-\d\d$/.test(verifiedAt) || verifiedAt > today ||
        !Number.isFinite(Date.parse(verifiedAt)) || new Date(verifiedAt).toISOString().slice(0, 10) !== verifiedAt) {
        throw new Error("Invalid Go catalog verification date");
    }
    return {
        verifiedAt,
        catalogPresent: tools !== null,
        lookup(id, candidates, override) {
            if (override !== undefined) {
                if (tools && override && !tools.has(override)) throw new Error("Missing Go tool for " + id);
                return override;
            }
            if (tools) return candidates.find(name => tools.has(name)) ?? null;
            return Object.hasOwn(pin.byOperation, id) ? pin.byOperation[id] : null;
        },
    };
}
