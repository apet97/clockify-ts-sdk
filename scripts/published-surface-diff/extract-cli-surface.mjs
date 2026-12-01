import path from "node:path";
import { pathToFileURL } from "node:url";
import fs from "node:fs";

export async function extractCliSurface(packageRoot) {
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));

    const indexPath = path.join(packageRoot, "dist", "index.js");
    const leafPath = path.join(packageRoot, "dist", "commands", "leaf-command.js");

    const { buildProgram } = await import(pathToFileURL(indexPath).href);
    const { collectClassifiedLeaves } = await import(pathToFileURL(leafPath).href);

    const leaves = collectClassifiedLeaves(buildProgram());
    const commands = leaves.map((leaf) => leaf.path.join(" ")).sort();

    return { version: pkg.version, commands };
}
