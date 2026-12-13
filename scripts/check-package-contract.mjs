#!/usr/bin/env node
// The manifests of the published packages have the identity, files, bins, entry points and release script that
// scripts/contracts/package-contract.json lists, and the metadata that all of them share.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const REPOSITORY = "https://github.com/apet97/clockify-ts-sdk";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const failures = [];

const { packages } = readJson("scripts/contracts/package-contract.json");
for (const id of ["wrapper", "cli", "mcp", "testkit"]) {
    const contract = packages.find((entry) => entry.id === id);
    const manifest = readJson(contract.manifest);
    const isRoot = id === "wrapper";
    const metadata = {
        name: contract.name,
        type: "module",
        license: "MIT",
        engines: { node: contract.expectedNodeEngine },
        repository: { type: "git", url: `${REPOSITORY}.git`, ...(isRoot ? {} : { directory: id }) },
        bugs: { url: `${REPOSITORY}/issues` },
        homepage: isRoot ? REPOSITORY : `${REPOSITORY}/tree/main/${id}`,
        publishConfig: { access: "public", provenance: true },
        ...(isRoot || id === "testkit" ? { sideEffects: false } : {}),
    };
    const check = (field, actual, expected) => {
        if (!isDeepStrictEqual(actual, expected)) {
            failures.push(`${id}: ${field} must be ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
    };

    for (const [field, expected] of Object.entries(metadata)) check(field, manifest[field], expected);
    for (const [name, command] of Object.entries(contract.requiredScripts)) check(`scripts.${name}`, manifest.scripts?.[name], command);
    check("bin", Object.keys(manifest.bin ?? {}).sort(), [...contract.binKeys].sort());
    // The SDK has no exportKeys: make sdk-public-api checks its entry points against spec/surface/sdk-public-api.json.
    if (!isRoot) check("exports", Object.keys(manifest.exports ?? {}).sort(), [...contract.exportKeys].sort());
    if (!contract.requiredScripts.prepublishOnly) failures.push(`${id}: the contract has no prepublishOnly script`);
    if (manifest.private === true) failures.push(`${id}: the package is private`);
    if (!(manifest.description?.trim().length >= 20)) failures.push(`${id}: the description is too short`);
    for (const file of contract.requiredFiles) if (!manifest.files?.includes(file)) failures.push(`${id}: files does not include ${file}`);
    if (!Array.isArray(contract.forbiddenFiles) || !contract.forbiddenFiles.every((file) => typeof file === "string" && file !== "")) {
        failures.push(`${id}: forbiddenFiles must be a list of file names`);
    }
    for (const file of contract.forbiddenFiles) if (manifest.files?.includes(file)) failures.push(`${id}: files must not include ${file}`);
}

if (failures.length > 0) {
    console.error("package contract check failed");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}
console.log(`package contract passed (${packages.length} packages)`);
