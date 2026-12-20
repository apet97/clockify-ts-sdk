import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** id -> the workspace directory it is built from, and the dist entry that proves it is built. */
const SOURCES = {
    sdk: { dir: "wrapper", distMarker: "dist/esm/index.js", extractorExport: "extractSdkSurface" },
    cli: { dir: "cli", distMarker: "dist/index.js", extractorExport: "extractCliSurface" },
    mcp: { dir: "mcp", distMarker: "dist/server.js", extractorExport: "extractMcpSurface" },
};

export const PACKAGES = Object.entries(SOURCES).map(([id, { dir, distMarker, extractorExport }]) => {
    const { name } = JSON.parse(fs.readFileSync(path.join(repoRoot, dir, "package.json"), "utf8"));
    return {
        id,
        name,
        registrySpec: `${name}@latest`,
        candidateRoot: path.join(repoRoot, dir),
        distMarker,
        extractorModule: `./extract-${id}-surface.mjs`,
        extractorExport,
    };
});
