import { diffItems } from "./diff-engine.mjs";

function buildSdkDeltas(published, candidate) {
    const deltas = [];
    const subpathDiff = diffItems(Object.keys(published.subpaths), Object.keys(candidate.subpaths));
    deltas.push({ module: "sdk", kind: "subpaths", ...subpathDiff });

    const sharedSubpaths = Object.keys(candidate.subpaths)
        .filter((subpath) => subpath in published.subpaths)
        .sort();
    for (const subpath of sharedSubpaths) {
        const symbolDiff = diffItems(published.subpaths[subpath], candidate.subpaths[subpath]);
        if (symbolDiff.added.length > 0 || symbolDiff.removed.length > 0) {
            deltas.push({ module: "sdk", kind: `subpath ${subpath}`, ...symbolDiff });
        }
    }
    return deltas;
}

export function buildDeltas(id, published, candidate) {
    if (id === "sdk") return buildSdkDeltas(published, candidate);
    if (id === "cli") return [{ module: "cli", kind: "commands", ...diffItems(published.commands, candidate.commands) }];
    if (id === "mcp") return [{ module: "mcp", kind: "tools", ...diffItems(published.tools, candidate.tools) }];
    throw new Error(`buildDeltas: unknown package id ${JSON.stringify(id)}`);
}
