#!/usr/bin/env node
import process from "node:process";
import { fileURLToPath } from "node:url";

import { releaseCli, verifyAttestation } from "./lib/release-boundaries.mjs";

export const main = releaseCli(
    "Usage: node scripts/release-attestation.mjs --file <receipt> --package-name <name> --version <version>",
    ["file", "package-name", "version"],
    (options) => verifyAttestation({ filePath: options.file, packageName: options["package-name"], version: options.version }),
);

if (fileURLToPath(import.meta.url) === process.argv[1]) {
    process.exitCode = main();
}
