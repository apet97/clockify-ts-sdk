#!/usr/bin/env node
import process from "node:process";
import { fileURLToPath } from "node:url";

import { publishRelease, releaseCli, resolvePublishAuth, runNpm } from "./lib/release-boundaries.mjs";

export const main = releaseCli(
    "Usage: node scripts/release-publish.mjs --file <receipt> --package-name <name> --version <version> --tarball <path> --local-integrity <sha512>",
    ["file", "package-name", "version", "tarball", "local-integrity"],
    (options, { env = process.env, npmVersion } = {}) => {
        const auth = resolvePublishAuth({ env, npmVersion: npmVersion ?? runNpm(["--version"]).stdout });
        process.stderr.write(`release-publish: npm auth mode ${auth.mode}\n`);
        return publishRelease({
            filePath: options.file,
            packageName: options["package-name"],
            version: options.version,
            tarball: options.tarball,
            localIntegrity: options["local-integrity"],
        });
    },
);

if (fileURLToPath(import.meta.url) === process.argv[1]) {
    process.exitCode = main();
}
