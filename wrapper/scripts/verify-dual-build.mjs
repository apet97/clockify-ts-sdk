#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const wrapper = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (file) => JSON.parse(readFileSync(path.join(wrapper, file), "utf8"));
const { rootSymbols, rootPlumbing, subpaths, typeExports } = readJson("../spec/surface/sdk-public-api.json");
const { exports: entryPoints } = readJson("package.json");
const { operationCount } = readJson("../spec/surface/openapi-operations.json");

const require = createRequire(import.meta.url);
const formats = {
    import: (file) => import(pathToFileURL(file).href),
    require: (file) => require(file),
};
const problems = [];

const exportsType = (declarations, name) =>
    new RegExp(`^export (?:declare )?(?:(?:type|interface|class|const|function|enum) ${name}\\b|(?:type )?\\{(?:[^}]*,)?\\s*(?:type )?(?:\\w+ as )?${name}\\s*[,}])`, "m")
        .test(declarations);

// A data entry (the behaviour bundle and its schema) is the same JSON file
// for import, with a JSON attribute, and for require.
async function checkData(subpath, format) {
    const file = path.join(wrapper, entryPoints[subpath]);
    const data = format === "import"
        ? (await import(pathToFileURL(file).href, { with: { type: "json" } })).default
        : require(file);
    if (data === null || typeof data !== "object" || !subpaths[subpath]?.includes("default")) {
        problems.push(`${format} ${subpath} is not a JSON object listed with its default export`);
    }
    return 1;
}

async function check(subpath, format) {
    if (typeof entryPoints[subpath] === "string") return checkData(subpath, format);
    const { default: target, types } = entryPoints[subpath][format];
    const module = await formats[format](path.join(wrapper, target));
    const expected = subpath === "." ? [...rootSymbols, ...rootPlumbing] : subpaths[subpath];
    const actual = Object.keys(module);
    const missing = expected.filter((name) => module[name] === undefined);
    const unlisted = actual.filter((name) => !expected.includes(name));
    if (missing.length > 0) problems.push(`${format} ${subpath} does not export ${missing.join(", ")}`);
    if (unlisted.length > 0) problems.push(`${format} ${subpath} exports names that spec/surface/sdk-public-api.json does not list: ${unlisted.join(", ")}`);
    const declarations = readFileSync(path.join(wrapper, types), "utf8");
    for (const name of typeExports[subpath] ?? []) {
        if (!exportsType(declarations, name)) problems.push(`${types} does not export the type ${name}`);
    }
    if (subpath === "./operations" && module.operations().size !== operationCount) {
        problems.push(`${format} ./operations has ${module.operations().size} operations, expected ${operationCount}`);
    }
    return actual.length;
}

if (!existsSync(path.join(wrapper, "dist/esm")) || !existsSync(path.join(wrapper, "dist/cjs"))) {
    console.error("dist/esm or dist/cjs is missing. Run 'npm run build' first.");
    process.exit(1);
}
let names = 0;
for (const subpath of Object.keys(entryPoints)) {
    for (const format of Object.keys(formats)) names += await check(subpath, format);
}
if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
}
console.log(`Dual-build smoke passed: ${Object.keys(entryPoints).length} entry points and ${names} names, ESM and CJS.`);
