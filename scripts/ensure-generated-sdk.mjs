#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcMarker = path.join(root, "wrapper", "src", "index.ts");
const distMarker = path.join(root, "wrapper", "dist", "esm", "index.js");

if (!fs.existsSync(srcMarker)) {
    console.error(
        "wrapper/src/ is generated and absent (fresh clone?). Running the sdk-codegen pipeline once...",
    );
    try {
        execFileSync(process.execPath, ["scripts/generate-sdk-from-openapi.mjs", "--write"], {
            cwd: root,
            stdio: "inherit",
        });
        execFileSync("npm", ["run", "sync"], {
            cwd: path.join(root, "wrapper"),
            stdio: "inherit",
        });
    } catch {
        console.error(
            "ensure-generated-sdk: automatic generation failed. Run `make sdk-codegen` from the repo root, then retry.",
        );
        process.exit(1);
    }
    if (!fs.existsSync(srcMarker)) {
        console.error(
            "ensure-generated-sdk: codegen completed but wrapper/src/index.ts is still missing. Run `make sdk-codegen` and inspect its output.",
        );
        process.exit(1);
    }
}

if (!fs.existsSync(distMarker)) {
    console.error(
        "wrapper/dist/ is absent (fresh clone?). Building the dual ESM/CJS output once...",
    );
    try {
        execFileSync("npm", ["run", "build"], {
            cwd: path.join(root, "wrapper"),
            stdio: "inherit",
        });
    } catch {
        console.error(
            "ensure-generated-sdk: build failed. Run `npm run build -w @apet97/clockify115-sdk` and inspect its output.",
        );
        process.exit(1);
    }
    if (!fs.existsSync(distMarker)) {
        console.error(
            "ensure-generated-sdk: build completed but wrapper/dist/esm/index.js is still missing.",
        );
        process.exit(1);
    }
}
