#!/usr/bin/env node
// TypeDoc cleans docs/api first. Build the behavior pages in that same Pages artifact.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { writeSite } from "./behavior-site/render.mjs";
import { buildBehaviorReference } from "./lib/behavior-reference.mjs";

const root = new URL("../", import.meta.url);
const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const agreement = JSON.parse(readFileSync(new URL("spec/evidence/emulator-agreement.json", root), "utf8"));
const reference = buildBehaviorReference({ revision, agreement });
writeSite(reference, fileURLToPath(new URL("docs/api/behavior/", root)));
console.info(`Behavior reference generated for ${reference.operations.length} operations and ${Object.keys(reference.settings).length} settings profiles.`);
