#!/usr/bin/env node
// TypeDoc cleans docs/api first. Build the behavior pages in that same Pages artifact.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { writeSite } from "./behavior-site/render.mjs";
import { buildBehaviorReference } from "./lib/behavior-reference.mjs";

const root = new URL("../", import.meta.url);
const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const reference = buildBehaviorReference({ revision });
writeSite(reference, fileURLToPath(new URL("docs/api/behavior/", root)));
console.info(`Behavior reference generated for ${reference.operations.length} operations and ${Object.keys(reference.settings).length} settings profiles.`);
