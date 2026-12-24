#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const list = (directory) => fs.readdirSync(path.join(root, directory)).filter((name) => name.endsWith(".ts"));
const failures = [];

const { packageName, rootSymbols, rootPlumbing, subpaths, typeExports } = JSON.parse(read("spec/surface/sdk-public-api.json"));
const { name, exports: entryPoints } = JSON.parse(read("wrapper/package.json"));
const { compilerOptions } = JSON.parse(read("wrapper/tsconfig.json"));

if (name !== packageName) failures.push(`wrapper/package.json has the name ${name}, not ${packageName}`);
for (const subpath of new Set([...Object.keys(subpaths), ...Object.keys(entryPoints)])) {
    if (!subpaths[subpath]) failures.push(`spec/surface/sdk-public-api.json does not list the entry point ${subpath}`);
    if (!entryPoints[subpath]) failures.push(`wrapper/package.json has no entry point ${subpath}`);
}
for (const subpath of Object.keys(typeExports)) {
    if (!subpaths[subpath]) failures.push(`typeExports names the unknown entry point ${subpath}`);
}
const nameLists = [
    ["rootSymbols", rootSymbols],
    ["rootPlumbing", rootPlumbing],
    ["the root", [...rootSymbols, ...rootPlumbing]],
    ...Object.entries(subpaths),
    ...Object.entries(typeExports),
];
for (const [label, names] of nameLists) {
    if (names.length === 0) failures.push(`${label} has no names`);
    for (const [index, entry] of names.entries()) {
        if (typeof entry !== "string" || names.indexOf(entry) !== index) failures.push(`${label} repeats or does not name ${entry}`);
    }
}

for (const [subpath, entry] of Object.entries(entryPoints)) {
    if (typeof entry === "string") {
        // Generated data: the checked behaviour bundle, its schema and the operations each helper calls.
        if (!/^\.\/(?:behavior-model(?:\.schema)?|helper-operations)\.json$/.test(subpath) || entry !== `./dist/${subpath.slice(2)}`) {
            failures.push(`wrapper/package.json entry point ${subpath} is not a generated data file in dist`);
        }
        continue;
    }
    // ./api is the generated module itself. In the declarations of another package, TypeScript names a record type only by a module that the root loads.
    const base = { ".": "index", "./api": "src/api/index" }[subpath] ?? subpath.slice(2);
    const built = (dir) => ({ types: `./dist/${dir}/${base}.d.ts`, default: `./dist/${dir}/${base}.js` });
    if (!isDeepStrictEqual(entry, { import: built("esm"), require: built("cjs") })) {
        failures.push(`wrapper/package.json entry point ${subpath} is not built from ${base}.ts`);
    }
    if (!fs.existsSync(path.join(root, "wrapper", `${base}.ts`))) failures.push(`wrapper/${base}.ts does not exist for ${subpath}`);
}
const paths = { [packageName]: ["./index.ts"], [`${packageName}/*`]: ["./*.ts"] };
if (!isDeepStrictEqual(compilerOptions.paths, paths)) failures.push(`wrapper/tsconfig.json paths must be ${JSON.stringify(paths)}`);

for (const file of ["wrapper/tsconfig.json", ...["wrapper", "wrapper/tests"].flatMap((dir) => list(dir).map((entry) => `${dir}/${entry}`))]) {
    for (const [index, line] of read(file).split("\n").entries()) {
        if (/clockify-sdk-ts(?!-115)/.test(line)) failures.push(`${file}:${index + 1} uses the old name of the package`);
    }
}

if (failures.length > 0) {
    console.error("SDK public API check failed");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}
console.log(`SDK public API check passed (${rootSymbols.length} root symbols, ${Object.keys(entryPoints).length} entry points)`);
