import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const latest = (dir) => `${JSON.parse(fs.readFileSync(path.join(repoRoot, dir, "package.json"), "utf8")).name}@latest`;

export const PACKAGES = [
    {
        id: "sdk",
        registrySpec: latest("wrapper"),
        candidateRoot: path.join(repoRoot, "wrapper"),
        extractorModule: "./extract-sdk-surface.mjs",
        extractorExport: "extractSdkSurface",
    },
    {
        id: "cli",
        registrySpec: latest("cli"),
        candidateRoot: path.join(repoRoot, "cli"),
        extractorModule: "./extract-cli-surface.mjs",
        extractorExport: "extractCliSurface",
    },
    {
        id: "mcp",
        registrySpec: latest("mcp"),
        candidateRoot: path.join(repoRoot, "mcp"),
        extractorModule: "./extract-mcp-surface.mjs",
        extractorExport: "extractMcpSurface",
    },
];
