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
