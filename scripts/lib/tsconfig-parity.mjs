import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

export async function loadTsconfig(root, relativePath, readImpl = readFile) {
    const text = await readImpl(path.join(root, relativePath), "utf8");
    return JSON.parse(text);
}

export async function discoverTsconfigs(root, packageDirs, readdirImpl = readdir) {
    const found = [];
    for (const dir of packageDirs) {
        const entries = await readdirImpl(path.join(root, dir), { withFileTypes: true });
        for (const entry of entries) {
            if (entry.isFile() && /^tsconfig.*\.json$/.test(entry.name)) {
                found.push(path.posix.join(dir, entry.name));
            }
        }
    }
    return found.sort();
}

export function checkRequiredFlags(configsByPackage, requiredFlags) {
    const mismatches = [];
    for (const [flag, expected] of Object.entries(requiredFlags)) {
        for (const [packageName, config] of Object.entries(configsByPackage)) {
            const actual = config.compilerOptions?.[flag];
            if (JSON.stringify(actual) !== JSON.stringify(expected)) {
                mismatches.push({ flag, packageName, expected, actual });
            }
        }
    }
    return mismatches;
}

export function checkAllowedDiffs(configsByPackage, allowedDiffs) {
    const mismatches = [];
    for (const [flag, declaration] of Object.entries(allowedDiffs)) {
        for (const packageName of Object.keys(configsByPackage)) {
            if (!Object.prototype.hasOwnProperty.call(declaration.values, packageName)) continue;
            const expected = declaration.values[packageName];
            const actual = configsByPackage[packageName].compilerOptions?.[flag] ?? null;
            if (JSON.stringify(actual) !== JSON.stringify(expected)) {
                mismatches.push({ flag, packageName, expected, actual });
            }
        }
    }
    return mismatches;
}
