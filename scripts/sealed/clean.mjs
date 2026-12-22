#!/usr/bin/env node
// Deletes the records of a walk whose own cleanup did not finish, for example after a crash.
//
// Usage: node scripts/sealed/clean.mjs <walk.json>
// record.mjs writes the file into the folder of the set, and scripts/live/differential.mjs into output/walks/. The file
// names the walk's prefix and days. Only records with that prefix are deleted. The output shows counts only.
import { readFileSync } from "node:fs";

import { cleanWalk, cleanupLine, roleKeys } from "./live-walk.mjs";

const file = process.argv[2];
if (!file) throw new Error("usage: clean.mjs <walk.json>");
const cleanup = await cleanWalk({ walk: JSON.parse(readFileSync(file, "utf8")), keys: roleKeys() });
console.log(cleanupLine(cleanup));
if (cleanup.left) process.exitCode = 1;
