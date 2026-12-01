import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export async function extractSdkSurface(packageRoot) {
    const pkgPath = path.join(packageRoot, "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    const exportsMap = pkg.exports ?? {};

    const subpaths = {};
    for (const [subpath, target] of Object.entries(exportsMap)) {
        const importTarget =
            target?.import?.default ?? (typeof target === "string" ? target : undefined) ?? target?.default;
        if (typeof importTarget !== "string") {
            continue;
        }
        const resolved = path.join(packageRoot, importTarget);
        const mod = await import(pathToFileURL(resolved).href);
        subpaths[subpath] = Object.keys(mod).sort();
    }

    return { version: pkg.version, subpaths };
}
